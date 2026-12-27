"""Development settings for Koda."""
from config.settings.base import *  # noqa: F403

DEBUG = env_bool("DJANGO_DEBUG", True)  # noqa: F405
# CORS stays on the explicit CORS_ALLOWED_ORIGINS list from base settings. Allowing every
# origin here would let any web page the developer visits drive the local API.
