"""Development settings for Getman."""
from config.settings.base import *  # noqa: F403

DEBUG = env_bool("DJANGO_DEBUG", True)  # noqa: F405
CORS_ALLOW_ALL_ORIGINS = True
