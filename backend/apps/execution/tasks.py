from celery import shared_task

from apps.execution.services.history import HistoryService


@shared_task(name="apps.execution.tasks.prune_expired_history")
def prune_expired_history_task() -> dict[str, int]:
    """Periodic Celery task enforcing workspace history_retention_days."""
    return HistoryService.prune_expired_history()
