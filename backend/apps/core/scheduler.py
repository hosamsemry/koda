"""Lightweight in-process background scheduler for standalone (no-Redis/no-Celery) mode.

When Koda runs without Redis or Celery workers, this daemon thread keeps automated
endpoint monitors, cron-scheduled test suites, and daily history retention pruning
working seamlessly inside the Django process.
"""
from __future__ import annotations

import hashlib
import logging
import os
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from django.conf import settings
from django.db import close_old_connections
from django.utils import timezone

logger = logging.getLogger(__name__)

_SCHEDULER_LOCK = threading.Lock()
_SCHEDULER_STARTED = False
_SCHEDULER_LOCK_FILE: Any = None


def _resolve_scheduler_lock_dir() -> Path:
    """Prefer a private/runtime directory over shared /tmp for the scheduler lock file."""
    for candidate in (
        os.environ.get("KODA_SCHEDULER_LOCK_DIR", "").strip(),
        os.environ.get("XDG_RUNTIME_DIR", "").strip(),
        str(getattr(settings, "BASE_DIR", "") or "").strip(),
    ):
        if not candidate:
            continue
        path = Path(candidate)
        try:
            path.mkdir(parents=True, exist_ok=True)
            if os.access(path, os.W_OK):
                return path
        except OSError:
            continue
    return Path(tempfile.gettempdir())


def _acquire_process_scheduler_lock() -> bool:
    """Acquire a non-blocking process-wide lock so multi-worker servers run only one scheduler."""
    global _SCHEDULER_LOCK_FILE
    db_cfg = getattr(settings, "DATABASES", {}).get("default", {})
    db_identity = "|".join(
        str(db_cfg.get(field, "")) for field in ("ENGINE", "HOST", "PORT", "NAME")
    )
    digest = hashlib.sha256(db_identity.encode("utf-8")).hexdigest()[:16]
    lock_path = _resolve_scheduler_lock_dir() / f"koda-scheduler-{digest}.lock"
    try:
        if os.name != "nt":
            flags = os.O_CREAT | os.O_RDWR
            if hasattr(os, "O_NOFOLLOW"):
                flags |= os.O_NOFOLLOW
            fd = os.open(lock_path, flags, 0o600)
            try:
                fh = os.fdopen(fd, "a+b")
            except Exception:
                os.close(fd)
                raise
        else:
            fh = lock_path.open("a+b")
    except OSError as exc:
        logger.warning("Could not open scheduler lock file %s: %s", lock_path, exc)
        return True

    try:
        if os.name == "nt":
            import msvcrt

            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        fh.close()
        logger.info("Another worker already holds the standalone scheduler lock; skipping.")
        return False

    _SCHEDULER_LOCK_FILE = fh
    return True


def _parse_cron_field(expr: str, min_val: int, max_val: int) -> set[int]:
    """Parse a standard 5-field cron component (`*`, `*/n`, `a-b`, `a-b/n`, `a,b`)."""
    values: set[int] = set()
    for part in expr.split(","):
        part = part.strip()
        if not part:
            continue
        step = 1
        if "/" in part:
            base, step_str = part.split("/", 1)
            step = max(1, int(step_str))
        else:
            base = part

        if base == "*":
            start, end = min_val, max_val
        elif "-" in base:
            s_str, e_str = base.split("-", 1)
            start, end = int(s_str), int(e_str)
        else:
            val = int(base)
            start, end = val, val

        for v in range(max(min_val, start), min(max_val, end) + 1, step):
            values.add(v)
    return values


def cron_matches(cron_expression: str, dt: datetime) -> bool:
    """Return True if a standard 5-field cron expression matches `dt` (UTC)."""
    parts = cron_expression.strip().split()
    if len(parts) != 5:
        return False
    try:
        minutes = _parse_cron_field(parts[0], 0, 59)
        hours = _parse_cron_field(parts[1], 0, 23)
        doms = _parse_cron_field(parts[2], 1, 31)
        months = _parse_cron_field(parts[3], 1, 12)
        # Standard cron: 0 or 7 = Sunday; Python weekday(): Monday=0..Sunday=6
        raw_dows = _parse_cron_field(parts[4], 0, 7)
        dows = {0 if d == 7 else d for d in raw_dows}
    except ValueError:
        return False

    cron_dow = (dt.weekday() + 1) % 7  # Sunday=0 .. Saturday=6
    return (
        dt.minute in minutes
        and dt.hour in hours
        and dt.day in doms
        and dt.month in months
        and cron_dow in dows
    )


def _should_start_scheduler() -> bool:
    if not getattr(settings, "KODA_USE_INPROCESS_SCHEDULER", False):
        return False
    if "pytest" in sys.modules:
        return False
    if os.environ.get("KODA_FORCE_SCHEDULER", "").lower() in {"1", "true", "yes"}:
        return True

    argv = sys.argv
    joined = " ".join(argv).lower()
    if "runserver" in argv:
        # Avoid starting twice when Django's autoreloader spawns a child process
        return "--noreload" in argv or os.environ.get("RUN_MAIN") == "true"

    server_runners = ("gunicorn", "uvicorn", "daphne", "waitress", "hypercorn")
    return any(runner in joined for runner in server_runners)


def _run_monitor_safe(monitor_id: str) -> None:
    close_old_connections()
    try:
        from apps.monitoring.models import Monitor
        from apps.monitoring.services.monitoring import MonitorRunnerService

        monitor = (
            Monitor.objects.select_related("request", "request__collection", "environment")
            .filter(pk=monitor_id, is_active=True)
            .first()
        )
        if monitor is not None:
            MonitorRunnerService.execute_check(monitor)
    except Exception as exc:
        logger.warning("In-process monitor check failed for %s: %s", monitor_id, exc)
    finally:
        close_old_connections()


def _run_suite_safe(suite_id: str) -> None:
    close_old_connections()
    try:
        from apps.testing.models import TestRunTrigger, TestSuite
        from apps.testing.services.runner import TestSuiteRunnerService

        suite = (
            TestSuite.objects.select_related("environment")
            .filter(pk=suite_id, schedule_enabled=True)
            .first()
        )
        if suite is not None:
            TestSuiteRunnerService.run_suite(
                suite,
                environment=suite.environment,
                trigger=TestRunTrigger.SCHEDULED,
            )
    except Exception as exc:
        logger.warning("In-process scheduled suite run failed for %s: %s", suite_id, exc)
    finally:
        close_old_connections()


def _scheduler_loop(poll_interval: int = 15) -> None:
    logger.info(
        "Koda standalone scheduler started (in-process mode; polling every %ds).",
        poll_interval,
    )
    pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="koda-sched")
    state_lock = threading.Lock()
    in_flight_monitors: set[str] = set()
    in_flight_suites: set[str] = set()
    ran_suite_minutes: dict[str, str] = {}
    last_prune_at: datetime | None = None

    while True:
        time.sleep(poll_interval)
        close_old_connections()
        now = timezone.now()
        now_utc = now.astimezone(UTC)
        minute_key = now_utc.strftime("%Y-%m-%d %H:%M")

        # 1. Due Monitors
        try:
            from apps.monitoring.models import Monitor

            for monitor in Monitor.objects.filter(is_active=True).only(
                "id", "interval_seconds", "last_checked_at"
            ):
                mid = str(monitor.id)
                due = monitor.last_checked_at is None or (
                    now - monitor.last_checked_at
                ) >= timedelta(seconds=monitor.interval_seconds)
                if not due:
                    continue
                with state_lock:
                    if mid in in_flight_monitors:
                        continue
                    in_flight_monitors.add(mid)

                def _exec_monitor(target_id: str = mid) -> None:
                    try:
                        _run_monitor_safe(target_id)
                    finally:
                        with state_lock:
                            in_flight_monitors.discard(target_id)

                pool.submit(_exec_monitor)
        except Exception as exc:
            logger.warning("Standalone scheduler monitor tick failed: %s", exc)

        # 2. Due Scheduled Test Suites
        try:
            from apps.testing.models import TestSuite

            active_suite_ids: set[str] = set()
            for suite in (
                TestSuite.objects.filter(schedule_enabled=True)
                .exclude(cron_expression="")
                .only("id", "cron_expression")
            ):
                sid = str(suite.id)
                active_suite_ids.add(sid)
                if not cron_matches(suite.cron_expression, now_utc):
                    continue
                with state_lock:
                    if ran_suite_minutes.get(sid) == minute_key or sid in in_flight_suites:
                        continue
                    ran_suite_minutes[sid] = minute_key
                    in_flight_suites.add(sid)

                def _exec_suite(target_id: str = sid) -> None:
                    try:
                        _run_suite_safe(target_id)
                    finally:
                        with state_lock:
                            in_flight_suites.discard(target_id)

                pool.submit(_exec_suite)

            with state_lock:
                stale_keys = [
                    k
                    for k, mk in ran_suite_minutes.items()
                    if k not in active_suite_ids or mk != minute_key
                ]
                for k in stale_keys:
                    ran_suite_minutes.pop(k, None)
        except Exception as exc:
            logger.warning("Standalone scheduler suite tick failed: %s", exc)

        # 3. Daily history & monitor check pruning (advance last_prune_at ONLY after both succeed)
        try:
            if last_prune_at is None or (now - last_prune_at) >= timedelta(hours=24):
                from apps.execution.services.history import HistoryService
                from apps.monitoring.services.monitoring import MonitorService

                HistoryService.prune_expired_history()
                MonitorService.prune_expired_checks()
                last_prune_at = now
        except Exception as exc:
            logger.warning("Standalone scheduler retention pruning failed: %s", exc)
        finally:
            close_old_connections()


def start_inprocess_scheduler_if_needed() -> None:
    """Start the standalone scheduler daemon once per deployment if needed."""
    global _SCHEDULER_STARTED
    if not _should_start_scheduler():
        return
    with _SCHEDULER_LOCK:
        if _SCHEDULER_STARTED:
            return
        if not _acquire_process_scheduler_lock():
            return
        _SCHEDULER_STARTED = True
        thread = threading.Thread(
            target=_scheduler_loop,
            name="koda-standalone-scheduler",
            daemon=True,
        )
        thread.start()
