"""Encryption, masking, and merge helpers for saved request/collection auth_config."""

from __future__ import annotations

from typing import Any

from apps.core.services.crypto import MASKED_PLACEHOLDER, EncryptionService

AUTH_SECRET_FIELDS = frozenset(
    {
        "password",
        "token",
        "value",
        "access_token",
        "client_secret",
    }
)


def decrypt_auth_config(encrypted: str) -> dict[str, Any]:
    if not encrypted:
        return {}
    return EncryptionService().decrypt_json(encrypted)


def mask_auth_config(encrypted: str) -> dict[str, Any]:
    """Return auth_config safe for API responses (secrets replaced with masked placeholder)."""
    raw = decrypt_auth_config(encrypted)
    masked: dict[str, Any] = {}
    for key, val in raw.items():
        if key in AUTH_SECRET_FIELDS:
            masked[key] = MASKED_PLACEHOLDER if val else ""
        else:
            masked[key] = val
    return masked


def merge_and_encrypt_auth_config(
    incoming: dict[str, Any] | None,
    existing_encrypted: str = "",
) -> str:
    """Merge incoming auth_config with stored secrets when placeholders are sent, then encrypt."""
    if incoming is None:
        return existing_encrypted
    if not incoming:
        return ""

    existing = decrypt_auth_config(existing_encrypted)
    merged: dict[str, Any] = {}
    for key, val in incoming.items():
        if key in AUTH_SECRET_FIELDS and val == MASKED_PLACEHOLDER:
            merged[key] = existing.get(key, "")
        else:
            merged[key] = val

    return EncryptionService().encrypt_json(merged)


def resolve_execution_auth_config(
    incoming: dict[str, Any] | None,
    stored_encrypted: str = "",
) -> dict[str, Any]:
    """Replace masked placeholders in an execution payload with stored decrypted secrets."""
    config = dict(incoming or {})
    if not stored_encrypted:
        return config
    stored = decrypt_auth_config(stored_encrypted)
    for key, val in list(config.items()):
        if key in AUTH_SECRET_FIELDS and val == MASKED_PLACEHOLDER:
            config[key] = stored.get(key, "")
    return config
