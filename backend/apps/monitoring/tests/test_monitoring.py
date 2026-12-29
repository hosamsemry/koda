from unittest.mock import patch

import httpx
import pytest
from django_celery_beat.models import PeriodicTask
from rest_framework.test import APIClient

from apps.collections.models import ApiRequest, Collection
from apps.monitoring.models import AlertType, Monitor, MonitorAlert, MonitorStatus
from apps.monitoring.services.monitoring import MonitorRunnerService
from apps.monitoring.tasks import run_monitor_check
from apps.testing.models import Assertion, AssertionOperator, AssertionTarget
from apps.workspaces.models import Workspace


@pytest.mark.django_db
class TestMonitoringAndAlerts:
    def setup_method(self):
        self.client = APIClient()
        self.ws = Workspace.objects.create(name="Monitoring WS")
        self.col = Collection.objects.create(workspace=self.ws, name="Services")
        self.req = ApiRequest.objects.create(
            collection=self.col,
            name="Health Endpoint",
            method="GET",
            url="https://svc.example.test/health",
        )

    def test_monitor_periodic_task_sync_and_cleanup(self):
        resp = self.client.post(
            "/api/v1/monitoring/monitors/",
            {
                "workspace": str(self.ws.id),
                "request": str(self.req.id),
                "name": "API Health",
                "interval_seconds": 60,
                "failure_threshold": 2,
                "latency_threshold_ms": 500,
                "is_active": True,
            },
            format="json",
        )
        assert resp.status_code == 201
        mon_id = resp.json()["id"]
        assert PeriodicTask.objects.filter(name=f"getman:monitor:{mon_id}").exists()

        # Pausing removes PeriodicTask
        pause = self.client.patch(
            f"/api/v1/monitoring/monitors/{mon_id}/",
            {"is_active": False},
            format="json",
        )
        assert pause.status_code == 200
        assert not PeriodicTask.objects.filter(name=f"getman:monitor:{mon_id}").exists()

        # Re-enabling recreates it, deleting removes it
        self.client.patch(
            f"/api/v1/monitoring/monitors/{mon_id}/", {"is_active": True}, format="json"
        )
        assert PeriodicTask.objects.filter(name=f"getman:monitor:{mon_id}").exists()
        self.client.delete(f"/api/v1/monitoring/monitors/{mon_id}/")
        assert not PeriodicTask.objects.filter(name=f"getman:monitor:{mon_id}").exists()

    def test_failure_threshold_down_alert_and_recovery_transition(self):
        monitor = Monitor.objects.create(
            workspace=self.ws,
            request=self.req,
            name="Checkout Health",
            interval_seconds=60,
            failure_threshold=2,
            is_active=True,
        )

        ok_transport = httpx.MockTransport(lambda r: httpx.Response(200, json={"status": "ok"}))
        fail_transport = httpx.MockTransport(lambda r: httpx.Response(503, text="unavailable"))

        # Check 1: UP
        MonitorRunnerService.execute_check(monitor, transport=ok_transport)
        monitor.refresh_from_db()
        assert monitor.current_status == MonitorStatus.UP
        assert MonitorAlert.objects.filter(monitor=monitor).count() == 0

        # Failure 1 (below threshold=2 -> no DOWN alert yet)
        MonitorRunnerService.execute_check(monitor, transport=fail_transport)
        monitor.refresh_from_db()
        assert monitor.consecutive_failures == 1
        assert monitor.current_status == MonitorStatus.UP
        assert MonitorAlert.objects.filter(monitor=monitor, alert_type=AlertType.DOWN).count() == 0

        # Failure 2 (reaches threshold=2 -> DOWN + alert)
        MonitorRunnerService.execute_check(monitor, transport=fail_transport)
        monitor.refresh_from_db()
        assert monitor.consecutive_failures == 2
        assert monitor.current_status == MonitorStatus.DOWN
        assert MonitorAlert.objects.filter(monitor=monitor, alert_type=AlertType.DOWN).count() == 1

        # Failure 3 (already DOWN -> no duplicate DOWN alert spam)
        MonitorRunnerService.execute_check(monitor, transport=fail_transport)
        assert MonitorAlert.objects.filter(monitor=monitor, alert_type=AlertType.DOWN).count() == 1

        # Recovery -> UP + RECOVERED alert + resolves DOWN alert
        MonitorRunnerService.execute_check(monitor, transport=ok_transport)
        monitor.refresh_from_db()
        assert monitor.current_status == MonitorStatus.UP
        assert monitor.consecutive_failures == 0
        assert (
            MonitorAlert.objects.filter(monitor=monitor, alert_type=AlertType.RECOVERED).count()
            == 1
        )
        down_alert = MonitorAlert.objects.get(monitor=monitor, alert_type=AlertType.DOWN)
        assert down_alert.resolved_at is not None

        # Acknowledge single alert via API (verifies unsliced queryset lookup)
        ack_one = self.client.post(f"/api/v1/monitoring/alerts/{down_alert.id}/acknowledge/")
        assert ack_one.status_code == 200
        assert ack_one.json()["is_acknowledged"] is True

        # Acknowledge remaining alerts via API
        ack_all = self.client.post(
            "/api/v1/monitoring/alerts/acknowledge-all/",
            {"workspace_id": str(self.ws.id)},
            format="json",
        )
        assert ack_all.status_code == 200
        assert ack_all.json()["acknowledged_count"] == 1

    def test_monitor_evaluates_request_assertions_and_celery_task(self):
        Assertion.objects.create(
            request=self.req,
            target=AssertionTarget.JSON_PATH,
            property="$.healthy",
            operator=AssertionOperator.EQ,
            expected_value="true",
        )
        monitor = Monitor.objects.create(
            workspace=self.ws,
            request=self.req,
            name="Assertion Monitor",
            failure_threshold=1,
            is_active=True,
        )

        # HTTP 200 but assertion fails -> DOWN
        bad_json_transport = httpx.MockTransport(
            lambda r: httpx.Response(200, json={"healthy": False})
        )
        check = MonitorRunnerService.execute_check(monitor, transport=bad_json_transport)
        monitor.refresh_from_db()
        assert check.is_up is False
        assert check.assertions_passed is False
        assert monitor.current_status == MonitorStatus.DOWN

        # Celery task execution with healthy response recovers it
        good_transport = httpx.MockTransport(lambda r: httpx.Response(200, json={"healthy": True}))
        orig = MonitorRunnerService.execute_check

        def patched(m, **kwargs):
            return orig(m, transport=good_transport)

        with patch.object(MonitorRunnerService, "execute_check", side_effect=patched):
            res = run_monitor_check.delay(str(monitor.id)).get(timeout=5)
        assert res["is_up"] is True

    def test_monitor_metrics_downsampling_preserves_outages_and_full_window_stats(self):
        from datetime import timedelta

        from django.utils import timezone

        from apps.monitoring.models import MonitorCheck

        monitor = Monitor.objects.create(
            workspace=self.ws,
            request=self.req,
            name="7d Metrics Monitor",
            interval_seconds=60,
            is_active=True,
        )
        now = timezone.now()
        checks = []
        # Create 40 checks spread across 6 days (including 2 outages in the middle)
        for i in range(40):
            ts = now - timedelta(hours=140) + timedelta(hours=i * 3.5)
            is_fail = i in (10, 25)
            chk = MonitorCheck.objects.create(
                monitor=monitor,
                status_code=503 if is_fail else 200,
                response_time_ms=800 if is_fail else 100 + i,
                is_up=not is_fail,
                is_degraded=False,
                error_message="Service unavailable" if is_fail else "",
            )
            MonitorCheck.objects.filter(pk=chk.pk).update(checked_at=ts)
            checks.append(chk)

        resp = self.client.get(
            f"/api/v1/monitoring/monitors/{monitor.id}/metrics/",
            {"hours": 168, "max_points": 12},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["hours"] == 168
        assert body["stats"]["total_checks"] == 40
        assert body["stats"]["up_checks"] == 38
        assert body["stats"]["down_checks"] == 2
        assert body["stats"]["uptime_pct"] == 95.0
        assert body["stats"]["p95_response_time_ms"] is not None
        assert len(body["points"]) <= 12
        # Outages must never be averaged away during downsampling
        down_points = [p for p in body["points"] if not p["is_up"]]
        assert len(down_points) == 2
        assert all(p["failed_count"] >= 1 for p in down_points)
        assert all(p["error_message"] == "Service unavailable" for p in down_points)

    def test_monitor_checks_filtering_pagination_and_assertion_count(self):
        from apps.monitoring.models import MonitorCheck

        Assertion.objects.create(
            request=self.req,
            target=AssertionTarget.STATUS_CODE,
            operator=AssertionOperator.EQ,
            expected_value="200",
            enabled=True,
        )
        Assertion.objects.create(
            request=self.req,
            target=AssertionTarget.RESPONSE_TIME,
            operator=AssertionOperator.LT,
            expected_value="500",
            enabled=False,
        )
        monitor = Monitor.objects.create(
            workspace=self.ws,
            request=self.req,
            name="Filtered Checks Monitor",
            is_active=True,
        )

        # Monitor list/detail reports enabled assertion_count
        mon_resp = self.client.get(f"/api/v1/monitoring/monitors/{monitor.id}/")
        assert mon_resp.status_code == 200
        assert mon_resp.json()["assertion_count"] == 1

        MonitorCheck.objects.create(
            monitor=monitor, status_code=200, response_time_ms=80, is_up=True, is_degraded=False
        )
        MonitorCheck.objects.create(
            monitor=monitor, status_code=200, response_time_ms=650, is_up=True, is_degraded=True
        )
        MonitorCheck.objects.create(
            monitor=monitor,
            status_code=500,
            response_time_ms=120,
            is_up=False,
            is_degraded=False,
            error_message="boom",
        )

        all_resp = self.client.get(
            f"/api/v1/monitoring/monitors/{monitor.id}/checks/",
            {"hours": 24, "limit": 2, "offset": 0},
        )
        assert all_resp.status_code == 200
        assert all_resp["X-Total-Count"] == "3"
        assert len(all_resp.json()) == 2

        failed_resp = self.client.get(
            f"/api/v1/monitoring/monitors/{monitor.id}/checks/",
            {"hours": 24, "status": "failed"},
        )
        assert failed_resp.status_code == 200
        assert failed_resp["X-Total-Count"] == "1"
        assert failed_resp.json()[0]["status_code"] == 500

        degraded_resp = self.client.get(
            f"/api/v1/monitoring/monitors/{monitor.id}/checks/",
            {"hours": 24, "status": "degraded"},
        )
        assert degraded_resp.status_code == 200
        assert degraded_resp["X-Total-Count"] == "1"
        assert degraded_resp.json()[0]["is_degraded"] is True

    def test_prune_expired_monitor_checks_respects_workspace_retention(self):
        from datetime import timedelta

        from django.utils import timezone

        from apps.monitoring.models import MonitorCheck
        from apps.monitoring.tasks import prune_expired_monitor_checks_task

        self.ws.history_retention_days = 7
        self.ws.save(update_fields=["history_retention_days"])

        monitor = Monitor.objects.create(
            workspace=self.ws,
            request=self.req,
            name="Retention Monitor",
            is_active=True,
        )
        old_check = MonitorCheck.objects.create(
            monitor=monitor, status_code=200, response_time_ms=50, is_up=True
        )
        recent_check = MonitorCheck.objects.create(
            monitor=monitor, status_code=200, response_time_ms=60, is_up=True
        )
        MonitorCheck.objects.filter(pk=old_check.pk).update(
            checked_at=timezone.now() - timedelta(days=10)
        )
        MonitorCheck.objects.filter(pk=recent_check.pk).update(
            checked_at=timezone.now() - timedelta(days=2)
        )

        summary = prune_expired_monitor_checks_task.delay().get(timeout=5)
        assert summary["deleted_count"] == 1
        assert not MonitorCheck.objects.filter(pk=old_check.pk).exists()
        assert MonitorCheck.objects.filter(pk=recent_check.pk).exists()

    def test_monitor_check_persists_assertion_results_and_list_returns_recent_checks(self):
        Assertion.objects.create(
            request=self.req,
            target=AssertionTarget.JSON_PATH,
            property="$.healthy",
            operator=AssertionOperator.EQ,
            expected_value="true",
        )
        monitor = Monitor.objects.create(
            workspace=self.ws,
            request=self.req,
            name="Heartbeat Monitor",
            failure_threshold=1,
            is_active=True,
        )
        MonitorRunnerService.execute_check(
            monitor,
            transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"healthy": True})),
        )
        failed_check = MonitorRunnerService.execute_check(
            monitor,
            transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"healthy": False})),
        )
        assert len(failed_check.assertion_results) == 1
        assert failed_check.assertion_results[0]["passed"] is False
        assert failed_check.assertion_results[0]["actual"] == "false"

        checks_resp = self.client.get(f"/api/v1/monitoring/monitors/{monitor.id}/checks/")
        assert checks_resp.status_code == 200
        assert len(checks_resp.json()[0]["assertion_results"]) == 1

        list_resp = self.client.get(
            "/api/v1/monitoring/monitors/", {"workspace": str(self.ws.id)}
        )
        assert list_resp.status_code == 200
        recent = list_resp.json()[0]["recent_checks"]
        assert len(recent) == 2
        assert recent[0]["is_up"] is True
        assert recent[1]["is_up"] is False

    def test_monitor_duplicate_export_and_webhook_alerts(self):
        import json as pyjson
        from unittest.mock import patch

        from apps.monitoring.models import MonitorCheck

        # Reject unsafe webhook scheme at validation time
        bad_resp = self.client.post(
            "/api/v1/monitoring/monitors/",
            {
                "workspace": str(self.ws.id),
                "request": str(self.req.id),
                "name": "Bad Webhook Monitor",
                "webhook_url": "javascript:alert(1)",
            },
            format="json",
        )
        assert bad_resp.status_code == 400

        monitor = Monitor.objects.create(
            workspace=self.ws,
            request=self.req,
            name="Webhook Monitor",
            failure_threshold=1,
            is_active=True,
            webhook_url="https://hooks.example.test/alerts",
        )

        # Duplicate clones configuration in paused state
        dup_resp = self.client.post(f"/api/v1/monitoring/monitors/{monitor.id}/duplicate/")
        assert dup_resp.status_code == 201
        dup_data = dup_resp.json()
        assert dup_data["name"] == "Webhook Monitor (Copy)"
        assert dup_data["is_active"] is False
        assert dup_data["webhook_url"] == "https://hooks.example.test/alerts"

        # Alert webhook fires on DOWN and RECOVERED transitions
        received_payloads: list[dict] = []

        def webhook_handler(req: httpx.Request) -> httpx.Response:
            received_payloads.append(pyjson.loads(req.content.decode("utf-8")))
            return httpx.Response(200, json={"ok": True})

        webhook_transport = httpx.MockTransport(webhook_handler)
        MonitorRunnerService.execute_check(
            monitor,
            transport=httpx.MockTransport(lambda r: httpx.Response(503, text="unavailable")),
            webhook_transport=webhook_transport,
        )
        MonitorRunnerService.execute_check(
            monitor,
            transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"ok": True})),
            webhook_transport=webhook_transport,
        )
        assert [p["alert_type"] for p in received_payloads] == ["down", "recovered"]
        assert received_payloads[0]["monitor_name"] == "Webhook Monitor"

        # Test-webhook endpoint delegates to MonitorService.send_webhook_notification
        with patch(
            "apps.monitoring.views.MonitorService.send_webhook_notification",
            return_value={
                "delivered": True,
                "status_code": 200,
                "response_time_ms": 42,
                "error_message": "",
            },
        ) as mock_send:
            test_resp = self.client.post(f"/api/v1/monitoring/monitors/{monitor.id}/test-webhook/")
        assert test_resp.status_code == 200
        assert test_resp.json()["delivered"] is True
        mock_send.assert_called_once()

        # Blank webhook returns 400 on test-webhook
        no_hook = Monitor.objects.create(
            workspace=self.ws, request=self.req, name="No Hook", is_active=False
        )
        missing_resp = self.client.post(f"/api/v1/monitoring/monitors/{no_hook.id}/test-webhook/")
        assert missing_resp.status_code == 400

        # CSV & JSON check history export (including formula neutralization)
        MonitorCheck.objects.create(
            monitor=monitor,
            status_code=500,
            response_time_ms=99,
            is_up=False,
            error_message="=CMD('bad')",
        )
        csv_resp = self.client.get(
            f"/api/v1/monitoring/monitors/{monitor.id}/export/",
            {"hours": 24, "export_format": "csv"},
        )
        assert csv_resp.status_code == 200
        assert "text/csv" in csv_resp["Content-Type"]
        csv_text = csv_resp.content.decode("utf-8")
        assert "checked_at,status_code,response_time_ms" in csv_text
        assert "'=CMD('bad')" in csv_text

        json_resp = self.client.get(
            f"/api/v1/monitoring/monitors/{monitor.id}/export/",
            {"hours": 24, "export_format": "json"},
        )
        assert json_resp.status_code == 200
        assert "application/json" in json_resp["Content-Type"]
        assert len(json_resp.json()["checks"]) == 3
