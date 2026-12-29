from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django_celery_beat.models import PeriodicTask

from apps.collections.models import ApiRequest
from apps.core.models import TimeStampedModel
from apps.environments.models import Environment
from apps.workspaces.models import Workspace


class MonitorStatus(models.TextChoices):
    UNKNOWN = "unknown", "Unknown"
    UP = "up", "Up"
    DEGRADED = "degraded", "Degraded"
    DOWN = "down", "Down"


class AlertType(models.TextChoices):
    DOWN = "down", "Down"
    HIGH_LATENCY = "high_latency", "High Latency"
    RECOVERED = "recovered", "Recovered"


class Monitor(TimeStampedModel):
    """Scheduled health check monitor for a saved API request."""

    workspace = models.ForeignKey(
        Workspace,
        on_delete=models.CASCADE,
        related_name="monitors",
    )
    request = models.ForeignKey(
        ApiRequest,
        on_delete=models.CASCADE,
        related_name="monitors",
    )
    environment = models.ForeignKey(
        Environment,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="monitors",
    )
    name = models.CharField(max_length=160)
    interval_seconds = models.PositiveIntegerField(
        default=60,
        validators=[MinValueValidator(30), MaxValueValidator(86_400)],
    )
    is_active = models.BooleanField(default=True, db_index=True)
    failure_threshold = models.PositiveSmallIntegerField(
        default=2,
        validators=[MinValueValidator(1), MaxValueValidator(20)],
    )
    latency_threshold_ms = models.PositiveIntegerField(
        null=True,
        blank=True,
        validators=[MinValueValidator(50), MaxValueValidator(120_000)],
    )
    webhook_url = models.URLField(max_length=1000, blank=True, default="")
    consecutive_failures = models.PositiveIntegerField(default=0)
    current_status = models.CharField(
        max_length=20,
        choices=MonitorStatus.choices,
        default=MonitorStatus.UNKNOWN,
        db_index=True,
    )
    periodic_task = models.OneToOneField(
        PeriodicTask,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="getman_monitor",
    )
    last_checked_at = models.DateTimeField(null=True, blank=True)
    last_response_time_ms = models.PositiveIntegerField(null=True, blank=True)
    last_status_code = models.PositiveSmallIntegerField(null=True, blank=True)

    class Meta:
        ordering = ["name", "created_at"]
        indexes = [
            models.Index(fields=["workspace", "is_active"], name="mon_ws_active_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.name} ({self.current_status})"


class MonitorCheck(TimeStampedModel):
    """Historical result of a single health check execution."""

    monitor = models.ForeignKey(
        Monitor,
        on_delete=models.CASCADE,
        related_name="checks",
    )
    status_code = models.PositiveSmallIntegerField(null=True, blank=True)
    response_time_ms = models.PositiveIntegerField(default=0)
    is_up = models.BooleanField(default=False, db_index=True)
    is_degraded = models.BooleanField(default=False)
    assertions_passed = models.BooleanField(default=True)
    assertion_results = models.JSONField(default=list, blank=True)
    error_message = models.TextField(blank=True, default="")
    checked_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-checked_at"]
        indexes = [
            models.Index(fields=["monitor", "-checked_at"], name="mchk_mon_time_idx"),
            models.Index(fields=["monitor", "is_up", "-checked_at"], name="mchk_mon_up_time_idx"),
        ]


class MonitorAlert(TimeStampedModel):
    """In-app alert triggered on downtime, high latency, or recovery."""

    monitor = models.ForeignKey(
        Monitor,
        on_delete=models.CASCADE,
        related_name="alerts",
    )
    alert_type = models.CharField(max_length=20, choices=AlertType.choices, db_index=True)
    message = models.TextField()
    is_acknowledged = models.BooleanField(default=False, db_index=True)
    triggered_at = models.DateTimeField(auto_now_add=True, db_index=True)
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-triggered_at"]
        indexes = [
            models.Index(
                fields=["monitor", "is_acknowledged", "-triggered_at"],
                name="malrt_mon_ack_time_idx",
            ),
        ]
