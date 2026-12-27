"""Compatibility helper for reading canonical KODA_* settings with legacy GETMAN_* fallbacks."""

from __future__ import annotations

from typing import Any

from django.conf import settings

_UNSET = object()


def get_compat_setting(koda_name: str, legacy_name: str, default: Any) -> Any:
    """Read `KODA_*` first while honoring overrides on either `KODA_*` or legacy `GETMAN_*`."""
    wrapped = getattr(settings, "_wrapped", None)
    if wrapped is not None and hasattr(wrapped, "default_settings"):
        # Inside Django's @override_settings, prefer whichever key was explicitly overridden.
        if koda_name in wrapped.__dict__:
            return wrapped.__dict__[koda_name]
        if legacy_name in wrapped.__dict__:
            return wrapped.__dict__[legacy_name]

    koda_val = getattr(settings, koda_name, _UNSET)
    legacy_val = getattr(settings, legacy_name, _UNSET)
    if koda_val is not _UNSET:
        if legacy_val is not _UNSET and legacy_val != koda_val and koda_val == default:
            return legacy_val
        return koda_val
    if legacy_val is not _UNSET:
        return legacy_val
    return default
