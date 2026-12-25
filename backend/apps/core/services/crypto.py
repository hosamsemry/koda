"""Fernet-based encryption at rest and secret redaction utilities."""
from __future__ import annotations

import base64
import hashlib
import json
import logging
from collections.abc import Iterable
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from django.conf import settings

logger = logging.getLogger(__name__)

MASKED_PLACEHOLDER = "••••••••"
REDACTED_VALUE = "[REDACTED]"

SENSITIVE_KEY_TOKENS = (
    "authorization",
    "proxy-authorization",
    "password",
    "passwd",
    "secret",
    "token",
    "api_key",
    "apikey",
    "x-api-key",
    "client_secret",
    "access_token",
    "refresh_token",
    "cookie",
    "set-cookie",
)


class EncryptionError(Exception):
    """Raised when encryption/decryption configuration or ciphertext is invalid."""


def _build_fernet(raw_keys: str | None = None) -> MultiFernet:
    key_source = (
        raw_keys
        if raw_keys is not None
        else (
            getattr(settings, "KODA_ENCRYPTION_KEY", "")
            or getattr(settings, "GETMAN_ENCRYPTION_KEY", "")
        )
    )
    keys = [k.strip() for k in key_source.split(",") if k.strip()]

    if not keys:
        if getattr(settings, "DEBUG", False):
            # Derive a stable dev-only key from SECRET_KEY so local setup works out of the box.
            digest = hashlib.sha256(settings.SECRET_KEY.encode("utf-8")).digest()
            derived_key = base64.urlsafe_b64encode(digest)
            logger.warning(
                "KODA_ENCRYPTION_KEY is not set; using derived development key. "
                "Set KODA_ENCRYPTION_KEY in .env for persistent encryption."
            )
            return MultiFernet([Fernet(derived_key)])
        raise EncryptionError("KODA_ENCRYPTION_KEY is not configured.")

    try:
        fernets = [Fernet(k.encode("utf-8")) for k in keys]
    except Exception as exc:
        raise EncryptionError("Invalid Fernet key in KODA_ENCRYPTION_KEY.") from exc

    return MultiFernet(fernets)


class EncryptionService:
    """Encrypts and decrypts sensitive strings and JSON payloads at rest."""

    def __init__(self, raw_keys: str | None = None) -> None:
        self._raw_keys = raw_keys

    def _fernet(self) -> MultiFernet:
        return _build_fernet(self._raw_keys)

    def encrypt(self, plaintext: str) -> str:
        if plaintext == "":
            return ""
        token = self._fernet().encrypt(plaintext.encode("utf-8"))
        return token.decode("utf-8")

    def decrypt(self, ciphertext: str) -> str:
        if ciphertext == "":
            return ""
        try:
            plaintext = self._fernet().decrypt(ciphertext.encode("utf-8"))
        except InvalidToken as exc:
            raise EncryptionError("Failed to decrypt stored secret: invalid token or key.") from exc
        return plaintext.decode("utf-8")

    def encrypt_json(self, payload: dict[str, Any]) -> str:
        if not payload:
            return ""
        return self.encrypt(json.dumps(payload, separators=(",", ":"), sort_keys=True))

    def decrypt_json(self, ciphertext: str) -> dict[str, Any]:
        if not ciphertext:
            return {}
        raw = self.decrypt(ciphertext)
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise EncryptionError("Decrypted payload is not a JSON object.")
        return data

    @staticmethod
    def mask_secret(value: str | None) -> str:
        return MASKED_PLACEHOLDER if value else ""


def is_sensitive_key(key: str) -> bool:
    normalized = key.strip().lower()
    return any(token in normalized for token in SENSITIVE_KEY_TOKENS)


def redact_mapping(data: dict[str, Any]) -> dict[str, Any]:
    """Recursively redact sensitive keys from dictionaries (headers, configs, log extras)."""
    redacted: dict[str, Any] = {}
    for key, value in data.items():
        if is_sensitive_key(str(key)):
            redacted[key] = REDACTED_VALUE
        elif isinstance(value, dict):
            redacted[key] = redact_mapping(value)
        elif isinstance(value, list):
            redacted[key] = [
                redact_mapping(item) if isinstance(item, dict) else item for item in value
            ]
        else:
            redacted[key] = value
    return redacted


def redact_secrets_in_text(text: str, secrets: Iterable[str]) -> str:
    """Replace any known secret values inside a string with [REDACTED]."""
    if not text:
        return text
    result = text
    # Sort longest first so shorter substrings do not partially corrupt longer secrets.
    for secret in sorted({s for s in secrets if s}, key=len, reverse=True):
        result = result.replace(secret, REDACTED_VALUE)
    return result


def redact_url_query(url: str) -> str:
    """Redact sensitive query parameter values in a URL while preserving {{templates}}."""
    if not url or "?" not in url:
        return url
    parts = urlsplit(url)
    if not parts.query:
        return url
    pairs = parse_qsl(parts.query, keep_blank_values=True)
    changed = False
    redacted_pairs: list[tuple[str, str]] = []
    for k, v in pairs:
        if is_sensitive_key(k) and v and not (v.startswith("{{") and v.endswith("}}")):
            redacted_pairs.append((k, REDACTED_VALUE))
            changed = True
        else:
            redacted_pairs.append((k, v))
    if not changed:
        return url
    return urlunsplit(
        (
            parts.scheme,
            parts.netloc,
            parts.path,
            urlencode(redacted_pairs, doseq=True),
            parts.fragment,
        )
    )


def redact_json_value(value: Any) -> Any:
    """Recursively redact sensitive keys in parsed JSON objects or arrays."""
    if isinstance(value, dict):
        return redact_mapping(value)
    if isinstance(value, list):
        return [redact_json_value(item) for item in value]
    return value


def redact_json_body(raw_body: str) -> str:
    """If raw_body is JSON, redact sensitive keys recursively; otherwise return as-is."""
    if not raw_body or not raw_body.strip():
        return raw_body
    try:
        parsed = json.loads(raw_body)
    except ValueError:
        return raw_body
    if not isinstance(parsed, (dict, list)):
        return raw_body
    return json.dumps(redact_json_value(parsed), indent=2)
