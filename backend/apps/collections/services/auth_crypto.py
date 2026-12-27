"""Encryption, masking, and merge helpers for saved request/collection auth_config."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from apps.core.services.crypto import MASKED_PLACEHOLDER, EncryptionService

_TEMPLATE = re.compile(r"\{\{\s*[A-Za-z0-9_.-]+\s*\}\}")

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


def normalize_auth_config_dict(value: dict[str, Any]) -> dict[str, str]:
    """Ensure auth_config keys are strings and all values are normalized scalar strings."""
    normalized: dict[str, str] = {}
    for key, val in value.items():
        if not isinstance(key, str):
            raise ValueError("Auth config keys must be strings.")
        if val is None:
            normalized[key] = ""
        elif isinstance(val, str):
            normalized[key] = val
        elif isinstance(val, (bool, int, float)):
            normalized[key] = str(val)
        else:
            raise ValueError(f"Auth config field '{key}' must be a string or scalar value.")
    return normalized


def _coerce_secret_scalar(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    return str(value)


def mask_auth_config(encrypted: str) -> dict[str, Any]:
    """Return auth_config safe for API responses (secrets replaced with masked placeholder)."""
    raw = decrypt_auth_config(encrypted)
    masked: dict[str, Any] = {}
    for key, val in raw.items():
        if key in AUTH_SECRET_FIELDS:
            masked[key] = MASKED_PLACEHOLDER if _coerce_secret_scalar(val) else ""
        else:
            masked[key] = val
    return masked


def is_literal_secret(value: Any) -> bool:
    """True for a non-empty secret that is real material, not just {{variable}} references.

    A field holding only templates carries no secret of its own; the variables it names
    are guarded separately.
    """
    text = _coerce_secret_scalar(value)
    if not text or text == MASKED_PLACEHOLDER:
        return False
    return bool(_TEMPLATE.sub("", text).strip())


def has_literal_secret(config: dict[str, Any] | None) -> bool:
    return any(
        key in AUTH_SECRET_FIELDS and is_literal_secret(val) for key, val in (config or {}).items()
    )


@dataclass
class AuthMergeResult:
    encrypted: str
    # A stored secret was carried over because the caller sent the masked placeholder.
    kept_stored_secret: bool = False
    # The caller supplied at least one secret in plaintext.
    new_literal_secret: bool = False


def merge_auth_config(
    incoming: dict[str, Any] | None,
    existing_encrypted: str = "",
) -> AuthMergeResult:
    """Merge incoming auth_config with stored secrets when placeholders are sent, then encrypt."""
    if incoming is None:
        return AuthMergeResult(existing_encrypted, kept_stored_secret=bool(existing_encrypted))
    if not incoming:
        return AuthMergeResult("")

    existing = decrypt_auth_config(existing_encrypted)
    merged: dict[str, Any] = {}
    kept = False
    fresh = False
    for key, val in incoming.items():
        if key in AUTH_SECRET_FIELDS and val == MASKED_PLACEHOLDER:
            merged[key] = _coerce_secret_scalar(existing.get(key, ""))
            kept = kept or is_literal_secret(merged[key])
        else:
            coerced = _coerce_secret_scalar(val) if key in AUTH_SECRET_FIELDS else val
            merged[key] = coerced
            fresh = fresh or (key in AUTH_SECRET_FIELDS and is_literal_secret(coerced))

    return AuthMergeResult(
        EncryptionService().encrypt_json(merged),
        kept_stored_secret=kept,
        new_literal_secret=fresh,
    )


def merge_and_encrypt_auth_config(
    incoming: dict[str, Any] | None,
    existing_encrypted: str = "",
) -> str:
    return merge_auth_config(incoming, existing_encrypted).encrypted


def rebound_allowed_hosts(
    merge: AuthMergeResult,
    current_hosts: list[str],
    literal_host: str = "",
) -> list[str]:
    """Approved hosts after saving credentials.

    Keeping any stored secret keeps the existing approvals untouched, so nobody can
    widen them without knowing the secret. Credentials entered entirely afresh start
    over, pre-approved only for the literal host they were saved with (if any).
    """
    if merge.kept_stored_secret:
        return list(current_hosts)
    if merge.new_literal_secret and literal_host:
        return [literal_host]
    return []


def resolve_execution_auth_config_tracked(
    incoming: dict[str, Any] | None,
    stored_encrypted: str = "",
) -> tuple[dict[str, Any], bool]:
    """Replace masked placeholders with stored secrets; report whether any was used."""
    config = dict(incoming or {})
    if not stored_encrypted:
        return config, False
    stored = decrypt_auth_config(stored_encrypted)
    used_stored = False
    for key, val in list(config.items()):
        if key in AUTH_SECRET_FIELDS and val == MASKED_PLACEHOLDER:
            config[key] = stored.get(key, "")
            used_stored = used_stored or is_literal_secret(config[key])
    return config, used_stored


def resolve_execution_auth_config(
    incoming: dict[str, Any] | None,
    stored_encrypted: str = "",
) -> dict[str, Any]:
    """Replace masked placeholders in an execution payload with stored decrypted secrets."""
    return resolve_execution_auth_config_tracked(incoming, stored_encrypted)[0]
