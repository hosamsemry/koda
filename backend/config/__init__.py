"""Koda Django configuration package.

Expose ``celery_app`` lazily so importing ``config.wsgi`` or ``config.asgi``
does not import ``config.celery`` before those entrypoints set
``DJANGO_SETTINGS_MODULE`` to ``config.settings.prod``.
"""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from celery import Celery

    celery_app: Celery

__all__ = ("celery_app",)


def __getattr__(name: str) -> Any:
    if name == "celery_app":
        from config.celery import app

        globals()["celery_app"] = app
        return app
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(__all__))

