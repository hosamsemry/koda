"""Settings for the packaged desktop app (single user, loopback only).

The UI is served from the same origin as the API, so nothing here needs CORS. Every API
call must carry the per-launch token that the launcher generates and that only the
served index.html receives.
"""
import os
import secrets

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
