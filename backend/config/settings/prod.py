"""Production / hardened deployment settings for Getman."""
from django.core.exceptions import ImproperlyConfigured

from config.settings.base import *  # noqa: F403, F405

DEBUG = False

if not GETMAN_ENCRYPTION_KEY:  # noqa: F405
    raise ImproperlyConfigured("GETMAN_ENCRYPTION_KEY must be set in production.")
