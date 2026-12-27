"""Settings for the packaged desktop app (single user, loopback only).

The UI is served from the same origin as the API, so nothing here needs CORS. Every API
call must carry the per-launch token that the launcher generates and that only the
served index.html receives.
"""
import copy
import os
import secrets
import sys
from pathlib import Path

from config.settings.base import *  # noqa: F403, F405

DEBUG = False

INSTALLED_APPS = [app for app in INSTALLED_APPS if app != "corsheaders"]  # noqa: F405
MIDDLEWARE = [m for m in MIDDLEWARE if not m.startswith("corsheaders.")]  # noqa: F405
CORS_ALLOWED_ORIGINS: list[str] = []
CORS_ALLOW_ALL_ORIGINS = False

ALLOWED_HOSTS = ["127.0.0.1", "localhost"]

# Never start without a token, even if this module is used outside the launcher.
KODA_API_TOKEN = os.getenv("KODA_API_TOKEN", "").strip() or secrets.token_urlsafe(32)

SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "same-origin"
SECURE_CROSS_ORIGIN_OPENER_POLICY = "same-origin"
X_FRAME_OPTIONS = "DENY"

# Deep-copy LOGGING so desktop adjustments never mutate config.settings.base.LOGGING.
LOGGING = copy.deepcopy(LOGGING)  # noqa: F405

_log_file = os.environ.get("KODA_LOG_FILE", "").strip()
if _log_file:
    Path(_log_file).parent.mkdir(parents=True, exist_ok=True)
    LOGGING["handlers"]["file"] = {
        "class": "logging.handlers.RotatingFileHandler",
        "filename": _log_file,
        "maxBytes": 5 * 1024 * 1024,
        "backupCount": 3,
        "encoding": "utf-8",
        "formatter": "json",
        "filters": ["redact_secrets"],
    }
    if "file" not in LOGGING["root"]["handlers"]:
        LOGGING["root"]["handlers"].append("file")
    for _logger_name in ("apps", "django.request"):
        _logger_cfg = LOGGING["loggers"].get(_logger_name)
        if _logger_cfg is not None and "file" not in _logger_cfg["handlers"]:
            _logger_cfg["handlers"].append("file")

if sys.stderr is None:
    # GUI console=False builds on Windows have sys.stderr == None, which breaks StreamHandler.
    LOGGING["handlers"].pop("console", None)
    _fallback_handlers = ["file"] if _log_file else ["null"]
    if not _log_file:
        LOGGING["handlers"]["null"] = {"class": "logging.NullHandler"}

    def _strip_console(handlers: list[str]) -> list[str]:
        cleaned = [h for h in handlers if h != "console"]
        return cleaned if cleaned else list(_fallback_handlers)

    LOGGING["root"]["handlers"] = _strip_console(LOGGING["root"]["handlers"])
    for _logger_cfg in LOGGING["loggers"].values():
        _logger_cfg["handlers"] = _strip_console(_logger_cfg["handlers"])
