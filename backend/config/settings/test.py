"""Test settings for Koda."""
import os

from cryptography.fernet import Fernet

from config.settings.base import *  # noqa: F403, F405

DEBUG = False
SECRET_KEY = "test-only-secret-key-with-sufficient-length"
KODA_ENCRYPTION_KEY = ""
GETMAN_ENCRYPTION_KEY = Fernet.generate_key().decode()
GETMAN_BLOCK_PRIVATE_IPS = False
GETMAN_REWRITE_LOCALHOST_FOR_DOCKER = False
GETMAN_DEFAULT_REQUEST_TIMEOUT_MS = 30_000
GETMAN_MAX_REQUEST_TIMEOUT_MS = 120_000
GETMAN_MAX_RESPONSE_SIZE_BYTES = 10 * 1024 * 1024
KODA_MAX_REQUEST_FILE_SIZE_BYTES = 10 * 1024 * 1024
GETMAN_MAX_REQUEST_FILE_SIZE_BYTES = 10 * 1024 * 1024

REST_FRAMEWORK = {
    **REST_FRAMEWORK,  # noqa: F405
    "DEFAULT_THROTTLE_RATES": {
        "request_execution": "10000/min",
    },
}

if os.getenv("TEST_DATABASE", "sqlite").lower() != "postgres":
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": ":memory:",
        }
    }

CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "LOCATION": "getman-tests",
    }
}

KODA_CACHE_BACKEND = "locmem"
KODA_USE_INPROCESS_SCHEDULER = False
CELERY_TASK_ALWAYS_EAGER = True
CELERY_TASK_EAGER_PROPAGATES = True
CELERY_BROKER_URL = "memory://"
CELERY_RESULT_BACKEND = "cache+memory://"
