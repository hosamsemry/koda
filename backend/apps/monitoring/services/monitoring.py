"""API Monitoring lifecycle, Celery Beat interval sync, health checks, and alert state machine."""

from __future__ import annotations

import csv
import io
import json
import logging
from datetime import timedelta
from typing import Any

import httpx
from django.db import transaction
from django.db.models import Avg, Count, Q
from django.utils import timezone
from django_celery_beat.models import IntervalSchedule, PeriodicTask
from rest_framework import status

from apps.collections.models import ApiRequest
from apps.collections.services.auth_crypto import decrypt_auth_config
from apps.core.exceptions import DomainError
from apps.environments.models import Environment
from apps.environments.services.resolver import VariableResolverService
from apps.execution.services.executor import (
    ExecutionRequest,
    KeyValueItem,
    RequestExecutionService,
)
from apps.monitoring.models import (
    AlertType,
    Monitor,
    MonitorAlert,
    MonitorCheck,
    MonitorStatus,
)
from apps.testing.services.assertions import AssertionEvaluatorService
from apps.workspaces.models import Workspace

logger = logging.getLogger(__name__)


def _sanitize_csv_cell(value: Any) -> str:
    """Neutralize spreadsheet formula injection on exported CSV text cells."""
    text = "" if value is None else str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + text
    return text


class MonitorService:
    """CRUD, Celery Beat IntervalSchedule sync, uptime stats, exports, and webhook alerts."""

    @classmethod
    @transaction.atomic
    def create_monitor(cls, workspace: Workspace, validated_data: dict[str, Any]) -> Monitor:
        req_obj: ApiRequest = validated_data["request"]
        if req_obj.collection.workspace_id != workspace.id:
            raise DomainError(
                "Target request does not belong to this workspace.",
                code="cross_workspace_access",
            )

        environment: Environment | None = validated_data.get("environment")
        if environment is not None and environment.workspace_id != workspace.id:
            raise DomainError(
                "Environment does not belong to this workspace.",
                code="cross_workspace_access",
            )

        monitor = Monitor.objects.create(
            workspace=workspace,
            request=req_obj,
            environment=environment,
            name=validated_data["name"].strip(),
            interval_seconds=validated_data.get("interval_seconds", 60),
            is_active=bool(validated_data.get("is_active", True)),
            failure_threshold=validated_data.get("failure_threshold", 2),
            latency_threshold_ms=validated_data.get("latency_threshold_ms"),
            webhook_url=str(validated_data.get("webhook_url") or "").strip(),
        )
        cls._sync_periodic_task(monitor)
        return monitor

    @classmethod
    @transaction.atomic
    def update_monitor(cls, monitor: Monitor, validated_data: dict[str, Any]) -> Monitor:
        locked = Monitor.objects.select_for_update().filter(pk=monitor.pk).first()
        if locked is None:
            raise DomainError(
                "Monitor not found.",
                code="not_found",
                status_code=status.HTTP_404_NOT_FOUND,
            )
        monitor.refresh_from_db()

        update_fields: list[str] = []
        if "request" in validated_data:
            req_obj: ApiRequest = validated_data["request"]
            if req_obj.collection.workspace_id != monitor.workspace_id:
                raise DomainError(
                    "Target request does not belong to this workspace.",
                    code="cross_workspace_access",
                )
            monitor.request = req_obj
            update_fields.append("request")

        if "environment" in validated_data:
            env: Environment | None = validated_data["environment"]
            if env is not None and env.workspace_id != monitor.workspace_id:
                raise DomainError(
                    "Environment does not belong to this workspace.",
                    code="cross_workspace_access",
                )
            monitor.environment = env
            update_fields.append("environment")

        if "name" in validated_data:
            monitor.name = validated_data["name"].strip()
            update_fields.append("name")
        if "interval_seconds" in validated_data:
            monitor.interval_seconds = validated_data["interval_seconds"]
            update_fields.append("interval_seconds")
        if "is_active" in validated_data:
            monitor.is_active = bool(validated_data["is_active"])
            update_fields.append("is_active")
        if "failure_threshold" in validated_data:
            monitor.failure_threshold = validated_data["failure_threshold"]
            update_fields.append("failure_threshold")
        if "latency_threshold_ms" in validated_data:
            monitor.latency_threshold_ms = validated_data["latency_threshold_ms"]
            update_fields.append("latency_threshold_ms")
        if "webhook_url" in validated_data:
            monitor.webhook_url = str(validated_data["webhook_url"] or "").strip()
            update_fields.append("webhook_url")

        if update_fields:
            update_fields.append("updated_at")
            monitor.save(update_fields=update_fields)
        cls._sync_periodic_task(monitor)
        return monitor

    @classmethod
    @transaction.atomic
    def duplicate_monitor(cls, monitor: Monitor) -> Monitor:
        """Clone a monitor configuration in paused state so copies don't immediately poll."""
        base_name = f"{monitor.name} (Copy)"
        if len(base_name) > 160:
            base_name = f"{monitor.name[:153]} (Copy)"
        return Monitor.objects.create(
            workspace=monitor.workspace,
            request=monitor.request,
            environment=monitor.environment,
            name=base_name,
            interval_seconds=monitor.interval_seconds,
            is_active=False,
            failure_threshold=monitor.failure_threshold,
            latency_threshold_ms=monitor.latency_threshold_ms,
            webhook_url=monitor.webhook_url,
            current_status=MonitorStatus.UNKNOWN,
            consecutive_failures=0,
        )

    @staticmethod
    def export_checks_csv(monitor: Monitor, *, hours: int = 24, max_rows: int = 5000) -> str:
        """Export time-windowed MonitorCheck history as RFC 4180 CSV."""
        cutoff = timezone.now() - timedelta(hours=hours)
        rows = (
            MonitorCheck.objects.filter(monitor=monitor, checked_at__gte=cutoff)
            .order_by("-checked_at")[:max_rows]
        )
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(
            [
                "checked_at",
                "status_code",
                "response_time_ms",
                "is_up",
                "is_degraded",
                "assertions_passed",
                "error_message",
            ]
        )
        for chk in rows:
            writer.writerow(
                [
                    chk.checked_at.isoformat(),
                    "" if chk.status_code is None else chk.status_code,
                    chk.response_time_ms,
                    chk.is_up,
                    chk.is_degraded,
                    chk.assertions_passed,
                    _sanitize_csv_cell(chk.error_message),
                ]
            )
        return buf.getvalue()

    @staticmethod
    def send_webhook_notification(
        monitor: Monitor,
        *,
        alert_type: str,
        message: str,
        status_code: int | None = None,
        response_time_ms: int | None = None,
        transport: httpx.BaseTransport | None = None,
    ) -> dict[str, Any]:
        """Deliver an SSRF-guarded JSON webhook payload for a monitor alert or test ping."""
        url = (monitor.webhook_url or "").strip()
        if not url:
            raise DomainError(
                "Monitor has no webhook URL configured.",
                code="missing_webhook_url",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        payload = {
            "event": "monitor.alert" if alert_type != "test" else "monitor.webhook_test",
            "alert_type": alert_type,
            "monitor_id": str(monitor.id),
            "monitor_name": monitor.name,
            "current_status": monitor.current_status,
            "status_code": status_code,
            "response_time_ms": response_time_ms,
            "message": message,
            "text": f"[Koda Monitor · {alert_type.upper()}] {message}",
            "timestamp": timezone.now().isoformat(),
        }

        exec_req = ExecutionRequest(
            workspace=monitor.workspace,
            method="POST",
            url=url,
            headers=[KeyValueItem(key="Content-Type", value="application/json")],
            body_type="json",
            body_raw=json.dumps(payload),
            timeout_ms=5000,
            follow_redirects=False,
            verify_ssl=True,
            save_history=False,
        )
        resp = RequestExecutionService.execute(exec_req, transport=transport)
        delivered = (
            not resp.is_error
            and resp.status_code is not None
            and 200 <= resp.status_code < 300
        )
        return {
            "delivered": delivered,
            "status_code": resp.status_code,
            "response_time_ms": resp.response_time_ms,
            "error_message": resp.error_message,
        }

    @staticmethod
    @transaction.atomic
    def delete_monitor(monitor: Monitor) -> None:
        periodic_id = monitor.periodic_task_id
        monitor.delete()
        if periodic_id is not None:
            PeriodicTask.objects.filter(pk=periodic_id).delete()

    @staticmethod
    def _sync_periodic_task(monitor: Monitor) -> None:
        task_name = f"getman:monitor:{monitor.id}"
        if not monitor.is_active:
            if monitor.periodic_task is not None:
                periodic = monitor.periodic_task
                monitor.periodic_task = None
                monitor.save(update_fields=["periodic_task", "updated_at"])
                periodic.delete()
            return

        interval = (
            IntervalSchedule.objects.filter(
                every=monitor.interval_seconds,
                period=IntervalSchedule.SECONDS,
            ).first()
            or IntervalSchedule.objects.create(
                every=monitor.interval_seconds,
                period=IntervalSchedule.SECONDS,
            )
        )

        if monitor.periodic_task is not None:
            periodic = monitor.periodic_task
            periodic.interval = interval
            periodic.enabled = True
            periodic.kwargs = json.dumps({"monitor_id": str(monitor.id)})
            periodic.save()
        else:
            periodic, _ = PeriodicTask.objects.update_or_create(
                name=task_name,
                defaults={
                    "task": "apps.monitoring.tasks.run_monitor_check",
                    "interval": interval,
                    "enabled": True,
                    "kwargs": json.dumps({"monitor_id": str(monitor.id)}),
                },
            )
            monitor.periodic_task = periodic
            monitor.save(update_fields=["periodic_task", "updated_at"])

    @staticmethod
    def get_monitors_stats_map(monitor_ids: list, *, hours: int = 24) -> dict[str, dict[str, Any]]:
        """Batch-compute 24h uptime, avg latency, and unread alerts in 2 SQL queries (zero N+1)."""
        if not monitor_ids:
            return {}
        cutoff = timezone.now() - timedelta(hours=hours)
        check_rows = (
            MonitorCheck.objects.filter(monitor_id__in=monitor_ids, checked_at__gte=cutoff)
            .values("monitor_id")
            .annotate(
                total=Count("id"),
                up=Count("id", filter=Q(is_up=True)),
                avg_ms=Avg("response_time_ms"),
            )
        )
        checks_by_id = {str(r["monitor_id"]): r for r in check_rows}

        alert_rows = (
            MonitorAlert.objects.filter(monitor_id__in=monitor_ids, is_acknowledged=False)
            .values("monitor_id")
            .annotate(cnt=Count("id"))
        )
        alerts_by_id = {str(r["monitor_id"]): r["cnt"] for r in alert_rows}

        result: dict[str, dict[str, Any]] = {}
        for mid in monitor_ids:
            key = str(mid)
            row = checks_by_id.get(key)
            total = row["total"] if row else 0
            up = row["up"] if row else 0
            avg_ms = round(float(row["avg_ms"]), 1) if (row and row["avg_ms"] is not None) else None
            result[key] = {
                "checks_24h": total,
                "uptime_24h_pct": round((up / total) * 100.0, 2) if total > 0 else None,
                "avg_response_time_24h_ms": avg_ms,
                "unacknowledged_alerts": alerts_by_id.get(key, 0),
            }
        return result

    @staticmethod
    def get_monitor_stats(monitor: Monitor, *, hours: int = 24) -> dict[str, Any]:
        return MonitorService.get_monitors_stats_map([monitor.id], hours=hours)[str(monitor.id)]

    @staticmethod
    def get_recent_checks_map(
        monitor_ids: list, *, limit_per_monitor: int = 30
    ) -> dict[str, list[dict[str, Any]]]:
        """Return up to N chronological recent check summaries per monitor for heartbeat bars."""
        result: dict[str, list[dict[str, Any]]] = {}
        for mid in monitor_ids:
            rows = list(
                MonitorCheck.objects.filter(monitor_id=mid)
                .order_by("-checked_at")
                .values(
                    "checked_at",
                    "status_code",
                    "response_time_ms",
                    "is_up",
                    "is_degraded",
                    "error_message",
                )[:limit_per_monitor]
            )
            rows.reverse()
            result[str(mid)] = [
                {
                    "checked_at": r["checked_at"].isoformat(),
                    "status_code": r["status_code"],
                    "response_time_ms": r["response_time_ms"],
                    "is_up": r["is_up"],
                    "is_degraded": r["is_degraded"],
                    "error_message": r["error_message"],
                }
                for r in rows
            ]
        return result

    @staticmethod
    def get_monitor_metrics(
        monitor: Monitor,
        *,
        hours: int = 24,
        max_points: int = 120,
    ) -> dict[str, Any]:
        """Compute full-window KPIs and downsampled chronological points without hiding outages."""
        from django.db.models import Max

        now = timezone.now()
        cutoff = now - timedelta(hours=hours)
        window_qs = MonitorCheck.objects.filter(monitor=monitor, checked_at__gte=cutoff)

        agg = window_qs.aggregate(
            total=Count("id"),
            up=Count("id", filter=Q(is_up=True)),
            degraded=Count("id", filter=Q(is_up=True, is_degraded=True)),
            down=Count("id", filter=Q(is_up=False)),
            avg_ms=Avg("response_time_ms"),
            max_ms=Max("response_time_ms"),
        )
        total = agg["total"] or 0
        up = agg["up"] or 0
        degraded = agg["degraded"] or 0
        down = agg["down"] or 0
        avg_ms = round(float(agg["avg_ms"]), 1) if agg["avg_ms"] is not None else None
        max_ms = int(agg["max_ms"]) if agg["max_ms"] is not None else None

        p95_ms: int | None = None
        points: list[dict[str, Any]] = []

        if total > 0:
            rows = list(
                window_qs.order_by("checked_at").values(
                    "checked_at",
                    "status_code",
                    "response_time_ms",
                    "is_up",
                    "is_degraded",
                    "assertions_passed",
                    "error_message",
                )
            )
            sorted_latencies = sorted(r["response_time_ms"] for r in rows)
            p95_idx = min(len(sorted_latencies) - 1, int(0.95 * (len(sorted_latencies) - 1)))
            p95_ms = int(sorted_latencies[p95_idx])

            if len(rows) <= max_points:
                for r in rows:
                    points.append(
                        {
                            "timestamp": r["checked_at"].isoformat(),
                            "response_time_ms": r["response_time_ms"],
                            "max_response_time_ms": r["response_time_ms"],
                            "status_code": r["status_code"],
                            "is_up": r["is_up"],
                            "is_degraded": r["is_degraded"],
                            "assertions_passed": r["assertions_passed"],
                            "error_message": r["error_message"],
                            "sample_count": 1,
                            "failed_count": 0 if r["is_up"] else 1,
                            "degraded_count": 1 if r["is_degraded"] else 0,
                        }
                    )
            else:
                window_seconds = max(1.0, (now - cutoff).total_seconds())
                bucket_span = window_seconds / max_points
                buckets: dict[int, list[dict[str, Any]]] = {}
                for r in rows:
                    offset_s = max(0.0, (r["checked_at"] - cutoff).total_seconds())
                    idx = min(max_points - 1, int(offset_s / bucket_span))
                    buckets.setdefault(idx, []).append(r)

                for idx in sorted(buckets):
                    group = buckets[idx]
                    sample_count = len(group)
                    failed_rows = [r for r in group if not r["is_up"]]
                    degraded_rows = [r for r in group if r["is_up"] and r["is_degraded"]]
                    avg_bucket_ms = round(
                        sum(r["response_time_ms"] for r in group) / sample_count
                    )
                    max_bucket_ms = max(r["response_time_ms"] for r in group)
                    representative = failed_rows[-1] if failed_rows else group[-1]
                    first_error = next(
                        (r["error_message"] for r in failed_rows if r["error_message"]),
                        "",
                    )
                    points.append(
                        {
                            "timestamp": group[-1]["checked_at"].isoformat(),
                            "response_time_ms": avg_bucket_ms,
                            "max_response_time_ms": max_bucket_ms,
                            "status_code": representative["status_code"],
                            "is_up": len(failed_rows) == 0,
                            "is_degraded": len(failed_rows) == 0 and len(degraded_rows) > 0,
                            "assertions_passed": all(r["assertions_passed"] for r in group),
                            "error_message": first_error,
                            "sample_count": sample_count,
                            "failed_count": len(failed_rows),
                            "degraded_count": len(degraded_rows),
                        }
                    )

        return {
            "hours": hours,
            "stats": {
                "total_checks": total,
                "up_checks": up,
                "degraded_checks": degraded,
                "down_checks": down,
                "uptime_pct": round((up / total) * 100.0, 2) if total > 0 else None,
                "avg_response_time_ms": avg_ms,
                "p95_response_time_ms": p95_ms,
                "max_response_time_ms": max_ms,
            },
            "points": points,
        }

    @staticmethod
    def prune_expired_checks() -> dict[str, int]:
        """Remove MonitorCheck rows older than each workspace's history_retention_days."""
        total_deleted = 0
        workspaces_scanned = 0
        now = timezone.now()

        for ws in Workspace.objects.only("id", "history_retention_days").iterator():
            workspaces_scanned += 1
            cutoff = now - timedelta(days=ws.history_retention_days)
            deleted, _ = MonitorCheck.objects.filter(
                monitor__workspace_id=ws.id,
                checked_at__lt=cutoff,
            ).delete()
            total_deleted += deleted

        logger.info(
            "Pruned expired monitor checks",
            extra={
                "workspaces_scanned": workspaces_scanned,
                "deleted_count": total_deleted,
            },
        )
        return {
            "workspaces_scanned": workspaces_scanned,
            "deleted_count": total_deleted,
        }

    @staticmethod
    def acknowledge_alert(alert: MonitorAlert) -> MonitorAlert:
        if not alert.is_acknowledged:
            alert.is_acknowledged = True
            alert.save(update_fields=["is_acknowledged", "updated_at"])
        return alert

    @staticmethod
    def acknowledge_all_workspace_alerts(
        workspace_id: str,
        *,
        monitor_id: str | None = None,
    ) -> int:
        qs = MonitorAlert.objects.filter(
            monitor__workspace_id=workspace_id,
            is_acknowledged=False,
        )
        if monitor_id:
            qs = qs.filter(monitor_id=monitor_id)
        return qs.update(is_acknowledged=True)


class MonitorRunnerService:
    """Executes an endpoint health check and drives the monitor status/alert state machine."""

    @staticmethod
    def execute_check(
        monitor: Monitor,
        *,
        transport: httpx.BaseTransport | None = None,
        webhook_transport: httpx.BaseTransport | None = None,
    ) -> MonitorCheck:
        from apps.core.services.crypto import redact_secrets_in_text, scrub_urls_in_text
        from apps.testing.services.runner import (
            _collect_effective_auth_secrets,
            _resolve_assertion_specs,
        )

        req_obj = monitor.request
        auth_config = decrypt_auth_config(req_obj.auth_config_encrypted)

        var_ctx = VariableResolverService.build_context(
            workspace_id=str(monitor.workspace_id),
            collection_id=str(req_obj.collection_id),
            environment_id=str(monitor.environment_id) if monitor.environment_id else None,
        )
        secret_values = list(var_ctx.secret_values) + _collect_effective_auth_secrets(
            req_obj, var_ctx
        )

        exec_req = ExecutionRequest(
            workspace=monitor.workspace,
            api_request=req_obj,
            collection=req_obj.collection,
            environment=monitor.environment,
            method=req_obj.method,
            url=req_obj.url,
            query_params=[
                KeyValueItem(
                    key=str(p.get("key", "")),
                    value=str(p.get("value", "")),
                    enabled=bool(p.get("enabled", True)),
                )
                for p in (req_obj.query_params or [])
                if isinstance(p, dict)
            ],
            headers=[
                KeyValueItem(
                    key=str(h.get("key", "")),
                    value=str(h.get("value", "")),
                    enabled=bool(h.get("enabled", True)),
                )
                for h in (req_obj.headers or [])
                if isinstance(h, dict)
            ],
            body_type=req_obj.body_type,
            body_raw=req_obj.body_raw,
            body_form=[
                KeyValueItem(
                    key=str(f.get("key", "")),
                    value=str(f.get("value", "")),
                    enabled=bool(f.get("enabled", True)),
                    field_type=str(f.get("field_type", "text")),
                )
                for f in (req_obj.body_form or [])
                if isinstance(f, dict)
            ],
            body_raw_content_type=req_obj.body_raw_content_type,
            auth_type=req_obj.auth_type,
            auth_config=auth_config,
            auth_from_store=True,
            timeout_ms=req_obj.timeout_ms,
            follow_redirects=req_obj.follow_redirects,
            verify_ssl=req_obj.verify_ssl,
            save_history=False,  # Health checks persist in MonitorCheck, not interactive history
        )

        status_code: int | None = None
        response_time_ms = 0
        assertions_passed = True
        safe_assertion_results: list[dict[str, Any]] = []
        is_up = False
        is_degraded = False
        error_message = ""

        # Execute external HTTP I/O outside any DB transaction to avoid holding connections open
        try:
            resp = RequestExecutionService.execute(exec_req, transport=transport)
            status_code = resp.status_code
            response_time_ms = resp.response_time_ms
            error_message = resp.error_message

            saved_assertions = list(req_obj.assertions.filter(enabled=True))
            if saved_assertions:
                specs = _resolve_assertion_specs(
                    saved_assertions,
                    var_ctx,
                    resp.url or req_obj.url,
                )
                results = AssertionEvaluatorService.evaluate_all(
                    specs,
                    status_code=resp.status_code,
                    response_headers=resp.response_headers,
                    response_body=resp.response_body,
                    response_time_ms=resp.response_time_ms,
                    is_error=resp.is_error,
                    error_message=resp.error_message,
                    secrets=secret_values,
                )
                safe_assertion_results = [
                    {
                        **r,
                        "expected": scrub_urls_in_text(
                            redact_secrets_in_text(
                                str(r.get("expected", "")), secret_values, case_insensitive=True
                            )
                        ),
                        "actual": scrub_urls_in_text(
                            redact_secrets_in_text(
                                str(r.get("actual", "")), secret_values, case_insensitive=True
                            )
                        ),
                        "message": scrub_urls_in_text(
                            redact_secrets_in_text(
                                str(r.get("message", "")), secret_values, case_insensitive=True
                            )
                        ),
                    }
                    for r in results
                ]
                assertions_passed = all(r["passed"] for r in results)
                failed_msgs = [r["message"] for r in safe_assertion_results if not r["passed"]]
                if not assertions_passed and not error_message:
                    error_message = "; ".join(failed_msgs[:3])
                is_up = (not resp.is_error) and assertions_passed
            else:
                http_ok = (
                    not resp.is_error
                    and resp.status_code is not None
                    and 200 <= resp.status_code < 400
                )
                is_up = http_ok
                if not is_up and not error_message:
                    error_message = f"Unexpected HTTP status {resp.status_code}."
        except DomainError as exc:
            is_up = False
            assertions_passed = False
            error_message = exc.message

        safe_error_message = scrub_urls_in_text(
            redact_secrets_in_text(error_message, secret_values, case_insensitive=True)
        )

        # Acquire row lock inside a short transaction to prevent lost-update / duplicate-alert races
        with transaction.atomic():
            try:
                locked = Monitor.objects.select_for_update().get(pk=monitor.pk)
            except Monitor.DoesNotExist:
                return MonitorCheck(
                    monitor_id=monitor.pk,
                    status_code=status_code,
                    response_time_ms=response_time_ms,
                    is_up=is_up,
                    is_degraded=is_degraded,
                    assertions_passed=assertions_passed,
                    assertion_results=safe_assertion_results,
                    error_message=safe_error_message,
                )

            if (
                is_up
                and locked.latency_threshold_ms
                and response_time_ms > locked.latency_threshold_ms
            ):
                is_degraded = True

            check = MonitorCheck.objects.create(
                monitor=locked,
                status_code=status_code,
                response_time_ms=response_time_ms,
                is_up=is_up,
                is_degraded=is_degraded,
                assertions_passed=assertions_passed,
                assertion_results=safe_assertion_results,
                error_message=safe_error_message,
            )

            # Update monitor state machine & generate in-app alerts
            now = timezone.now()
            locked.last_checked_at = now
            locked.last_response_time_ms = response_time_ms
            locked.last_status_code = status_code

            has_open_down = MonitorAlert.objects.filter(
                monitor=locked,
                resolved_at__isnull=True,
                alert_type=AlertType.DOWN,
            ).exists()
            has_open_latency = MonitorAlert.objects.filter(
                monitor=locked,
                resolved_at__isnull=True,
                alert_type=AlertType.HIGH_LATENCY,
            ).exists()

            triggered_alerts: list[MonitorAlert] = []
            webhook_url = (locked.webhook_url or "").strip()

            if not is_up:
                locked.consecutive_failures += 1
                if locked.consecutive_failures >= locked.failure_threshold:
                    locked.current_status = MonitorStatus.DOWN
                    if has_open_latency:
                        MonitorAlert.objects.filter(
                            monitor=locked,
                            resolved_at__isnull=True,
                            alert_type=AlertType.HIGH_LATENCY,
                        ).update(resolved_at=now)
                    if not has_open_down:
                        triggered_alerts.append(
                            MonitorAlert.objects.create(
                                monitor=locked,
                                alert_type=AlertType.DOWN,
                                message=(
                                    f"Monitor '{locked.name}' is DOWN after "
                                    f"{locked.consecutive_failures} consecutive failure(s): "
                                    f"{safe_error_message or 'check failed'}"
                                ),
                            )
                        )
                elif locked.current_status == MonitorStatus.UNKNOWN:
                    locked.current_status = MonitorStatus.DEGRADED
            else:
                locked.consecutive_failures = 0
                if has_open_down:
                    MonitorAlert.objects.filter(
                        monitor=locked,
                        resolved_at__isnull=True,
                        alert_type=AlertType.DOWN,
                    ).update(resolved_at=now)
                if is_degraded:
                    locked.current_status = MonitorStatus.DEGRADED
                    if not has_open_latency:
                        triggered_alerts.append(
                            MonitorAlert.objects.create(
                                monitor=locked,
                                alert_type=AlertType.HIGH_LATENCY,
                                message=(
                                    f"Monitor '{locked.name}' latency ({response_time_ms} ms) "
                                    f"exceeded threshold ({locked.latency_threshold_ms} ms)."
                                ),
                            )
                        )
                else:
                    locked.current_status = MonitorStatus.UP
                    if has_open_down or has_open_latency:
                        MonitorAlert.objects.filter(
                            monitor=locked,
                            resolved_at__isnull=True,
                            alert_type__in=[AlertType.DOWN, AlertType.HIGH_LATENCY],
                        ).update(resolved_at=now)
                        triggered_alerts.append(
                            MonitorAlert.objects.create(
                                monitor=locked,
                                alert_type=AlertType.RECOVERED,
                                message=(
                                    f"Monitor '{locked.name}' recovered (HTTP {status_code}, "
                                    f"{response_time_ms} ms)."
                                ),
                                resolved_at=now,
                            )
                        )

            locked.save(
                update_fields=[
                    "consecutive_failures",
                    "current_status",
                    "last_checked_at",
                    "last_response_time_ms",
                    "last_status_code",
                    "updated_at",
                ]
            )

            # Sync in-memory monitor instance for callers holding the reference
            monitor.consecutive_failures = locked.consecutive_failures
            monitor.current_status = locked.current_status
            monitor.last_checked_at = locked.last_checked_at
            monitor.last_response_time_ms = locked.last_response_time_ms
            monitor.last_status_code = locked.last_status_code
            monitor.webhook_url = webhook_url

        if webhook_url and triggered_alerts:
            for alert in triggered_alerts:
                try:
                    MonitorService.send_webhook_notification(
                        monitor,
                        alert_type=alert.alert_type,
                        message=alert.message,
                        status_code=status_code,
                        response_time_ms=response_time_ms,
                        transport=webhook_transport,
                    )
                except Exception:
                    logger.warning(
                        "Failed to deliver monitor alert webhook",
                        extra={"monitor_id": str(monitor.id), "alert_type": alert.alert_type},
                        exc_info=True,
                    )

        logger.info(
            "Executed monitor health check",
            extra={
                "monitor_id": str(monitor.id),
                "status": monitor.current_status,
                "is_up": is_up,
                "response_time_ms": response_time_ms,
            },
        )
        return check
