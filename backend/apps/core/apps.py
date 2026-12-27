from typing import Any

from django.apps import AppConfig
from django.db.backends.signals import connection_created


def _configure_sqlite_connection(sender: Any, connection: Any, **kwargs: Any) -> None:
    """Enable WAL mode & busy timeout so SQLite handles concurrent desktop traffic smoothly."""
    if connection.vendor == "sqlite":
        with connection.cursor() as cursor:
            cursor.execute("PRAGMA journal_mode=WAL;")
            cursor.execute("PRAGMA synchronous=NORMAL;")
            cursor.execute("PRAGMA foreign_keys=ON;")
            cursor.execute("PRAGMA busy_timeout=20000;")


class CoreConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.core"
    verbose_name = "Core"

    def ready(self) -> None:
        connection_created.connect(_configure_sqlite_connection)

        # Bind the Celery app after Django has loaded DJANGO_SETTINGS_MODULE (deferred from
        # config/__init__.py so config.wsgi / config.asgi can select prod settings first).
        import config

        _ = config.celery_app

        from apps.core.scheduler import start_inprocess_scheduler_if_needed

        start_inprocess_scheduler_if_needed()
