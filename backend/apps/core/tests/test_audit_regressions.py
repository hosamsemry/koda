"""Regression tests for all full-audit findings across backend services and APIs."""

from __future__ import annotations

import logging
from unittest.mock import patch

import httpx
import pytest
from django_celery_beat.models import PeriodicTask
from rest_framework.test import APIClient

from apps.analytics.services import AnalyticsService
from apps.collections.models import ApiRequest, Collection
from apps.collections.services.auth_crypto import decrypt_auth_config, merge_and_encrypt_auth_config
from apps.collections.services.import_export import CollectionTransferService
from apps.core.logging import SecretRedactionFilter
from apps.environments.models import Environment, Variable, VariableScope
from apps.environments.services.environments import EnvironmentService
from apps.execution.models import AuthType, BodyType, RequestHistory
from apps.execution.services.executor import ExecutionRequest, KeyValueItem, RequestExecutionService
from apps.execution.services.url_guard import UrlSafetyError, UrlSafetyService
from apps.monitoring.models import AlertType, Monitor, MonitorAlert
from apps.monitoring.services.monitoring import MonitorRunnerService, MonitorService
from apps.testing.models import ExtractorSource
from apps.testing.services.extractors import ExtractorSpec, VariableExtractorService
from apps.testing.services.json_path import resolve_json_path
from apps.testing.services.runner import TestSuiteService
from apps.testing.tasks import run_test_suite_async
from apps.workspaces.models import Workspace
from apps.workspaces.services import WorkspaceService


@pytest.mark.django_db
class TestFullAuditRegressions:
    def setup_method(self) -> None:
        self.client = APIClient()
        self.ws = Workspace.objects.create(name="Audit WS")
        self.col = Collection.objects.create(workspace=self.ws, name="Audit Col")

    def test_binary_nul_response_is_sanitized_before_db_save(self) -> None:
        transport = httpx.MockTransport(
            lambda _req: httpx.Response(
                200,
                content=b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR",
                headers={"content-type": "image/png"},
            )
        )
        resp = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.ws,
                method="GET",
                url="https://api.example.test/image.png",
                save_history=True,
            ),
            transport=transport,
        )
        assert "\x00" not in resp.response_body
        hist = RequestHistory.objects.get(id=resp.history_id)
        assert "\x00" not in hist.response_body

    def test_cascade_deletes_clean_up_orphan_periodic_tasks(self) -> None:
        ws2 = Workspace.objects.create(name="Cascade WS")
        col2 = Collection.objects.create(workspace=ws2, name="Cascade Col")
        req2 = ApiRequest.objects.create(
            collection=col2, name="Ping", method="GET", url="https://api.example.test/ping"
        )
        suite = TestSuiteService.create_suite(
            ws2,
            {
                "name": "Scheduled Suite",
                "schedule_enabled": True,
                "cron_expression": "*/5 * * * *",
                "steps": [{"request": req2}],
            },
        )
        mon = MonitorService.create_monitor(
            ws2,
            {
                "name": "Ping Monitor",
                "request": req2,
                "interval_seconds": 60,
                "is_active": True,
            },
        )
        suite_pt_id = suite.periodic_task_id
        mon_pt_id = mon.periodic_task_id
        assert PeriodicTask.objects.filter(pk=suite_pt_id).exists()
        assert PeriodicTask.objects.filter(pk=mon_pt_id).exists()

        # Deleting the request cascades Monitor -> must remove Monitor's PeriodicTask
        req2.delete()
        assert not PeriodicTask.objects.filter(pk=mon_pt_id).exists()

        # Deleting the workspace cascades TestSuite -> must remove TestSuite's PeriodicTask
        WorkspaceService.delete_workspace(ws2)
        assert not PeriodicTask.objects.filter(pk=suite_pt_id).exists()

    def test_duplicate_environment_with_max_length_name_does_not_loop(self) -> None:
        env = Environment.objects.create(workspace=self.ws, name="x" * 120)
        copy1 = EnvironmentService.duplicate_environment(env)
        copy2 = EnvironmentService.duplicate_environment(env)
        assert len(copy1.name) <= 120
        assert len(copy2.name) <= 120
        assert copy1.name != env.name
        assert copy2.name != copy1.name

    def test_secret_redaction_custom_headers_json_arrays_response_headers_and_logs(self) -> None:
        Variable.objects.create(
            workspace=self.ws,
            scope=VariableScope.GLOBAL,
            key="MY_SECRET",
            value_encrypted="",
            value_plain="",
            is_secret=True,
        )
        # Encrypt via service
        from apps.core.services.crypto import EncryptionService

        var = Variable.objects.get(workspace=self.ws, key="MY_SECRET")
        var.value_encrypted = EncryptionService().encrypt("TOPSECRET999")
        var.save()

        transport = httpx.MockTransport(
            lambda _req: httpx.Response(
                200,
                json={"ok": True},
                headers={"Set-Cookie": "sid=cookie_secret_123", "Content-Type": "application/json"},
            )
        )
        resp = RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.ws,
                method="POST",
                url="https://api.example.test/submit?api_key=query_secret_456",
                headers=[KeyValueItem(key="X-Custom-Header", value="{{MY_SECRET}}")],
                body_type=BodyType.JSON,
                body_raw='[{"password": "array_pw_789", "note": "{{MY_SECRET}}"}]',
                save_history=True,
                approved_secret_hosts=["api.example.test"],
            ),
            transport=transport,
        )
        assert "query_secret_456" not in resp.url
        hist = RequestHistory.objects.get(id=resp.history_id)
        assert hist.request_headers["X-Custom-Header"] == "[REDACTED]"
        assert "array_pw_789" not in hist.request_body
        assert "TOPSECRET999" not in hist.request_body
        assert hist.response_headers["set-cookie"] == "[REDACTED]"

        # Log filter scrubs %s-formatted args and URL query secrets
        record = logging.LogRecord(
            name="test",
            level=logging.INFO,
            pathname=__file__,
            lineno=1,
            msg="HTTP Request: %s %s Header: %s",
            args=("GET", "https://api.example.test/x?token=abc123", "Bearer tok_xyz"),
            exc_info=None,
        )
        SecretRedactionFilter().filter(record)
        rendered = record.getMessage()
        assert "abc123" not in rendered
        assert "tok_xyz" not in rendered

    def test_put_request_omitting_auth_config_preserves_encrypted_secret(self) -> None:
        req = ApiRequest.objects.create(
            collection=self.col,
            name="Authed",
            method="GET",
            url="https://api.example.test/me",
            auth_type=AuthType.BEARER,
            auth_config_encrypted=merge_and_encrypt_auth_config({"token": "keep_me_secret"}),
        )
        put_resp = self.client.put(
            f"/api/v1/collections/requests/{req.id}/",
            {
                "collection": str(self.col.id),
                "name": "Authed Renamed",
                "method": "GET",
                "url": "https://api.example.test/me",
                "auth_type": AuthType.BEARER,
            },
            format="json",
        )
        assert put_resp.status_code == 200
        req.refresh_from_db()
        assert decrypt_auth_config(req.auth_config_encrypted)["token"] == "keep_me_secret"

    def test_collection_default_auth_inherited_on_execution(self) -> None:
        self.col.default_auth_type = AuthType.BEARER
        self.col.default_auth_config_encrypted = merge_and_encrypt_auth_config(
            {"token": "col_token_abc"}
        )
        self.col.save()

        seen_auth: list[str] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen_auth.append(request.headers.get("authorization", ""))
            return httpx.Response(200, json={"ok": True})

        RequestExecutionService.execute(
            ExecutionRequest(
                workspace=self.ws,
                collection=self.col,
                method="GET",
                url="https://api.example.test/items",
                auth_type=AuthType.NONE,
                save_history=False,
                approved_secret_hosts=["api.example.test"],
            ),
            transport=httpx.MockTransport(handler),
        )
        assert seen_auth == ["Bearer col_token_abc"]

    def test_ssrf_blocks_cgnat_and_malformed_port_returns_400(self) -> None:
        with pytest.raises(UrlSafetyError) as exc_cgnat:
            UrlSafetyService.validate_and_prepare(
                "http://100.100.100.200/latest/meta-data/",
                block_private_ips=True,
            )
        assert exc_cgnat.value.code == "ssrf_blocked"

        with pytest.raises(UrlSafetyError) as exc_port:
            UrlSafetyService.validate_and_prepare(
                "http://example.com:{{port}}/health",
                block_private_ips=False,
            )
        assert exc_port.value.code == "invalid_url"

    def test_monitor_alert_state_machine_and_scoped_acknowledge_all(self) -> None:
        req1 = ApiRequest.objects.create(
            collection=self.col, name="Health 1", method="GET", url="https://api.example.test/h1"
        )
        req2 = ApiRequest.objects.create(
            collection=self.col, name="Health 2", method="GET", url="https://api.example.test/h2"
        )
        mon1 = Monitor.objects.create(
            workspace=self.ws,
            request=req1,
            name="Mon 1",
            failure_threshold=2,
            latency_threshold_ms=5000,
        )
        mon2 = Monitor.objects.create(
            workspace=self.ws,
            request=req2,
            name="Mon 2",
            failure_threshold=1,
        )

        # 1 transient failure (< threshold 2) -> then recovery must NOT fire spurious RECOVERED
        fail_transport = httpx.MockTransport(lambda _r: httpx.Response(500))
        ok_transport = httpx.MockTransport(lambda _r: httpx.Response(200))
        MonitorRunnerService.execute_check(mon1, transport=fail_transport)
        MonitorRunnerService.execute_check(mon1, transport=ok_transport)
        assert not MonitorAlert.objects.filter(
            monitor=mon1, alert_type=AlertType.RECOVERED
        ).exists()

        # Scoped acknowledge-all with monitor_id only acknowledges mon2, not mon1
        MonitorAlert.objects.create(monitor=mon1, alert_type=AlertType.DOWN, message="m1 down")
        MonitorAlert.objects.create(monitor=mon2, alert_type=AlertType.DOWN, message="m2 down")
        ack = self.client.post(
            "/api/v1/monitoring/alerts/acknowledge-all/",
            {"workspace_id": str(self.ws.id), "monitor_id": str(mon2.id)},
            format="json",
        )
        assert ack.status_code == 200
        assert ack.json()["acknowledged_count"] == 1
        assert MonitorAlert.objects.filter(monitor=mon1, is_acknowledged=False).count() == 1
        assert MonitorAlert.objects.filter(monitor=mon2, is_acknowledged=False).count() == 0

    def test_openapi_yaml_date_and_postman_edge_cases(self) -> None:
        yaml_with_date = """
openapi: 3.0.3
info:
  title: Date API
paths:
  /events:
    post:
      summary: Create Event
      requestBody:
        content:
          application/json:
            example:
              date: 2026-01-15
          application/x-www-form-urlencoded:
            schema:
              type: object
              properties: null
      responses:
        '201':
          description: Created
          content:
            application/json:
              example:
                created_on: 2026-01-15
"""
        resp = self.client.post(
            "/api/v1/docs/openapi/import/",
            {"workspace_id": str(self.ws.id), "spec": yaml_with_date},
            format="json",
        )
        assert resp.status_code == 201

        # Postman export with {{port}} and import with options.raw = null
        ApiRequest.objects.create(
            collection=self.col,
            name="Templated Port",
            method="GET",
            url="https://api.example.test:{{port}}/v1/ping",
        )
        exported = CollectionTransferService.export_postman_v21(self.col)
        assert exported["info"]["name"] == "Audit Col"

        imported = CollectionTransferService.import_payload(
            self.ws,
            {
                "info": {"name": "Null Raw Opts"},
                "item": [
                    {
                        "name": "Raw Req",
                        "request": {
                            "method": "POST",
                            "url": "https://api.example.test/raw",
                            "body": {"mode": "raw", "raw": "hello", "options": {"raw": None}},
                        },
                    }
                ],
            },
        )
        assert imported.requests.count() == 1

    def test_testing_extractors_json_path_and_missing_async_suite(self) -> None:
        assert resolve_json_path({"a": 1}, "") == (False, None)
        assert resolve_json_path({"a": 1}, "$") == (True, {"a": 1})

        outcome = VariableExtractorService.extract(
            [
                ExtractorSpec(
                    source=ExtractorSource.REGEX,
                    expression=r"(foo)|(bar)",
                    target_variable="matched",
                )
            ],
            status_code=200,
            response_headers={},
            response_body="value=bar",
        )
        assert outcome.runtime_variables["matched"] == ("bar", False)

        result = run_test_suite_async("00000000-0000-0000-0000-000000000000")
        assert result["status"] == "missing"

    def test_analytics_falls_back_when_redis_unavailable(self) -> None:
        with patch("apps.analytics.services.cache.get", side_effect=RuntimeError("Redis down")):
            with patch("apps.analytics.services.cache.set", side_effect=RuntimeError("Redis down")):
                data = AnalyticsService.get_dashboard(str(self.ws.id), range_key="7d")
        assert data["requests_summary"]["total"] == 0
