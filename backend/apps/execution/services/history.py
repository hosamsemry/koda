"""Querying, clearing, and retention-pruning services for request execution history."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from django.db.models import QuerySet
from django.utils import timezone

from apps.execution.models import RequestHistory
from apps.workspaces.models import Workspace


class HistoryService:
    """Handles history filtering, workspace cleanup, and retention enforcement."""

    @staticmethod
    def filter_history(params: dict[str, Any]) -> QuerySet[RequestHistory]:
        qs = RequestHistory.objects.select_related("workspace").all()

        workspace_id = params.get("workspace")
        if workspace_id:
            qs = qs.filter(workspace_id=workspace_id)

        method = params.get("method")
        if method:
            qs = qs.filter(method=str(method).upper())

        status_code = params.get("status_code")
        if status_code not in (None, ""):
            try:
                qs = qs.filter(status_code=int(status_code))
            except (TypeError, ValueError):
                qs = qs.none()

        status_class = params.get("status_class")
        if status_class:
            sc = str(status_class).lower()
            if sc == "2xx":
                qs = qs.filter(status_code__gte=200, status_code__lt=300)
            elif sc == "3xx":
                qs = qs.filter(status_code__gte=300, status_code__lt=400)
            elif sc == "4xx":
                qs = qs.filter(status_code__gte=400, status_code__lt=500)
            elif sc == "5xx":
                qs = qs.filter(status_code__gte=500, status_code__lt=600)
            elif sc == "error":
                qs = qs.filter(is_error=True)

        is_error = params.get("is_error")
        if is_error is not None and str(is_error).lower() in {"true", "false"}:
            qs = qs.filter(is_error=(str(is_error).lower() == "true"))

        search = params.get("search")
        if search:
            qs = qs.filter(url__icontains=str(search).strip())

        date_from = params.get("date_from")
        if date_from:
            qs = qs.filter(executed_at__gte=date_from)

        date_to = params.get("date_to")
        if date_to:
            qs = qs.filter(executed_at__lte=date_to)

        return qs

    @staticmethod
    def clear_workspace_history(workspace_id: str) -> int:
        deleted_count, _ = RequestHistory.objects.filter(workspace_id=workspace_id).delete()
        from apps.analytics.services import AnalyticsService

        AnalyticsService.invalidate_workspace_cache(workspace_id)
        return deleted_count

    @staticmethod
    def prune_expired_history() -> dict[str, int]:
        """Remove history entries older than each workspace's history_retention_days."""
        from apps.analytics.services import AnalyticsService

        now = timezone.now()
        total_deleted = 0
        workspaces_checked = 0

        for ws in Workspace.objects.only("id", "history_retention_days").iterator():
            workspaces_checked += 1
            cutoff = now - timedelta(days=ws.history_retention_days)
            deleted, _ = RequestHistory.objects.filter(
                workspace_id=ws.id,
                executed_at__lt=cutoff,
            ).delete()
            if deleted > 0:
                AnalyticsService.invalidate_workspace_cache(str(ws.id))
            total_deleted += deleted

        return {
            "workspaces_checked": workspaces_checked,
            "deleted_records": total_deleted,
        }
