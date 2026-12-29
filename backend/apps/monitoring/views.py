import json
from datetime import timedelta
from typing import Any

from django.http import HttpResponse
from django.utils import timezone
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response

from apps.core.exceptions import DomainError
from apps.monitoring.models import Monitor, MonitorAlert, MonitorCheck
from apps.monitoring.serializers import (
    AcknowledgeAllAlertsSerializer,
    MonitorAlertSerializer,
    MonitorCheckSerializer,
    MonitorSerializer,
)
from apps.monitoring.services.monitoring import MonitorRunnerService, MonitorService


class MonitorViewSet(viewsets.ModelViewSet):
    """REST endpoints for configuring API monitors, running checks, and viewing check history."""

    serializer_class = MonitorSerializer
    pagination_class = None

    def get_queryset(self):
        qs = (
            Monitor.objects.select_related("workspace", "request", "environment")
            .prefetch_related("request__assertions")
            .all()
        )
        workspace_id = self.request.query_params.get("workspace")
        if workspace_id:
            qs = qs.filter(workspace_id=workspace_id)
        return qs

    def list(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        monitors = list(self.get_queryset())
        monitor_ids = [m.id for m in monitors]
        stats_map = MonitorService.get_monitors_stats_map(monitor_ids, hours=24)
        recent_checks_map = MonitorService.get_recent_checks_map(
            monitor_ids, limit_per_monitor=30
        )
        serializer = self.get_serializer(
            monitors,
            many=True,
            context={
                **self.get_serializer_context(),
                "stats_map": stats_map,
                "recent_checks_map": recent_checks_map,
            },
        )
        return Response(serializer.data)

    def create(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        workspace = serializer.validated_data.pop("workspace")
        monitor = MonitorService.create_monitor(workspace, serializer.validated_data)
        return Response(self.get_serializer(monitor).data, status=status.HTTP_201_CREATED)

    def update(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        partial = kwargs.pop("partial", False)
        instance: Monitor = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        monitor = MonitorService.update_monitor(instance, serializer.validated_data)
        return Response(self.get_serializer(monitor).data)

    def destroy(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        instance: Monitor = self.get_object()
        MonitorService.delete_monitor(instance)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"], url_path="check")
    def check_now(self, request: Request, pk: str | None = None) -> Response:
        monitor: Monitor = self.get_object()
        check = MonitorRunnerService.execute_check(monitor)
        try:
            monitor.refresh_from_db()
        except Monitor.DoesNotExist as exc:
            raise DomainError(
                "Monitor was deleted during check.",
                code="not_found",
                status_code=status.HTTP_404_NOT_FOUND,
            ) from exc
        return Response(
            {
                "monitor": self.get_serializer(monitor).data,
                "check": MonitorCheckSerializer(check).data,
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["get"], url_path="checks")
    def checks(self, request: Request, pk: str | None = None) -> Response:
        monitor: Monitor = self.get_object()
        try:
            hours = max(1, min(720, int(request.query_params.get("hours", "24"))))
        except ValueError:
            hours = 24
        try:
            limit = max(1, min(500, int(request.query_params.get("limit", "100"))))
        except ValueError:
            limit = 100
        try:
            offset = max(0, int(request.query_params.get("offset", "0")))
        except ValueError:
            offset = 0

        cutoff = timezone.now() - timedelta(hours=hours)
        qs = MonitorCheck.objects.filter(monitor=monitor, checked_at__gte=cutoff).order_by(
            "-checked_at"
        )
        status_filter = (request.query_params.get("status") or "").strip().lower()
        if status_filter == "failed":
            qs = qs.filter(is_up=False)
        elif status_filter == "degraded":
            qs = qs.filter(is_up=True, is_degraded=True)
        elif status_filter == "up":
            qs = qs.filter(is_up=True, is_degraded=False)

        total = qs.count()
        page_rows = list(qs[offset : offset + limit])
        return Response(
            MonitorCheckSerializer(page_rows, many=True).data,
            headers={"X-Total-Count": str(total)},
        )

    @action(detail=True, methods=["get"], url_path="metrics")
    def metrics(self, request: Request, pk: str | None = None) -> Response:
        monitor: Monitor = self.get_object()
        try:
            hours = max(1, min(720, int(request.query_params.get("hours", "24"))))
        except ValueError:
            hours = 24
        try:
            max_points = max(10, min(300, int(request.query_params.get("max_points", "120"))))
        except ValueError:
            max_points = 120

        payload = MonitorService.get_monitor_metrics(
            monitor,
            hours=hours,
            max_points=max_points,
        )
        return Response(payload)

    @action(detail=True, methods=["post"], url_path="duplicate")
    def duplicate(self, request: Request, pk: str | None = None) -> Response:
        monitor: Monitor = self.get_object()
        cloned = MonitorService.duplicate_monitor(monitor)
        return Response(self.get_serializer(cloned).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="test-webhook")
    def test_webhook(self, request: Request, pk: str | None = None) -> Response:
        monitor: Monitor = self.get_object()
        result = MonitorService.send_webhook_notification(
            monitor,
            alert_type="test",
            message=f"Test webhook notification from Koda monitor '{monitor.name}'.",
            status_code=monitor.last_status_code,
            response_time_ms=monitor.last_response_time_ms,
        )
        return Response(result, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="export")
    def export_checks(self, request: Request, pk: str | None = None) -> HttpResponse:
        monitor: Monitor = self.get_object()
        try:
            hours = max(1, min(720, int(request.query_params.get("hours", "24"))))
        except ValueError:
            hours = 24
        export_format = (request.query_params.get("export_format") or "csv").strip().lower()
        short_id = str(monitor.id)[:8]

        if export_format == "csv":
            csv_payload = MonitorService.export_checks_csv(monitor, hours=hours)
            resp = HttpResponse(csv_payload, content_type="text/csv; charset=utf-8")
            resp["Content-Disposition"] = (
                f'attachment; filename="monitor-{short_id}-checks-{hours}h.csv"'
            )
            return resp

        if export_format == "json":
            cutoff = timezone.now() - timedelta(hours=hours)
            rows = list(
                MonitorCheck.objects.filter(monitor=monitor, checked_at__gte=cutoff).order_by(
                    "-checked_at"
                )[:5000]
            )
            payload = {
                "monitor": {
                    "id": str(monitor.id),
                    "name": monitor.name,
                    "request_method": monitor.request.method,
                    "request_url": monitor.request.url,
                    "current_status": monitor.current_status,
                },
                "hours": hours,
                "checks": MonitorCheckSerializer(rows, many=True).data,
            }
            resp = HttpResponse(
                json.dumps(payload, indent=2, default=str),
                content_type="application/json; charset=utf-8",
            )
            resp["Content-Disposition"] = (
                f'attachment; filename="monitor-{short_id}-checks-{hours}h.json"'
            )
            return resp

        raise DomainError(
            f"Unsupported export_format '{export_format}'. Use 'csv' or 'json'.",
            code="invalid_export_format",
            status_code=status.HTTP_400_BAD_REQUEST,
        )


class MonitorAlertViewSet(
    mixins.ListModelMixin,
    viewsets.GenericViewSet,
):
    """Read and acknowledge in-app monitoring alerts."""

    serializer_class = MonitorAlertSerializer
    pagination_class = None

    def get_queryset(self):
        qs = MonitorAlert.objects.select_related("monitor").all()
        workspace_id = self.request.query_params.get("workspace")
        if workspace_id:
            qs = qs.filter(monitor__workspace_id=workspace_id)
        monitor_id = self.request.query_params.get("monitor")
        if monitor_id:
            qs = qs.filter(monitor_id=monitor_id)
        unacked = self.request.query_params.get("unacknowledged")
        if unacked is not None and unacked.lower() == "true":
            qs = qs.filter(is_acknowledged=False)
        return qs

    def list(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        try:
            limit = max(1, min(500, int(request.query_params.get("limit", "100"))))
        except ValueError:
            limit = 100
        try:
            offset = max(0, int(request.query_params.get("offset", "0")))
        except ValueError:
            offset = 0

        qs = self.get_queryset()
        total = qs.count()
        alerts = list(qs[offset : offset + limit])
        return Response(
            self.get_serializer(alerts, many=True).data,
            headers={"X-Total-Count": str(total)},
        )

    @action(detail=True, methods=["post"], url_path="acknowledge")
    def acknowledge(self, request: Request, pk: str | None = None) -> Response:
        alert: MonitorAlert = self.get_object()
        MonitorService.acknowledge_alert(alert)
        return Response(self.get_serializer(alert).data)

    @action(detail=False, methods=["post"], url_path="acknowledge-all")
    def acknowledge_all(self, request: Request) -> Response:
        serializer = AcknowledgeAllAlertsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        workspace = serializer.validated_data["workspace"]
        monitor = serializer.validated_data.get("monitor")
        updated = MonitorService.acknowledge_all_workspace_alerts(
            str(workspace.id),
            monitor_id=str(monitor.id) if monitor else None,
        )
        return Response({"acknowledged_count": updated})
