from rest_framework import serializers

from apps.execution.services.url_guard import UrlSafetyError, UrlSafetyService
from apps.monitoring.models import Monitor, MonitorAlert, MonitorCheck
from apps.monitoring.services.monitoring import MonitorService
from apps.workspaces.models import Workspace


class MonitorCheckSerializer(serializers.ModelSerializer):
    class Meta:
        model = MonitorCheck
        fields = [
            "id",
            "monitor",
            "status_code",
            "response_time_ms",
            "is_up",
            "is_degraded",
            "assertions_passed",
            "assertion_results",
            "error_message",
            "checked_at",
        ]


class MonitorAlertSerializer(serializers.ModelSerializer):
    monitor_name = serializers.CharField(source="monitor.name", read_only=True)

    class Meta:
        model = MonitorAlert
        fields = [
            "id",
            "monitor",
            "monitor_name",
            "alert_type",
            "message",
            "is_acknowledged",
            "triggered_at",
            "resolved_at",
        ]


class MonitorSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=160, trim_whitespace=True)
    webhook_url = serializers.CharField(
        max_length=1000,
        required=False,
        allow_blank=True,
        default="",
        trim_whitespace=True,
    )
    request_name = serializers.CharField(source="request.name", read_only=True)
    request_method = serializers.CharField(source="request.method", read_only=True)
    request_url = serializers.CharField(source="request.url", read_only=True)
    environment_name = serializers.CharField(
        source="environment.name", read_only=True, default=None
    )
    assertion_count = serializers.SerializerMethodField()
    stats = serializers.SerializerMethodField()
    recent_checks = serializers.SerializerMethodField()

    class Meta:
        model = Monitor
        fields = [
            "id",
            "workspace",
            "request",
            "request_name",
            "request_method",
            "request_url",
            "environment",
            "environment_name",
            "name",
            "interval_seconds",
            "is_active",
            "failure_threshold",
            "latency_threshold_ms",
            "webhook_url",
            "consecutive_failures",
            "current_status",
            "last_checked_at",
            "last_response_time_ms",
            "last_status_code",
            "assertion_count",
            "stats",
            "recent_checks",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "consecutive_failures",
            "current_status",
            "last_checked_at",
            "last_response_time_ms",
            "last_status_code",
            "created_at",
            "updated_at",
        ]

    def validate_name(self, value: str) -> str:
        if not value.strip():
            raise serializers.ValidationError("Monitor name cannot be blank.")
        return value.strip()

    def validate_webhook_url(self, value: str) -> str:
        cleaned = (value or "").strip()
        if not cleaned:
            return ""
        try:
            UrlSafetyService.validate_and_prepare(cleaned)
        except UrlSafetyError as exc:
            raise serializers.ValidationError(exc.message) from exc
        return cleaned

    def get_assertion_count(self, obj: Monitor) -> int:
        return sum(1 for a in obj.request.assertions.all() if a.enabled)

    def get_stats(self, obj: Monitor) -> dict:
        stats_map = self.context.get("stats_map")
        if isinstance(stats_map, dict) and str(obj.id) in stats_map:
            return stats_map[str(obj.id)]
        return MonitorService.get_monitor_stats(obj, hours=24)

    def get_recent_checks(self, obj: Monitor) -> list[dict]:
        recent_map = self.context.get("recent_checks_map")
        if isinstance(recent_map, dict) and str(obj.id) in recent_map:
            return recent_map[str(obj.id)]
        return MonitorService.get_recent_checks_map([obj.id], limit_per_monitor=30).get(
            str(obj.id), []
        )


class AcknowledgeAllAlertsSerializer(serializers.Serializer):
    workspace_id = serializers.PrimaryKeyRelatedField(
        queryset=Workspace.objects.all(),
        source="workspace",
    )
    monitor_id = serializers.PrimaryKeyRelatedField(
        queryset=Monitor.objects.all(),
        required=False,
        allow_null=True,
        source="monitor",
    )
