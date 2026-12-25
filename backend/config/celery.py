import os

from celery import Celery

from config.env import load_project_env

load_project_env()
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings.dev")

app = Celery("getman")
app.config_from_object("django.conf:settings", namespace="CELERY")
app.autodiscover_tasks()
