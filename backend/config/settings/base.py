"""Base Django settings for Koda."""
import os
from pathlib import Path

from config.env import load_project_env
from config.runtime import resolve_database_config, resolve_redis_availability

BASE_DIR = Path(__file__).resolve().parent.parent.parent
REPO_ROOT = BASE_DIR.parent

load_project_env()


def env_bool(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def env_list(name: str, default: list[str] | None = None) -> list[str]:
    raw = os.getenv(name)
    if not raw:
        return list(default or [])
    return [item.strip() for item in raw.split(",") if item.strip()]


SECRET_KEY = os.getenv("DJANGO_SECRET_KEY", "dev-insecure-secret-key-change-me")
DEBUG = env_bool("DJANGO_DEBUG", False)
ALLOWED_HOSTS = list(
    dict.fromkeys(
        [*env_list("DJANGO_ALLOWED_HOSTS", ["localhost", "127.0.0.1"]), "127.0.0.1", "localhost"]
    )
)

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    "django.contrib.auth",
    "django.contrib.staticfiles",
    "corsheaders",
    "rest_framework",
    "django_filters",
    "django_celery_beat",
    "apps.core",
    "apps.workspaces",
    "apps.execution",
    "apps.collections",
    "apps.environments",
    "apps.testing",
    "apps.monitoring",
    "apps.analytics",
    "apps.docs",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "apps.core.middleware.ApiAccessGuardMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
            ],
        },
    }
]

KODA_DATABASE_ENGINE, _DEFAULT_DB_CONFIG = resolve_database_config(BASE_DIR)

DATABASES = {
    "default": _DEFAULT_DB_CONFIG,
}

REDIS_URL = os.getenv("REDIS_URL", "redis://127.0.0.1:6379/0")
KODA_REDIS_AVAILABLE = resolve_redis_availability(REDIS_URL)

if KODA_REDIS_AVAILABLE:
    KODA_CACHE_BACKEND = "redis"
    CACHES = {
        "default": {
            "BACKEND": "django_redis.cache.RedisCache",
            "LOCATION": REDIS_URL,
            "OPTIONS": {
                "CLIENT_CLASS": "django_redis.client.DefaultClient",
                "SOCKET_CONNECT_TIMEOUT": 2,
                "SOCKET_TIMEOUT": 2,
            },
        }
    }
else:
    KODA_CACHE_BACKEND = "locmem"
    CACHES = {
        "default": {
            "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
            "LOCATION": "koda-standalone",
        }
    }

# Celery (auto-switches to eager + in-process scheduler when Redis is unavailable)
KODA_USE_INPROCESS_SCHEDULER = not KODA_REDIS_AVAILABLE
CELERY_TASK_ALWAYS_EAGER = not KODA_REDIS_AVAILABLE
CELERY_TASK_EAGER_PROPAGATES = not KODA_REDIS_AVAILABLE
CELERY_BROKER_URL = (
    os.getenv("CELERY_BROKER_URL", "redis://127.0.0.1:6379/1")
    if KODA_REDIS_AVAILABLE
    else "memory://"
)
CELERY_RESULT_BACKEND = (
    os.getenv("CELERY_RESULT_BACKEND", "redis://127.0.0.1:6379/2")
    if KODA_REDIS_AVAILABLE
    else "cache+memory://"
)
CELERY_ACCEPT_CONTENT = ["json"]
CELERY_TASK_SERIALIZER = "json"
CELERY_RESULT_SERIALIZER = "json"
CELERY_TIMEZONE = "UTC"
CELERY_BROKER_CONNECTION_RETRY_ON_STARTUP = True
CELERY_TASK_SOFT_TIME_LIMIT = 300
CELERY_TASK_TIME_LIMIT = 360
CELERY_BEAT_SCHEDULER = "django_celery_beat.schedulers:DatabaseScheduler"
CELERY_BEAT_MAX_LOOP_INTERVAL = 15
CELERY_BEAT_SCHEDULE = {
    "prune-expired-request-history-daily": {
        "task": "apps.execution.tasks.prune_expired_history",
        "schedule": 86_400.0,
    },
    "prune-expired-monitor-checks-daily": {
        "task": "apps.monitoring.tasks.prune_expired_monitor_checks",
        "schedule": 86_400.0,
    },
}

# REST Framework (local no-login workspace mode)
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.AllowAny"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    # JSON only. Form and multipart bodies are "simple" requests that a browser sends
    # cross-origin without a CORS preflight; nothing in the API needs them.
    "DEFAULT_PARSER_CLASSES": [
        "rest_framework.parsers.JSONParser",
    ],
    "DEFAULT_FILTER_BACKENDS": [
        "django_filters.rest_framework.DjangoFilterBackend",
        "rest_framework.filters.SearchFilter",
        "rest_framework.filters.OrderingFilter",
    ],
    "DEFAULT_PAGINATION_CLASS": "rest_framework.pagination.PageNumberPagination",
    "PAGE_SIZE": 50,
    "EXCEPTION_HANDLER": "apps.core.exceptions.custom_exception_handler",
    "DEFAULT_THROTTLE_RATES": {
        "request_execution": os.getenv("EXECUTION_RATE_LIMIT", "120/min"),
    },
}

# Browser origins other than the API's own host that may call the API. Requests from any
# other origin are rejected by ApiAccessGuardMiddleware, not merely left unreadable.
CORS_ALLOWED_ORIGINS = env_list(
    "CORS_ALLOWED_ORIGINS",
    [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ],
)

CORS_ALLOW_HEADERS = (
    "accept",
    "authorization",
    "content-type",
    "user-agent",
    "x-csrftoken",
    "x-requested-with",
    "x-koda-token",
)

CORS_EXPOSE_HEADERS = ("X-Total-Count",)

# Restrict CORS headers strictly to API endpoints so non-API routes (e.g. SPA index.html
# carrying the session token meta tag) never receive Access-Control-Allow-Origin.
CORS_URLS_REGEX = r"^/api/.*$"

# Optional shared secret required in the X-Koda-Token header on every API call. The
# desktop launcher generates a fresh one per launch.
KODA_API_TOKEN = os.getenv("KODA_API_TOKEN", "").strip()

DATA_UPLOAD_MAX_MEMORY_SIZE = 15 * 1024 * 1024
FILE_UPLOAD_MAX_MEMORY_SIZE = 15 * 1024 * 1024

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = False
USE_TZ = True

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
KODA_FRONTEND_DIST_DIR = os.getenv("KODA_FRONTEND_DIST_DIR", "").strip()

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# Koda application settings (legacy GETMAN_* env/settings aliases preserved for compatibility)
KODA_ENCRYPTION_KEY = os.getenv("KODA_ENCRYPTION_KEY") or os.getenv("GETMAN_ENCRYPTION_KEY", "")
GETMAN_ENCRYPTION_KEY = KODA_ENCRYPTION_KEY
KODA_BLOCK_PRIVATE_IPS = env_bool("BLOCK_PRIVATE_IPS", False)
GETMAN_BLOCK_PRIVATE_IPS = KODA_BLOCK_PRIVATE_IPS
KODA_REWRITE_LOCALHOST_FOR_DOCKER = env_bool("REWRITE_LOCALHOST_FOR_DOCKER", False)
GETMAN_REWRITE_LOCALHOST_FOR_DOCKER = KODA_REWRITE_LOCALHOST_FOR_DOCKER
KODA_DEFAULT_REQUEST_TIMEOUT_MS = int(os.getenv("DEFAULT_REQUEST_TIMEOUT_MS", "30000"))
GETMAN_DEFAULT_REQUEST_TIMEOUT_MS = KODA_DEFAULT_REQUEST_TIMEOUT_MS
KODA_MAX_REQUEST_TIMEOUT_MS = int(os.getenv("MAX_REQUEST_TIMEOUT_MS", "120000"))
GETMAN_MAX_REQUEST_TIMEOUT_MS = KODA_MAX_REQUEST_TIMEOUT_MS
# Upper bound for one user-supplied regex (assertions, extractors).
KODA_REGEX_TIMEOUT_MS = int(os.getenv("REGEX_TIMEOUT_MS", "1000"))
# Outgoing requests allowed in flight at once from the interactive endpoints. Keeps
# slow targets from occupying every server thread.
KODA_MAX_CONCURRENT_EXECUTIONS = int(os.getenv("MAX_CONCURRENT_EXECUTIONS", "6"))
KODA_MAX_RESPONSE_SIZE_BYTES = int(os.getenv("MAX_RESPONSE_SIZE_BYTES", str(10 * 1024 * 1024)))
GETMAN_MAX_RESPONSE_SIZE_BYTES = KODA_MAX_RESPONSE_SIZE_BYTES
KODA_MAX_REQUEST_FILE_SIZE_BYTES = int(
    os.getenv("MAX_REQUEST_FILE_SIZE_BYTES", str(10 * 1024 * 1024))
)
GETMAN_MAX_REQUEST_FILE_SIZE_BYTES = KODA_MAX_REQUEST_FILE_SIZE_BYTES

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "filters": {
        "redact_secrets": {
            "()": "apps.core.logging.SecretRedactionFilter",
        }
    },
    "formatters": {
        "json": {
            "()": "apps.core.logging.JsonLogFormatter",
        }
    },
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
            "formatter": "json",
            "filters": ["redact_secrets"],
        }
    },
    "root": {
        "handlers": ["console"],
        "level": os.getenv("DJANGO_LOG_LEVEL", "INFO"),
    },
    "loggers": {
        "django.request": {
            "handlers": ["console"],
            "level": "WARNING",
            "propagate": False,
        },
        "apps": {
            "handlers": ["console"],
            "level": os.getenv("APP_LOG_LEVEL", "INFO"),
            "propagate": False,
        },
        "httpx": {
            "handlers": ["console"],
            "level": "WARNING",
            "propagate": False,
        },
        "httpcore": {
            "handlers": ["console"],
            "level": "WARNING",
            "propagate": False,
        },
    },
}
