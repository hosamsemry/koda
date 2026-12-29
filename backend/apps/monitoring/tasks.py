import logging

from celery import shared_task

from apps.monitoring.models import Monitor
from apps.monitoring.services.monitoring import MonitorRunnerService, MonitorService

logger = logging.getLogger(__name__)


@shared_task(name="apps.monitoring.tasks.run_monitor_check")
def run_monitor_check(monitor_id: str) -> dict[str, object]:
    """Celery Beat task executing a scheduled API health check."""
    try:
        monitor = Monitor.objects.select_related(
            "workspace", "request", "request__collection", "environment"
        ).get(id=monitor_id)
    except Monitor.DoesNotExist:
        logger.warning("Scheduled monitor %s no longer exists.", monitor_id)
        return {"status": "missing", "monitor_id": monitor_id}

    if not monitor.is_active:
        return {"status": "paused", "monitor_id": monitor_id}

    check = MonitorRunnerService.execute_check(monitor)
    return {
        "status": monitor.current_status,
        "check_id": str(check.id),
        "is_up": check.is_up,
        "response_time_ms": check.response_time_ms,
    }


@shared_task(name="apps.monitoring.tasks.prune_expired_monitor_checks")
def prune_expired_monitor_checks_task() -> dict[str, int]:
    """Periodic Celery task enforcing workspace retention for MonitorCheck records."""
    return MonitorService.prune_expired_checks()
