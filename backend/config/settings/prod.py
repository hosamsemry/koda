"""Production / hardened deployment settings for Koda."""
from cryptography.fernet import Fernet
from django.core.exceptions import ImproperlyConfigured

from config.settings.base import *  # noqa: F403, F405
from config.settings.base import env_bool, env_list

DEBUG = False

# Production must not inherit local dev origins and should block private IPs by default.
CORS_ALLOWED_ORIGINS = env_list("CORS_ALLOWED_ORIGINS", [])
KODA_BLOCK_PRIVATE_IPS = env_bool("BLOCK_PRIVATE_IPS", True)
GETMAN_BLOCK_PRIVATE_IPS = KODA_BLOCK_PRIVATE_IPS

_raw_keys = [
    k.strip()
    for k in (KODA_ENCRYPTION_KEY or GETMAN_ENCRYPTION_KEY).split(",")  # noqa: F405
    if k.strip()
]
if not _raw_keys:
    raise ImproperlyConfigured(
        "KODA_ENCRYPTION_KEY (or legacy GETMAN_ENCRYPTION_KEY) must be set in production."
    )
for _key in _raw_keys:
    try:
        Fernet(_key.encode("utf-8"))
    except Exception as exc:
        raise ImproperlyConfigured("Invalid Fernet key in KODA_ENCRYPTION_KEY.") from exc

_INSECURE_SECRET_KEYS = {
    "",
    "dev-insecure-secret-key-change-me",
    "change-me-in-production-use-a-long-random-string",
}
if (
    SECRET_KEY in _INSECURE_SECRET_KEYS  # noqa: F405
    or len(SECRET_KEY) < 32  # noqa: F405
    or "change-me" in SECRET_KEY.lower()  # noqa: F405
):
    raise ImproperlyConfigured(
        "DJANGO_SECRET_KEY must be a unique random string (>= 32 chars) in production."
    )

SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "strict-origin-when-cross-origin"
X_FRAME_OPTIONS = "DENY"
