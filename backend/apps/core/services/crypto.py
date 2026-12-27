"""Fernet-based encryption at rest and secret redaction utilities."""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
from collections.abc import Iterable
from typing import Any
from urllib.parse import parse_qsl, unquote_plus, urlencode, urlsplit, urlunsplit

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from django.conf import settings

from apps.core.services.settings_compat import get_compat_setting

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
        else str(get_compat_setting("KODA_ENCRYPTION_KEY", "GETMAN_ENCRYPTION_KEY", "") or "")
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


_PURE_TEMPLATE_RE = re.compile(r"^\{\{\s*[A-Za-z0-9_.-]+\s*\}\}$")
_URL_IN_TEXT_RE = re.compile(
    r"(?:https?|postgres(?:ql)?|rediss?|mysql|mariadb|mssql|sqlserver)://[^\s'\"<>]+",
    re.IGNORECASE,
)
_MALFORMED_USERINFO_RE = re.compile(r"(://)([^/\s?#]+)@")


def is_pure_template(value: str) -> bool:
    """True only when the entire string is a single {{variable}} placeholder."""
    return bool(_PURE_TEMPLATE_RE.match(value.strip()))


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
            redacted[key] = [redact_json_value(item) for item in value]
        elif isinstance(value, tuple):
            redacted[key] = tuple(redact_json_value(item) for item in value)
        else:
            redacted[key] = value
    return redacted


def redact_secrets_in_text(
    text: str,
    secrets: Iterable[str],
    *,
    case_insensitive: bool = False,
) -> str:
    """Replace any known secret values inside a string with [REDACTED]."""
    if not text:
        return text
    result = text
    # Sort longest first so shorter substrings do not partially corrupt longer secrets.
    ordered = sorted({s for s in secrets if s}, key=len, reverse=True)
    if case_insensitive:
        for secret in ordered:
            result = re.sub(
                re.escape(secret), lambda _: REDACTED_VALUE, result, flags=re.IGNORECASE
            )
        return result
    for secret in ordered:
        result = result.replace(secret, REDACTED_VALUE)
    return result


def _redact_malformed_url(url: str) -> str:
    """Fallback regex redaction when urlsplit raises ValueError on malformed URLs."""

    def _replace_userinfo(match: re.Match[str]) -> str:
        userinfo = match.group(2)
        if userinfo in {REDACTED_VALUE, "REDACTED"} or is_pure_template(userinfo):
            return match.group(0)
        return f"{match.group(1)}{REDACTED_VALUE}@"

    redacted = _MALFORMED_USERINFO_RE.sub(_replace_userinfo, url, count=1)
    if "?" not in redacted:
        return redacted
    base, query_and_frag = redacted.split("?", 1)
    if "#" in query_and_frag:
        query_part, frag_part = query_and_frag.split("#", 1)
        frag_suffix = f"#{frag_part}"
    else:
        query_part = query_and_frag
        frag_suffix = ""
    if not query_part:
        return redacted

    redacted_segments: list[str] = []
    for segment in query_part.split("&"):
        if "=" in segment:
            k, v = segment.split("=", 1)
            decoded_k = unquote_plus(k)
            if (
                (is_sensitive_key(k) or is_sensitive_key(decoded_k))
                and v
                and not is_pure_template(v)
            ):
                redacted_segments.append(f"{k}={REDACTED_VALUE}")
            else:
                redacted_segments.append(segment)
        else:
            redacted_segments.append(segment)
    return f"{base}?{'&'.join(redacted_segments)}{frag_suffix}"


def redact_url_query(url: str) -> str:
    """Redact URL userinfo and sensitive query parameters while preserving {{templates}}."""
    if not url:
        return url
    try:
        parts = urlsplit(url)
    except ValueError:
        return _redact_malformed_url(url)

    netloc = parts.netloc
    netloc_changed = False
    if "@" in netloc:
        userinfo, hostport = netloc.rsplit("@", 1)
        if (
            userinfo
            and userinfo not in {REDACTED_VALUE, "REDACTED"}
            and not is_pure_template(userinfo)
        ):
            # RFC 3986 forbids unencoded '['/']' in userinfo; Python's urlsplit raises
            # ValueError if brackets appear in netloc outside an IPv6 literal.
            netloc = f"REDACTED@{hostport}"
            netloc_changed = True

    query = parts.query
    query_changed = False
    if query:
        pairs = parse_qsl(query, keep_blank_values=True)
        redacted_pairs: list[tuple[str, str]] = []
        for k, v in pairs:
            if is_sensitive_key(k) and v and not is_pure_template(v):
                redacted_pairs.append((k, REDACTED_VALUE))
                query_changed = True
            else:
                redacted_pairs.append((k, v))
        if query_changed:
            query = urlencode(redacted_pairs, doseq=True, safe="{}")

    if not netloc_changed and not query_changed:
        return url
    return urlunsplit((parts.scheme, netloc, parts.path, query, parts.fragment))


def scrub_urls_in_text(text: str) -> str:
    """Find embedded URLs in text/errors and redact userinfo + sensitive query params."""
    if not text or "://" not in text:
        return text

    def _replace(match: re.Match[str]) -> str:
        raw = match.group(0)
        suffix = ""
        while raw:
            last = raw[-1]
            if (
                last in ".,;:)`"
                or (last == "]" and raw.count("]") > raw.count("["))
                or (last == "}" and raw.count("}") > raw.count("{"))
            ):
                suffix = last + suffix
                raw = raw[:-1]
            else:
                break
        return redact_url_query(raw) + suffix

    return _URL_IN_TEXT_RE.sub(_replace, text)


def redact_secrets_in_structure(
    value: Any,
    secrets: Iterable[str],
    *,
    case_insensitive: bool = False,
) -> Any:
    """Recursively scrub secrets and embedded URL credentials from structured payloads."""
    secret_list = [s for s in secrets if s]
    if isinstance(value, str):
        scrubbed = redact_secrets_in_text(value, secret_list, case_insensitive=case_insensitive)
        return scrub_urls_in_text(scrubbed)
    if isinstance(value, dict):
        return {
            (
                scrub_urls_in_text(
                    redact_secrets_in_text(k, secret_list, case_insensitive=case_insensitive)
                )
                if isinstance(k, str)
                else k
            ): redact_secrets_in_structure(v, secret_list, case_insensitive=case_insensitive)
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [
            redact_secrets_in_structure(item, secret_list, case_insensitive=case_insensitive)
            for item in value
        ]
    if isinstance(value, tuple):
        return tuple(
            redact_secrets_in_structure(item, secret_list, case_insensitive=case_insensitive)
            for item in value
        )
    return value


def redact_json_value(value: Any) -> Any:
    """Recursively redact sensitive keys in parsed JSON objects or arrays."""
    if isinstance(value, dict):
        return redact_mapping(value)
    if isinstance(value, list):
        return [redact_json_value(item) for item in value]
    if isinstance(value, tuple):
        return tuple(redact_json_value(item) for item in value)
    return value


def redact_json_secrets(value: Any, secrets: Iterable[str]) -> Any:
    """Redact sensitive keys AND known secret strings in parsed JSON before serialization."""
    secret_list = [s for s in secrets if s]
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for k, v in value.items():
            redacted_key = redact_secrets_in_text(k, secret_list) if isinstance(k, str) else k
            if is_sensitive_key(str(k)):
                out[redacted_key] = REDACTED_VALUE
            else:
                out[redacted_key] = redact_json_secrets(v, secret_list)
        return out
    if isinstance(value, list):
        return [redact_json_secrets(item, secret_list) for item in value]
    if isinstance(value, str):
        return redact_secrets_in_text(value, secret_list)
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
