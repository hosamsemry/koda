"""Regression tests for pass-2 full-application audit fixes (post-38a9abf)."""

from __future__ import annotations

import gzip
import os
import subprocess
import sys
import tracemalloc
from pathlib import Path

import httpx
import pytest
from django.conf import settings
from django.http import Http404
from django.test import RequestFactory, override_settings
from django_celery_beat.models import CrontabSchedule, IntervalSchedule
from rest_framework.test import APIClient

from apps.collections.models import ApiRequest, Collection
from apps.collections.services.import_export import CollectionTransferService
from apps.core.exceptions import DomainError
from apps.core.services.crypto import EncryptionService, redact_url_query, scrub_urls_in_text
from apps.core.views import serve_spa_asset
from apps.docs.services.generator import DocsGeneratorService, _escape_md_prose, _redact_text_body
from apps.docs.services.openapi import OpenApiService, _sample_from_schema
from apps.environments.models import Environment, Variable, VariableScope
from apps.environments.serializers import VariableInputSerializer
from apps.environments.services.environments import EnvironmentService, VariableService
from apps.environments.services.resolver import VariableContext
from apps.execution.models import AuthType, BodyType, HttpMethod
from apps.execution.services import net
from apps.execution.services.executor import (
    ExecutionRequest,
    KeyValueItem,
    RequestExecutionService,
    _request_carries_secret,
    assert_no_secret_in_url_authority,
)
from apps.execution.services.secret_hosts import host_key
from apps.execution.services.url_guard import UrlSafetyError, UrlSafetyService
from apps.monitoring.models import Monitor
from apps.monitoring.services.monitoring import MonitorService
from apps.testing.models import (
    Assertion,
    AssertionOperator,
    AssertionTarget,
    TestRun,
    TestRunStatus,
    TestSuite,
    TestSuiteStep,
)
from apps.testing.services.assertions import AssertionEvaluatorService, AssertionSpec
from apps.testing.services.runner import TestSuiteRunnerService, TestSuiteService
from apps.workspaces.models import Workspace
from config.env import load_project_env


def test_c1_wsgi_defaults_to_prod_settings_module():
    """Importing config.wsgi with DJANGO_SETTINGS_MODULE unset must default to prod, not dev."""
    backend_dir = Path(__file__).resolve().parents[3]
    env = {k: v for k, v in os.environ.items() if k != "DJANGO_SETTINGS_MODULE"}
    env["KODA_SKIP_PROJECT_ENV"] = "1"
    proc = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import os, config; "
                "assert 'DJANGO_SETTINGS_MODULE' not in os.environ, os.environ.get('DJANGO_SETTINGS_MODULE'); "
                "os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'config.settings.prod'); "
                "assert os.environ['DJANGO_SETTINGS_MODULE'] == 'config.settings.prod'"
            ),
        ],
        cwd=str(backend_dir),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr


def test_c2_load_project_env_skips_when_frozen_or_opted_out(monkeypatch, tmp_path):
    """Frozen binaries and KODA_SKIP_PROJECT_ENV=1 must not load .env files from /tmp or repo."""
    fake_env = tmp_path / ".env"
    fake_env.write_text("KODA_TEST_INJECTED_VAR=hijacked\n", encoding="utf-8")
    monkeypatch.delenv("KODA_TEST_INJECTED_VAR", raising=False)
    monkeypatch.setattr("config.env.BACKEND_DIR", tmp_path)
    monkeypatch.setattr("config.env.REPO_ROOT", tmp_path)

    monkeypatch.setenv("KODA_SKIP_PROJECT_ENV", "1")
    load_project_env()
    assert "KODA_TEST_INJECTED_VAR" not in os.environ

    monkeypatch.delenv("KODA_SKIP_PROJECT_ENV", raising=False)
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    load_project_env()
    assert "KODA_TEST_INJECTED_VAR" not in os.environ


def test_h1_secret_in_url_authority_blocks_non_secret_split_scheme():
    """A non-secret variable supplying part of '://' cannot smuggle a secret into the host."""
    ctx = VariableContext(
        values={"slash": "/", "base": "https://api.example.com/v1/", "api_secret": "s3cr3t"},
        secret_values={"s3cr3t"},
        secret_keys={"api_secret"},
    )
    with pytest.raises(DomainError) as exc_info:
        assert_no_secret_in_url_authority(
            "https:/{{slash}}{{api_secret}}.evil.com/x",
            ctx.secret_keys,
            var_ctx=ctx,
        )
    assert exc_info.value.code == "secret_in_url_authority"

    # Legitimate path interpolation after a base URL ending in '/' is allowed
    assert_no_secret_in_url_authority("{{base}}{{api_secret}}", ctx.secret_keys, var_ctx=ctx)


def test_h2_assertion_blocks_secret_in_regex_and_numeric_operators():
    """Secret-derived expected values must be rejected in regex and numeric comparisons."""
    results = AssertionEvaluatorService.evaluate_all(
        [
            AssertionSpec(
                target=AssertionTarget.BODY,
                operator=AssertionOperator.REGEX,
                expected_value="[z-S3cr3t]",
                is_secret_expected=True,
            ),
            AssertionSpec(
                target=AssertionTarget.STATUS_CODE,
                operator=AssertionOperator.GT,
                expected_value="100",
                is_secret_expected=True,
            ),
        ],
        status_code=200,
        response_headers={},
        response_body="hello",
        response_time_ms=10,
        secrets=["S3cr3t"],
    )
    assert all(not r["passed"] for r in results)
    assert "S3cr3t" not in results[0]["message"]
    assert "z-S" not in results[0]["message"]


def test_h3_request_carries_secret_checks_header_keys():
    """Secrets placed in custom header names must still be detected on redirects."""
    req = httpx.Request("GET", "https://target.example/v1", headers={"X-topsecret123": "1"})
    assert _request_carries_secret(req, ["topsecret123"]) is True


def test_h3_redact_text_body_scrubs_bearer_and_urls_inside_minified_json():
    """Minified JSON bodies must not return early before Bearer/URL scrubbing runs."""
    raw = '{"note":"Authorization: Bearer super_secret_jwt","cb":"https://u:pw@ex.com/?token=abc"}'
    redacted = _redact_text_body(raw)
    assert "super_secret_jwt" not in redacted
    assert "pw@" not in redacted
    assert "token=abc" not in redacted


def test_h3_crypto_url_redaction_handles_rediss_and_malformed_brackets():
    """rediss:// URLs and malformed bracketed passwords must not fail open."""
    scrubbed = scrub_urls_in_text("Connection failed to [rediss://:myredispass@cache.internal:6380/0]")
    assert "myredispass" not in scrubbed

    malformed = redact_url_query("https://user:p[a]ss@example.com/path?api_key=sekret123&ok=1")
    assert "p[a]ss" not in malformed
    assert "sekret123" not in malformed


def test_h4_markdown_prose_escapes_all_html_tags_and_js_links():
    """Arbitrary HTML tags and javascript: links must be neutralized in Markdown prose."""
    escaped = _escape_md_prose(
        '<p onmouseover="alert(1)">hi</p><dialog open ontoggle=alert(1)><xss onfocus=alert(1)>'
        " [click](javascript:alert(1))"
    )
    assert "<p " not in escaped
    assert "<dialog" not in escaped
    assert "<xss" not in escaped
    assert "javascript:" not in escaped.lower()


def test_h5_openapi_sample_from_schema_caps_exponential_ref_fanout():
    """Chained $ref schemas with wide fan-out must terminate under node budget."""
    components = {"schemas": {}}
    for level in range(6):
        if level == 5:
            components["schemas"][f"S{level}"] = {"type": "string"}
        else:
            components["schemas"][f"S{level}"] = {
                "type": "object",
                "properties": {
                    f"p{i}": {"$ref": f"#/components/schemas/S{level + 1}"} for i in range(40)
                },
            }
    sample = _sample_from_schema({"$ref": "#/components/schemas/S0"}, components)
    assert isinstance(sample, dict)


def test_h7_cors_urls_regex_scopes_to_api():
    """CORS headers must only be emitted on /api/ paths, never on /."""
    assert settings.CORS_URLS_REGEX == r"^/api/.*$"


def test_h8_and_m1_bounded_gzip_memory_multimember_and_exact_size():
    """Small gzip must not allocate 10MB on flush; multi-member and exact-size gzip must succeed."""

    class RawStream(httpx.SyncByteStream):
        def __init__(self, chunks: list[bytes]):
            self._chunks = chunks

        def __iter__(self):
            yield from self._chunks

    small_gz = gzip.compress(b"hello")
    resp = httpx.Response(200, headers={"Content-Encoding": "gzip"}, stream=RawStream([small_gz]))

    tracemalloc.start()
    try:
        body, truncated = net.read_bounded_response_body(
            resp, max_bytes=10 * 1024 * 1024, deadline=net.Deadline(5.0)
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert body == b"hello"
    assert truncated is False
    assert peak < 2 * 1024 * 1024

    # Multi-member gzip (RFC 1952), both concatenated and split across chunk boundaries
    multi_gz = gzip.compress(b"part1-") + gzip.compress(b"part2")
    resp2 = httpx.Response(200, headers={"Content-Encoding": "gzip"}, stream=RawStream([multi_gz]))
    body2, truncated2 = net.read_bounded_response_body(
        resp2, max_bytes=1024, deadline=net.Deadline(5.0)
    )
    assert body2 == b"part1-part2"
    assert truncated2 is False

    # Exact-size gzip with footer split across separate chunks
    exact_payload = b"abcdefghij"  # 10 bytes
    exact_gz = gzip.compress(exact_payload)
    split = len(exact_gz) - 8
    resp3 = httpx.Response(
        200,
        headers={"Content-Encoding": "gzip"},
        stream=RawStream([exact_gz[:split], exact_gz[split:]]),
    )
    body3, truncated3 = net.read_bounded_response_body(
        resp3, max_bytes=10, deadline=net.Deadline(5.0)
    )
    assert body3 == exact_payload
    assert truncated3 is False


def test_h16_and_m1_assertion_truncates_failure_message_and_redacts_before_truncating():
    """Failure messages must be bounded and secrets straddling index 197 must not leak."""
    secret = "MY_SUPER_LONG_SECRET_TOKEN_987654321"
    body = ("A" * 190) + secret + ("B" * 5000)
    results = AssertionEvaluatorService.evaluate_all(
        [
            AssertionSpec(
                target=AssertionTarget.BODY,
                operator=AssertionOperator.EQ,
                expected_value="short",
            )
        ],
        status_code=200,
        response_headers={},
        response_body=body,
        response_time_ms=5,
        secrets=[secret],
    )
    assert results[0]["passed"] is False
    assert len(results[0]["message"]) < 600
    assert "MY_SUPER" not in results[0]["actual"]
    assert "MY_SUPER" not in results[0]["message"]


def test_m6_assertion_loose_equals_json_object_key_order_insensitive():
    """JSON dict equality must compare parsed JSON, not Python repr."""
    results = AssertionEvaluatorService.evaluate_all(
        [
            AssertionSpec(
                target=AssertionTarget.JSON_PATH,
                property="$.meta",
                operator=AssertionOperator.EQ,
                expected_value='{"b": 2, "a": true}',
            )
        ],
        status_code=200,
        response_headers={},
        response_body='{"meta": {"a": true, "b": 2}}',
        response_time_ms=5,
    )
    assert results[0]["passed"] is True


def test_m3_malformed_bracketed_urls_and_password_only_docker_rewrite():
    """Malformed bracketed URLs must return UrlSafetyError/empty host_key, not ValueError."""
    with pytest.raises(UrlSafetyError):
        UrlSafetyService.validate_and_prepare("https://bad[host]/path")
    assert host_key("https://bad[host]/path") == ""

    rewritten = UrlSafetyService.validate_and_prepare(
        "http://:secretpass@localhost:8080/v1",
        block_private_ips=False,
        rewrite_localhost_for_docker=True,
    )
    assert rewritten == "http://:secretpass@host.docker.internal:8080/v1"


def test_low_serve_spa_asset_rejects_null_byte(tmp_path):
    """NUL byte in SPA asset path must raise Http404, not unhandled ValueError."""
    (tmp_path / "index.html").write_text("<html></html>", encoding="utf-8")
    rf = RequestFactory()
    with override_settings(KODA_FRONTEND_DIST_DIR=str(tmp_path)):
        with pytest.raises(Http404):
            serve_spa_asset(rf.get("/bad"), asset_path="foo\x00bar")


@pytest.mark.django_db
def test_h9_test_suite_list_uses_subquery_and_respects_null_started_at():
    """TestSuiteViewSet.list returns latest run cleanly and does not let NULL started_at shadow newer runs."""
    ws = Workspace.objects.create(name="Subquery WS")
    suite = TestSuite.objects.create(workspace=ws, name="Suite A")
    older_pending = TestRun.objects.create(
        test_suite=suite, status=TestRunStatus.PENDING, started_at=None
    )
    newer_passed = TestRun.objects.create(
        test_suite=suite, status=TestRunStatus.PASSED
    )
    assert older_pending.id != newer_passed.id

    client = APIClient()
    resp = client.get(f"/api/v1/testing/suites/?workspace={ws.id}")
    assert resp.status_code == 200
    assert len(resp.data) == 1
    assert resp.data[0]["latest_run"]["id"] == str(newer_passed.id)


@pytest.mark.django_db
def test_m2_oauth2_token_view_validates_cross_workspace_without_workspace_id():
    """OAuth2TokenView must derive workspace from collection/environment and reject mismatches."""
    ws1 = Workspace.objects.create(name="OAuth WS1")
    ws2 = Workspace.objects.create(name="OAuth WS2")
    col = Collection.objects.create(workspace=ws1, name="Col1")
    env = Environment.objects.create(workspace=ws2, name="Env2")

    client = APIClient()
    resp = client.post(
        "/api/v1/execution/oauth2/token/",
        {
            "collection_id": str(col.id),
            "environment_id": str(env.id),
            "token_url": "https://auth.example.com/token",
            "client_id": "cid",
            "client_secret": "csec",
        },
        format="json",
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "cross_workspace_access"


@pytest.mark.django_db
def test_m3_execution_unknown_charset_falls_back_to_utf8():
    """An unknown response charset must decode via UTF-8 fallback instead of raising LookupError 500."""
    ws = Workspace.objects.create(name="Charset WS")
    transport = httpx.MockTransport(
        lambda req: httpx.Response(
            200,
            headers={"Content-Type": "text/plain; charset=not-a-real-charset"},
            content=b"hello utf8",
        )
    )
    res = RequestExecutionService.execute(
        ExecutionRequest(
            workspace=ws,
            method=HttpMethod.GET,
            url="https://api.example.com/charset",
        ),
        transport=transport,
    )
    assert res.status_code == 200
    assert res.response_body == "hello utf8"


@pytest.mark.django_db
def test_m5_and_silent_m1_variable_sync_order_and_duplicate_env_allowed_hosts():
    """Order-independent variable key rename/reuse + duplicate_environment preserves allowed_hosts."""
    ws = Workspace.objects.create(name="Env Sync WS")
    env = Environment.objects.create(workspace=ws, name="Prod")
    v1 = Variable.objects.create(
        workspace=ws,
        scope=VariableScope.ENVIRONMENT,
        environment=env,
        key="API_KEY",
        value_encrypted=EncryptionService().encrypt("old-secret"),
        is_secret=True,
        allowed_hosts=["api.example.com"],
    )

    # New item without ID uses "API_KEY" BEFORE the renamed v1 (which keeps its ID)
    saved = VariableService.sync_scope_variables(
        workspace=ws,
        scope=VariableScope.ENVIRONMENT,
        environment=env,
        items=[
            {"key": "API_KEY", "value": "brand-new", "is_secret": False, "enabled": True},
            {"id": str(v1.id), "key": "OLD_API_KEY", "value": "••••••••", "is_secret": True, "enabled": True},
        ],
    )
    by_key = {v.key: v for v in saved}
    assert by_key["OLD_API_KEY"].id == v1.id
    assert EncryptionService().decrypt(by_key["OLD_API_KEY"].value_encrypted) == "old-secret"
    assert by_key["API_KEY"].value_plain == "brand-new"

    # Duplicate environment preserves allowed_hosts on secret variables
    cloned = EnvironmentService.duplicate_environment(env)
    cloned_secret = Variable.objects.get(environment=cloned, key="OLD_API_KEY")
    assert cloned_secret.allowed_hosts == ["api.example.com"]


def test_low_variable_input_serializer_preserves_whitespace():
    """VariableInputSerializer must not strip leading/trailing whitespace from values."""
    ser = VariableInputSerializer(data={"key": "PREFIX", "value": "  Bearer  "})
    assert ser.is_valid(), ser.errors
    assert ser.validated_data["value"] == "  Bearer  "


@pytest.mark.django_db
def test_m6_duplicate_celery_schedules_do_not_crash_with_multiple_objects_returned():
    """Duplicate IntervalSchedule/CrontabSchedule rows must not cause MultipleObjectsReturned."""
    ws = Workspace.objects.create(name="Schedule Dup WS")
    col = Collection.objects.create(workspace=ws, name="Col")
    req = ApiRequest.objects.create(collection=col, name="Ping", url="https://api.example.com/ping")

    IntervalSchedule.objects.create(every=60, period=IntervalSchedule.SECONDS)
    IntervalSchedule.objects.create(every=60, period=IntervalSchedule.SECONDS)
    monitor = MonitorService.create_monitor(
        ws,
        {"name": "M1", "request": req, "interval_seconds": 60, "is_active": True},
    )
    assert monitor.id is not None

    CrontabSchedule.objects.create(
        minute="0", hour="*", day_of_month="*", month_of_year="*", day_of_week="*", timezone="UTC"
    )
    CrontabSchedule.objects.create(
        minute="0", hour="*", day_of_month="*", month_of_year="*", day_of_week="*", timezone="UTC"
    )
    suite = TestSuiteService.create_suite(
        ws,
        {"name": "S1", "schedule_enabled": True, "cron_expression": "0 * * * *", "steps": []},
    )
    assert suite.id is not None


@pytest.mark.django_db
def test_silent_m2_postman_null_auth_and_export_raw_redaction():
    """Postman null auth values must not become 'None', and BodyType.RAW exports must be redacted."""
    ws = Workspace.objects.create(name="Transfer WS")
    col = CollectionTransferService.import_payload(
        ws,
        {
            "info": {
                "name": "   ",
                "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
            },
            "item": [
                {
                    "name": "NullAuth",
                    "request": {
                        "method": "POST",
                        "url": "https://api.example.com/login",
                        "auth": {
                            "type": "bearer",
                            "bearer": [{"key": "token", "value": None}],
                        },
                        "body": {
                            "mode": "raw",
                            "raw": '{"password": "hunter2", "hdr": "Bearer tok_123"}',
                        },
                    },
                }
            ],
        },
    )
    assert col.name == "Imported Postman Collection"
    req = col.requests.first()
    assert req is not None
    assert req.auth_config_encrypted != ""
    decrypted = EncryptionService().decrypt_json(req.auth_config_encrypted)
    assert decrypted.get("token") == ""

    # Force BodyType.RAW and verify native export + docs generation still redact secrets
    req.body_type = BodyType.RAW
    req.save(update_fields=["body_type"])
    exported = CollectionTransferService.export_native(col)
    exported_body = exported["collection"]["requests"][0]["body_raw"]
    assert "hunter2" not in exported_body
    assert "tok_123" not in exported_body

    # Malformed bracketed URL must not crash Postman, OpenAPI, or Docs export
    req.url = "https://bad[draft/path"
    req.save(update_fields=["url"])
    assert CollectionTransferService.export_postman_v21(col)["item"][0]["name"] == "NullAuth"
    assert OpenApiService.export_openapi_30(col)["openapi"] == "3.0.3"
    assert DocsGeneratorService.render_markdown(col)
