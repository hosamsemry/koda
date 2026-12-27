"""Structured JSON logging with automatic redaction of sensitive keys."""
from __future__ import annotations

import json
import logging
import re
from datetime import UTC, datetime
from typing import Any

from apps.core.services.crypto import REDACTED_VALUE, redact_mapping, scrub_urls_in_text

_BEARER_PATTERN = re.compile(r"(Bearer\s+)[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE)
_BASIC_PATTERN = re.compile(r"(Basic\s+)[A-Za-z0-9+/=]+", re.IGNORECASE)


def _scrub_log_text(text: str) -> str:
    sanitized = _BEARER_PATTERN.sub(rf"\1{REDACTED_VALUE}", text)
    sanitized = _BASIC_PATTERN.sub(rf"\1{REDACTED_VALUE}", sanitized)
    return scrub_urls_in_text(sanitized)


def _scrub_log_value(value: Any) -> Any:
    if isinstance(value, str):
        return _scrub_log_text(value)
    if isinstance(value, dict):
        return {k: _scrub_log_value(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_scrub_log_value(item) for item in value]
    if isinstance(value, tuple):
        return tuple(_scrub_log_value(item) for item in value)
    if isinstance(value, (bool, int, float, type(None))):
        return value
    return _scrub_log_text(str(value))


_STANDARD_RECORD_ATTRS = frozenset(
    {
        "args",
        "asctime",
        "created",
        "exc_info",
        "exc_text",
        "filename",
        "funcName",
        "levelname",
        "levelno",
        "lineno",
        "module",
        "msecs",
        "message",
        "msg",
        "name",
        "pathname",
        "process",
        "processName",
        "relativeCreated",
        "stack_info",
        "taskName",
        "thread",
        "threadName",
    }
)


class SecretRedactionFilter(logging.Filter):
    """Scrub Bearer/Basic tokens and sensitive URL query params from formatted log messages."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            rendered = record.getMessage()
        except Exception:
            rendered = str(record.msg)
        record.msg = _scrub_log_text(rendered)
        record.args = ()
        return True


class JsonLogFormatter(logging.Formatter):
    """Emit compact structured JSON logs suitable for local debugging and log collectors."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": datetime.fromtimestamp(record.created, tz=UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": _scrub_log_text(record.getMessage()),
        }

        extras = {
            k: v
            for k, v in record.__dict__.items()
            if k not in _STANDARD_RECORD_ATTRS and not k.startswith("_")
        }
        if extras:
            payload["context"] = _scrub_log_value(redact_mapping(extras))

        if record.exc_info:
            payload["exception"] = _scrub_log_text(self.formatException(record.exc_info))

        return json.dumps(payload, default=str)
