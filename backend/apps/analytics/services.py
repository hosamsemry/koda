"""Aggregated dashboard analytics with Redis caching."""

from __future__ import annotations

import logging
import uuid
from datetime import timedelta
from typing import Any

from django.core.cache import cache
from django.db.models import Avg, Count, Max, Q
from django.db.models.functions import Coalesce, TruncDay, TruncHour
from django.utils import timezone

from apps.core.exceptions import DomainError
from apps.execution.models import RequestHistory
from apps.monitoring.models import Monitor, MonitorAlert, MonitorCheck, MonitorStatus
from apps.testing.models import TestRun, TestRunStatus, TestSuite

logger = logging.getLogger(__name__)

RANGE_WINDOWS: dict[str, timedelta | None] = {
    "24h": timedelta(hours=24),
    "7d": timedelta(days=7),
    "30d": timedelta(days=30),
    "all": None,
}
ANALYTICS_CACHE_TTL_SECONDS = 30
TERMINAL_TEST_RUN_STATUSES = (
    TestRunStatus.PASSED,
    TestRunStatus.FAILED,
    TestRunStatus.ERROR,
)


def _canonical_workspace_id(workspace_id: str) -> str:
    try:
        return str(uuid.UUID(str(workspace_id)))
    except (ValueError, TypeError, AttributeError) as exc:
        raise DomainError("Invalid workspace ID.", code="invalid_workspace_id") from exc


class AnalyticsService:
    """Computes workspace request, testing, and monitoring analytics with Redis caching."""

    @staticmethod
    def invalidate_workspace_cache(workspace_id: str) -> None:
        try:
            canonical_id = _canonical_workspace_id(workspace_id)
        except DomainError:
            return
        keys = [f"getman:analytics:v1:{canonical_id}:{r}" for r in RANGE_WINDOWS]
        try:
            cache.delete_many(keys)
        except Exception:
            logger.warning("Analytics cache invalidation failed.", exc_info=True)

    @classmethod
    def get_dashboard(
        cls,
        workspace_id: str,
        *,
        range_key: str = "7d",
        bypass_cache: bool = False,
    ) -> dict[str, Any]:
        if range_key not in RANGE_WINDOWS:
            raise DomainError(
                f"Invalid range '{range_key}'. Use one of: 24h, 7d, 30d, all.",
                code="invalid_analytics_range",
            )

        workspace_id = _canonical_workspace_id(workspace_id)
        cache_key = f"getman:analytics:v1:{workspace_id}:{range_key}"
        if not bypass_cache:
            try:
                cached = cache.get(cache_key)
                if cached is not None:
                    return cached
            except Exception:
                logger.warning(
                    "Analytics cache read failed; falling back to database.",
                    exc_info=True,
                )

        now = timezone.now()
        delta = RANGE_WINDOWS[range_key]
        cutoff = now - delta if delta is not None else None

        hist_qs = RequestHistory.objects.filter(workspace_id=workspace_id)
        if cutoff is not None:
            hist_qs = hist_qs.filter(executed_at__gte=cutoff)

        success_filter = Q(is_error=False, status_code__gte=200, status_code__lt=400)

        req_agg = hist_qs.aggregate(
            total=Count("id"),
            success_count=Count("id", filter=success_filter),
            avg_ms=Avg("response_time_ms"),
            max_ms=Max("response_time_ms"),
        )
        total_reqs = req_agg["total"] or 0
        success_count = req_agg["success_count"] or 0
        failure_count = total_reqs - success_count
        success_rate_pct = round((success_count / total_reqs) * 100.0, 1) if total_reqs else 0.0

        by_method = list(
            hist_qs.values("method").annotate(count=Count("id")).order_by("-count", "method")
        )

        trunc_fn = TruncHour("executed_at") if range_key == "24h" else TruncDay("executed_at")
        raw_series = (
            hist_qs.annotate(bucket=trunc_fn)
            .values("bucket")
            .annotate(
                total=Count("id"),
                success=Count("id", filter=success_filter),
                avg_ms=Avg("response_time_ms"),
            )
            .order_by("bucket")
        )
        time_series = [
            {
                "bucket": row["bucket"].isoformat() if row["bucket"] else "",
                "total": row["total"],
                "success": row["success"],
                "failed": row["total"] - row["success"],
                "avg_ms": round(float(row["avg_ms"] or 0), 1),
            }
            for row in raw_series
        ]

        slowest_raw = (
            hist_qs.values("method", "url")
            .annotate(
                count=Count("id"),
                avg_ms=Avg("response_time_ms"),
                max_ms=Max("response_time_ms"),
            )
            .order_by("-avg_ms")[:8]
        )
        slowest_endpoints = [
            {
                "method": row["method"],
                "url": row["url"],
                "count": row["count"],
                "avg_ms": round(float(row["avg_ms"] or 0), 1),
                "max_ms": row["max_ms"] or 0,
            }
            for row in slowest_raw
        ]

        recent_activity = [
            {
                "id": str(h.id),
                "method": h.method,
                "url": h.url,
                "status_code": h.status_code,
                "response_time_ms": h.response_time_ms,
                "is_error": h.is_error,
                "executed_at": h.executed_at.isoformat(),
            }
            for h in RequestHistory.objects.filter(workspace_id=workspace_id).order_by(
                "-executed_at"
            )[:10]
        ]

        # Test suite analytics (only completed/terminal runs count toward pass rate & avg duration)
        runs_qs = TestRun.objects.filter(
            test_suite__workspace_id=workspace_id,
            status__in=TERMINAL_TEST_RUN_STATUSES,
        )
        if cutoff is not None:
            runs_qs = runs_qs.filter(created_at__gte=cutoff)

        test_agg = runs_qs.aggregate(
            total_runs=Count("id"),
            passed_runs=Count("id", filter=Q(status=TestRunStatus.PASSED)),
            failed_runs=Count(
                "id", filter=Q(status__in=[TestRunStatus.FAILED, TestRunStatus.ERROR])
            ),
            avg_duration_ms=Avg("total_duration_ms"),
        )
        total_runs = test_agg["total_runs"] or 0
        passed_runs = test_agg["passed_runs"] or 0
        pass_rate_pct = round((passed_runs / total_runs) * 100.0, 1) if total_runs else 0.0

        recent_runs = [
            {
                "id": str(r.id),
                "test_suite_id": str(r.test_suite_id),
                "test_suite_name": r.test_suite.name,
                "status": r.status,
                "passed_steps": r.passed_steps,
                "failed_steps": r.failed_steps,
                "skipped_steps": r.skipped_steps,
                "total_duration_ms": r.total_duration_ms,
                "started_at": (r.started_at or r.created_at).isoformat(),
            }
            for r in TestRun.objects.filter(test_suite__workspace_id=workspace_id)
            .select_related("test_suite")
            .order_by(Coalesce("started_at", "created_at").desc(), "-created_at")[:5]
        ]

        # Monitoring summary
        monitors_qs = Monitor.objects.filter(workspace_id=workspace_id)
        mon_agg = monitors_qs.aggregate(
            total=Count("id"),
            active=Count("id", filter=Q(is_active=True)),
            up=Count("id", filter=Q(current_status=MonitorStatus.UP)),
            degraded=Count("id", filter=Q(current_status=MonitorStatus.DEGRADED)),
            down=Count("id", filter=Q(current_status=MonitorStatus.DOWN)),
            unknown=Count("id", filter=Q(current_status=MonitorStatus.UNKNOWN)),
        )
        checks_24h = MonitorCheck.objects.filter(
            monitor__workspace_id=workspace_id,
            checked_at__gte=now - timedelta(hours=24),
        ).aggregate(
            total=Count("id"),
            up=Count("id", filter=Q(is_up=True)),
            avg_ms=Avg("response_time_ms"),
        )
        c_total = checks_24h["total"] or 0
        c_up = checks_24h["up"] or 0
        avg_uptime_24h = round((c_up / c_total) * 100.0, 2) if c_total > 0 else None
        unacked_alerts = MonitorAlert.objects.filter(
            monitor__workspace_id=workspace_id,
            is_acknowledged=False,
        ).count()

        payload: dict[str, Any] = {
            "range": range_key,
            "generated_at": now.isoformat(),
            "requests_summary": {
                "total": total_reqs,
                "success_count": success_count,
                "failure_count": failure_count,
                "success_rate_pct": success_rate_pct,
                "avg_response_time_ms": round(float(req_agg["avg_ms"] or 0), 1),
                "max_response_time_ms": req_agg["max_ms"] or 0,
            },
            "by_method": by_method,
            "time_series": time_series,
            "slowest_endpoints": slowest_endpoints,
            "recent_activity": recent_activity,
            "testing_summary": {
                "total_suites": TestSuite.objects.filter(workspace_id=workspace_id).count(),
                "total_runs": total_runs,
                "passed_runs": passed_runs,
                "failed_runs": test_agg["failed_runs"] or 0,
                "pass_rate_pct": pass_rate_pct,
                "avg_duration_ms": round(float(test_agg["avg_duration_ms"] or 0), 1),
                "recent_runs": recent_runs,
            },
            "monitoring_summary": {
                "total_monitors": mon_agg["total"] or 0,
                "active_monitors": mon_agg["active"] or 0,
                "up_count": mon_agg["up"] or 0,
                "degraded_count": mon_agg["degraded"] or 0,
                "down_count": mon_agg["down"] or 0,
                "unknown_count": mon_agg["unknown"] or 0,
                "avg_uptime_24h_pct": avg_uptime_24h,
                "avg_latency_24h_ms": (
                    round(float(checks_24h["avg_ms"]), 1)
                    if checks_24h["avg_ms"] is not None
                    else None
                ),
                "unacknowledged_alerts": unacked_alerts,
            },
        }

        try:
            cache.set(cache_key, payload, timeout=ANALYTICS_CACHE_TTL_SECONDS)
        except Exception:
            logger.warning("Analytics cache write failed.", exc_info=True)
        return payload
