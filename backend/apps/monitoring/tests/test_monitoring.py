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
