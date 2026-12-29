from unittest.mock import patch

import httpx
import pytest
from django_celery_beat.models import PeriodicTask
from rest_framework.test import APIClient

from apps.collections.models import ApiRequest, Collection
from apps.collections.services.auth_crypto import merge_and_encrypt_auth_config
from apps.core.services.crypto import REDACTED_VALUE
from apps.execution.models import AuthType, HttpMethod, RequestHistory
from apps.testing.models import (
    Assertion,
    AssertionOperator,
    AssertionTarget,
    ExtractorSource,
    StepResultStatus,
    TestRunStatus,
    TestSuite,
    TestSuiteStep,
    VariableExtractor,
)
from apps.testing.services.runner import TestSuiteRunnerService
from apps.testing.tasks import run_scheduled_test_suite
from apps.workspaces.models import Workspace


@pytest.mark.django_db
class TestChainedSuitesAndScheduling:
    def setup_method(self):
        self.client = APIClient()
        self.ws = Workspace.objects.create(name="Testing WS")
        self.col = Collection.objects.create(workspace=self.ws, name="Auth Flow")

    def test_chained_requests_extract_secret_and_pass_to_next_step_with_redaction(self):
        login_req = ApiRequest.objects.create(
            collection=self.col,
            name="Step 1: Login",
            method=HttpMethod.POST,
            url="https://api.example.test/login",
        )
        Assertion.objects.create(
            request=login_req,
            target=AssertionTarget.STATUS_CODE,
            operator=AssertionOperator.EQ,
            expected_value="200",
        )
        VariableExtractor.objects.create(
            request=login_req,
            source=ExtractorSource.JSON_PATH,
            expression="$.access_token",
            target_variable="session_token",
            is_secret=True,
        )
        VariableExtractor.objects.create(
            request=login_req,
            source=ExtractorSource.JSON_PATH,
            expression="$.user.id",
            target_variable="user_id",
            is_secret=False,
        )

        profile_req = ApiRequest.objects.create(
            collection=self.col,
            name="Step 2: Fetch Profile",
            method=HttpMethod.GET,
            url="https://api.example.test/users/{{user_id}}",
            auth_type=AuthType.BEARER,
            auth_config_encrypted=merge_and_encrypt_auth_config(
                {"token": "{{session_token}}", "prefix": "Bearer"}
            ),
        )
        Assertion.objects.create(
            request=profile_req,
            target=AssertionTarget.JSON_PATH,
            property="$.profile.id",
            operator=AssertionOperator.EQ,
            expected_value="99",
        )

        suite = TestSuite.objects.create(workspace=self.ws, name="Auth Chain Suite")
        TestSuiteStep.objects.create(test_suite=suite, request=login_req, position=0)
        TestSuiteStep.objects.create(test_suite=suite, request=profile_req, position=1)

        seen_auth = {}

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/login":
                return httpx.Response(
                    200,
                    json={"access_token": "chained-super-secret", "user": {"id": 99}},
                )
            if request.url.path == "/users/99":
                seen_auth["authorization"] = request.headers.get("authorization")
                return httpx.Response(200, json={"profile": {"id": 99, "name": "Alice"}})
            return httpx.Response(404)

        run = TestSuiteRunnerService.run_suite(suite, transport=httpx.MockTransport(handler))

        assert run.status == TestRunStatus.PASSED
        assert run.total_steps == 2
        assert run.passed_steps == 2
        assert run.failed_steps == 0
        assert run.skipped_steps == 0
        assert seen_auth["authorization"] == "Bearer chained-super-secret"

        step_results = list(run.step_results.order_by("position"))
        assert step_results[0].extracted_var_names == ["session_token", "user_id"]
        assert step_results[1].status == StepResultStatus.PASSED
        assert "chained-super-secret" not in str(step_results[1].assertion_results)

        # History for step 2 must redact the chained secret token
        profile_hist = RequestHistory.objects.get(api_request=profile_req)
        assert profile_hist.request_headers["Authorization"] == REDACTED_VALUE
        assert "chained-super-secret" not in str(profile_hist.request_headers)

    def test_stop_on_failure_skips_remaining_steps_and_respects_disabled_steps(self):
        req1 = ApiRequest.objects.create(
            collection=self.col,
            name="Failing Step",
            method="GET",
            url="https://api.example.test/fail",
        )
        Assertion.objects.create(
            request=req1,
            target=AssertionTarget.STATUS_CODE,
            operator=AssertionOperator.EQ,
            expected_value="200",
        )
        req2 = ApiRequest.objects.create(
            collection=self.col,
            name="Skipped Step",
            method="GET",
            url="https://api.example.test/next",
        )

        suite = TestSuite.objects.create(
            workspace=self.ws, name="Stop On Fail", stop_on_failure=True
        )
        TestSuiteStep.objects.create(test_suite=suite, request=req1, position=0)
        TestSuiteStep.objects.create(test_suite=suite, request=req2, position=1)

        called_paths = []

        def handler(request: httpx.Request) -> httpx.Response:
            called_paths.append(request.url.path)
            return httpx.Response(500, text="boom")

        run = TestSuiteRunnerService.run_suite(suite, transport=httpx.MockTransport(handler))
        assert run.status == TestRunStatus.FAILED
        assert run.failed_steps == 1
        assert run.skipped_steps == 1
        assert called_paths == ["/fail"]

        results = list(run.step_results.order_by("position"))
        assert results[0].status == StepResultStatus.FAILED
        assert results[1].status == StepResultStatus.SKIPPED

    def test_suite_api_cron_schedule_sync_and_scheduled_celery_task(self):
        req = ApiRequest.objects.create(
            collection=self.col, name="Health", method="GET", url="https://api.example.test/health"
        )

        # Invalid cron rejected (both malformed and out-of-range fields!)
        for bad_cron in ("not-a-cron", "99 25 * * *", "*/0 * * * *"):
            bad = self.client.post(
                "/api/v1/testing/suites/",
                {
                    "workspace": str(self.ws.id),
                    "name": "Bad Cron",
                    "schedule_enabled": True,
                    "cron_expression": bad_cron,
                },
                format="json",
            )
            assert bad.status_code == 400
            assert bad.json()["error"]["code"] == "invalid_cron_expression"

        # Valid scheduled suite creates django-celery-beat PeriodicTask
        created = self.client.post(
            "/api/v1/testing/suites/",
            {
                "workspace": str(self.ws.id),
                "name": "Nightly Smoke",
                "schedule_enabled": True,
                "cron_expression": "*/15 * * * *",
                "steps": [{"request": str(req.id), "enabled": True}],
            },
            format="json",
        )
        assert created.status_code == 201
        suite_id = created.json()["id"]
        assert PeriodicTask.objects.filter(name=f"getman:test_suite:{suite_id}").exists()

        # Sync request rules API
        rules_resp = self.client.put(
            f"/api/v1/testing/requests/{req.id}/rules/",
            {
                "assertions": [
                    {
                        "target": "status_code",
                        "operator": "eq",
                        "expected_value": "200",
                    }
                ],
                "extractors": [],
            },
            format="json",
        )
        assert rules_resp.status_code == 200
        assert len(rules_resp.json()["assertions"]) == 1

        # Scheduled Celery task executes suite cleanly
        mock_transport = httpx.MockTransport(lambda r: httpx.Response(200, json={"ok": True}))
        orig_run = TestSuiteRunnerService.run_suite

        def patched_run(suite, **kwargs):
            return orig_run(
                suite,
                transport=mock_transport,
                **{k: v for k, v in kwargs.items() if k != "transport"},
            )

        with patch.object(TestSuiteRunnerService, "run_suite", side_effect=patched_run):
            task_result = run_scheduled_test_suite.delay(suite_id).get(timeout=5)
        assert task_result["status"] == TestRunStatus.PASSED

        # Deleting suite removes PeriodicTask
        del_resp = self.client.delete(f"/api/v1/testing/suites/{suite_id}/")
        assert del_resp.status_code == 204
        assert not PeriodicTask.objects.filter(name=f"getman:test_suite:{suite_id}").exists()

    def test_extraction_warnings_persisted_and_exposed_in_run_detail(self):
        req = ApiRequest.objects.create(
            collection=self.col,
            name="Missing Token Step",
            method=HttpMethod.GET,
            url="https://api.example.test/me",
        )
        VariableExtractor.objects.create(
            request=req,
            source=ExtractorSource.JSON_PATH,
            expression="$.missing.token",
            target_variable="auth_token",
            is_secret=True,
        )
        suite = TestSuite.objects.create(workspace=self.ws, name="Warn Suite")
        TestSuiteStep.objects.create(test_suite=suite, request=req, position=0)

        run = TestSuiteRunnerService.run_suite(
            suite,
            transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"ok": True})),
        )
        assert run.status == TestRunStatus.PASSED
        step_res = run.step_results.get()
        assert step_res.extracted_var_names == []
        assert len(step_res.extraction_warnings) == 1
        assert "auth_token" in step_res.extraction_warnings[0]

        detail_resp = self.client.get(f"/api/v1/testing/runs/{run.id}/")
        assert detail_resp.status_code == 200
        assert detail_resp.json()["step_results"][0]["extraction_warnings"] == (
            step_res.extraction_warnings
        )

    def test_zero_enabled_steps_rejected_on_manual_run_and_skipped_in_runner(self):
        req = ApiRequest.objects.create(
            collection=self.col,
            name="Disabled Step",
            method=HttpMethod.GET,
            url="https://api.example.test/health",
        )
        suite = TestSuite.objects.create(workspace=self.ws, name="All Disabled Suite")
        TestSuiteStep.objects.create(test_suite=suite, request=req, position=0, enabled=False)

        # Manual run via API must return 400 instead of creating a fake PASSED run
        resp = self.client.post(f"/api/v1/testing/suites/{suite.id}/run/", {}, format="json")
        assert resp.status_code == 400
        assert resp.json()["error"]["code"] == "no_enabled_steps"

        # Direct/scheduled runner execution marks 0-executed-step run as SKIPPED (never PASSED)
        run = TestSuiteRunnerService.run_suite(
            suite,
            transport=httpx.MockTransport(lambda r: httpx.Response(200)),
        )
        assert run.status == TestRunStatus.SKIPPED
        assert run.passed_steps == 0
        assert run.skipped_steps == 1

    def test_step_result_links_history_exposes_rules_and_duplicates_suite(self):
        req1 = ApiRequest.objects.create(
            collection=self.col,
            name="Login",
            method=HttpMethod.POST,
            url="https://api.example.test/login",
        )
        VariableExtractor.objects.create(
            request=req1,
            source=ExtractorSource.JSON_PATH,
            expression="$.id",
            target_variable="user_id",
        )
        req2 = ApiRequest.objects.create(
            collection=self.col,
            name="Get User",
            method=HttpMethod.GET,
            url="https://api.example.test/users/{{user_id}}",
        )
        Assertion.objects.create(
            request=req2,
            target=AssertionTarget.STATUS_CODE,
            operator=AssertionOperator.EQ,
            expected_value="200",
        )
        suite = TestSuite.objects.create(
            workspace=self.ws,
            name="User Flow",
            schedule_enabled=True,
            cron_expression="*/15 * * * *",
        )
        TestSuiteStep.objects.create(test_suite=suite, request=req1, position=0)
        TestSuiteStep.objects.create(test_suite=suite, request=req2, position=1)

        # Suite detail exposes rules and referenced_vars for chaining UI
        suite_resp = self.client.get(f"/api/v1/testing/suites/{suite.id}/")
        assert suite_resp.status_code == 200
        steps_data = suite_resp.json()["steps"]
        assert len(steps_data[0]["extractors"]) == 1
        assert steps_data[1]["referenced_vars"] == ["user_id"]
        assert len(steps_data[1]["assertions"]) == 1

        # Running suite links TestStepResult.history to RequestHistory
        run = TestSuiteRunnerService.run_suite(
            suite,
            transport=httpx.MockTransport(
                lambda r: httpx.Response(200, json={"id": 42})
                if r.url.path == "/login"
                else httpx.Response(200, json={"ok": True})
            ),
        )
        run_resp = self.client.get(f"/api/v1/testing/runs/{run.id}/")
        assert run_resp.status_code == 200
        step_results = run_resp.json()["step_results"]
        assert step_results[0]["history"] is not None
        assert RequestHistory.objects.filter(id=step_results[0]["history"]).exists()

        # Duplicate suite clones steps with scheduling disabled
        dup_resp = self.client.post(f"/api/v1/testing/suites/{suite.id}/duplicate/")
        assert dup_resp.status_code == 201
        dup = dup_resp.json()
        assert dup["name"] == "User Flow (Copy)"
        assert dup["schedule_enabled"] is False
        assert len(dup["steps"]) == 2

    def test_suite_stats_detects_flaky_steps_and_run_export_supports_junit_and_json(self):
        import xml.etree.ElementTree as ET

        req1 = ApiRequest.objects.create(
            collection=self.col,
            name="Health",
            method="GET",
            url="https://api.example.test/health",
        )
        req2 = ApiRequest.objects.create(
            collection=self.col,
            name="Checkout",
            method="POST",
            url="https://api.example.test/checkout",
        )
        Assertion.objects.create(
            request=req2,
            target=AssertionTarget.STATUS_CODE,
            operator=AssertionOperator.EQ,
            expected_value="200",
        )
        suite = TestSuite.objects.create(workspace=self.ws, name="E2E Checkout")
        TestSuiteStep.objects.create(test_suite=suite, request=req1, position=0)
        TestSuiteStep.objects.create(test_suite=suite, request=req2, position=1)

        # Run 1: both pass
        TestSuiteRunnerService.run_suite(
            suite,
            transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"ok": True})),
        )
        # Run 2: step 2 fails
        failed_run = TestSuiteRunnerService.run_suite(
            suite,
            transport=httpx.MockTransport(
                lambda r: httpx.Response(200, json={"ok": True})
                if r.url.path == "/health"
                else httpx.Response(500, json={"error": "upstream"})
            ),
        )

        stats_resp = self.client.get(f"/api/v1/testing/suites/{suite.id}/stats/")
        assert stats_resp.status_code == 200
        stats = stats_resp.json()
        assert stats["total_runs"] == 2
        assert stats["passed_runs"] == 1
        assert stats["failed_runs"] == 1
        assert stats["pass_rate_pct"] == 50.0
        assert len(stats["runs"]) == 2
        assert len(stats["flaky_steps"]) == 1
        assert stats["flaky_steps"][0]["request_name"] == "Checkout"
        assert stats["flaky_steps"][0]["passed_count"] == 1
        assert stats["flaky_steps"][0]["failed_count"] == 1

        # JUnit XML export
        junit_resp = self.client.get(
            f"/api/v1/testing/runs/{failed_run.id}/export/",
            {"export_format": "junit"},
        )
        assert junit_resp.status_code == 200
        assert "application/xml" in junit_resp["Content-Type"]
        root = ET.fromstring(junit_resp.content.decode("utf-8"))
        assert root.tag == "testsuite"
        assert root.attrib["tests"] == "2"
        assert root.attrib["failures"] == "1"
        testcases = root.findall("testcase")
        assert len(testcases) == 2
        assert testcases[1].find("failure") is not None

        # JSON export
        json_resp = self.client.get(
            f"/api/v1/testing/runs/{failed_run.id}/export/",
            {"export_format": "json"},
        )
        assert json_resp.status_code == 200
        assert "application/json" in json_resp["Content-Type"]
        exported = json_resp.json()
        assert exported["id"] == str(failed_run.id)
        assert len(exported["step_results"]) == 2

        # Unsupported export format returns 400
        bad_resp = self.client.get(
            f"/api/v1/testing/runs/{failed_run.id}/export/",
            {"export_format": "pdf"},
        )
        assert bad_resp.status_code == 400
