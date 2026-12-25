import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from apps.collections.models import ApiRequest, Collection
from apps.execution.models import HttpMethod, RequestHistory
from apps.monitoring.models import Monitor, MonitorCheck, MonitorStatus
from apps.testing.models import TestRun, TestRunStatus, TestSuite
from apps.workspaces.models import Workspace


@pytest.mark.django_db
class TestAnalyticsDashboardAPI:
    def setup_method(self):
        cache.clear()
        self.client = APIClient()
        self.ws = Workspace.objects.create(name="Analytics WS")
        self.col = Collection.objects.create(workspace=self.ws, name="Core")
        self.req = ApiRequest.objects.create(
            collection=self.col, name="Health", method="GET", url="https://api.test/health"
        )

    def test_dashboard_aggregates_requests_tests_monitors_and_caches(self):
        RequestHistory.objects.create(
            workspace=self.ws,
            method=HttpMethod.GET,
            url="https://api.test/fast",
            status_code=200,
            response_time_ms=40,
        )
        RequestHistory.objects.create(
            workspace=self.ws,
            method=HttpMethod.POST,
            url="https://api.test/slow",
            status_code=500,
            response_time_ms=420,
        )

        suite = TestSuite.objects.create(workspace=self.ws, name="Smoke")
        TestRun.objects.create(
            test_suite=suite,
            status=TestRunStatus.PASSED,
            total_steps=2,
            passed_steps=2,
            total_duration_ms=150,
        )
        TestRun.objects.create(
            test_suite=suite,
            status=TestRunStatus.FAILED,
            total_steps=2,
            passed_steps=1,
            failed_steps=1,
            total_duration_ms=250,
        )

        mon = Monitor.objects.create(
            workspace=self.ws,
            request=self.req,
            name="Main API",
            current_status=MonitorStatus.UP,
            is_active=True,
        )
        MonitorCheck.objects.create(monitor=mon, status_code=200, response_time_ms=80, is_up=True)
        MonitorCheck.objects.create(monitor=mon, status_code=500, response_time_ms=120, is_up=False)

        resp = self.client.get(f"/api/v1/analytics/dashboard/?workspace={self.ws.id}&range=7d")
        assert resp.status_code == 200
        data = resp.json()

        assert data["requests_summary"]["total"] == 2
        assert data["requests_summary"]["success_count"] == 1
        assert data["requests_summary"]["failure_count"] == 1
        assert data["requests_summary"]["success_rate_pct"] == 50.0
        assert data["requests_summary"]["avg_response_time_ms"] == 230.0
        assert data["slowest_endpoints"][0]["url"] == "https://api.test/slow"
        assert len(data["by_method"]) == 2
        assert data["testing_summary"]["total_runs"] == 2
        assert data["testing_summary"]["pass_rate_pct"] == 50.0
        assert data["monitoring_summary"]["total_monitors"] == 1
        assert data["monitoring_summary"]["avg_uptime_24h_pct"] == 50.0

        # Adding another history item returns cached value until refresh=true
        RequestHistory.objects.create(
            workspace=self.ws,
            method=HttpMethod.GET,
            url="https://api.test/new",
            status_code=200,
            response_time_ms=10,
        )
        cached_resp = self.client.get(
            f"/api/v1/analytics/dashboard/?workspace={self.ws.id}&range=7d"
        )
        assert cached_resp.json()["requests_summary"]["total"] == 2

        fresh_resp = self.client.get(
            f"/api/v1/analytics/dashboard/?workspace={self.ws.id}&range=7d&refresh=true"
        )
        assert fresh_resp.json()["requests_summary"]["total"] == 3
