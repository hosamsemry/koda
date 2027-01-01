"""Core HTTP request execution engine with streaming size caps, timing, and redacted history."""

from __future__ import annotations

import base64
import binascii
import json
import logging
import mimetypes
import re
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qsl, unquote, unquote_plus, urlencode, urlparse, urlsplit, urlunparse

import httpx
from rest_framework import status

from apps.collections.models import ApiRequest, Collection
from apps.collections.services.auth_crypto import (
    decrypt_auth_config,
    has_literal_secret,
    resolve_execution_auth_config_tracked,
)
from apps.core.exceptions import DomainError
from apps.core.services.crypto import (
    REDACTED_VALUE,
    is_sensitive_key,
    redact_json_secrets,
    redact_mapping,
    redact_secrets_in_structure,
    redact_secrets_in_text,
    redact_url_query,
    scrub_urls_in_text,
)
from apps.core.services.settings_compat import get_compat_setting
from apps.environments.models import Environment
from apps.environments.services.resolver import (
    VAR_PATTERN,
    VariableContext,
    VariableResolverService,
)
from apps.execution.models import AuthType, BodyType, HttpMethod, RequestHistory
from apps.execution.services.auth import AuthInjectorService
from apps.execution.services.net import (
    Deadline,
    build_client_transport,
    read_bounded_response_body,
)
from apps.execution.services.secret_hosts import (
    KIND_COLLECTION_AUTH,
    KIND_REQUEST_AUTH,
    KIND_VARIABLE,
    GuardedSecret,
    SecretHostPolicy,
    host_key,
)
from apps.execution.services.url_guard import UrlSafetyService, private_ip_guard_enabled
from apps.workspaces.models import Workspace

logger = logging.getLogger(__name__)

MAX_HISTORY_BODY_CHARS = 512 * 1024  # 512 KB stored preview in PostgreSQL
MAX_REDIRECTS = 10


def assert_no_secret_in_url_authority(
    raw_url: str,
    secret_keys: set[str],
    var_ctx: VariableContext | None = None,
) -> None:
    """Reject secret variable interpolation in URL scheme, userinfo, host, or port (CRIT-01)."""
    if not raw_url or not secret_keys or "{{" not in raw_url:
        return

    # Use an alphanumeric sentinel valid in RFC 3986 schemes/hosts and resolve only
    # non-secret variables first so e.g. `https:/{{slash}}{{secret}}.evil.com` cannot bypass.
    sentinel = f"kodasecret{uuid.uuid4().hex}"

    def _substitute_non_secrets(match: re.Match[str]) -> str:
        key = match.group(1)
        if key in secret_keys:
            return sentinel
        if var_ctx is not None and key in var_ctx.values:
            return var_ctx.values[key]
        return match.group(0)

    probe = VAR_PATTERN.sub(_substitute_non_secrets, raw_url).strip()
    if sentinel not in probe:
        return

    in_authority = False
    try:
        parts = urlsplit(probe)
    except ValueError:
        parts = None

    if parts is not None and (sentinel in parts.scheme or sentinel in parts.netloc):
        in_authority = True
    elif "://" in probe:
        scheme_part, rest = probe.split("://", 1)
        authority_part = re.split(r"[/?#]", rest, maxsplit=1)[0]
        if sentinel in scheme_part or sentinel in authority_part:
            in_authority = True
    else:
        candidate_probe = probe[2:] if probe.startswith("//") else probe
        head = re.split(r"[/?#]", candidate_probe, maxsplit=1)[0]
        if sentinel in head:
            in_authority = True

    if in_authority:
        raise DomainError(
            "Secret variables cannot be used in a URL scheme, hostname, port, or credentials.",
            code="secret_in_url_authority",
            status_code=status.HTTP_400_BAD_REQUEST,
        )


def scrub_domain_error(exc: DomainError, secrets: list[str]) -> DomainError:
    """Scrub secret values and embedded URL credentials from a DomainError before surfacing."""
    exc.message = scrub_urls_in_text(
        redact_secrets_in_text(exc.message, secrets, case_insensitive=True)
    )
    if exc.details is not None:
        exc.details = redact_secrets_in_structure(exc.details, secrets, case_insensitive=True)
    return exc


@dataclass
class KeyValueItem:
    key: str
    value: str = ""
    enabled: bool = True
    field_type: str = "text"
    filename: str = ""
    content_type: str = ""
    content_base64: str = ""


@dataclass
class BinaryBodyItem:
    filename: str = ""
    content_type: str = ""
    content_base64: str = ""


@dataclass
class ExecutionRequest:
    workspace: Workspace
    method: str
    url: str
    query_params: list[KeyValueItem] = field(default_factory=list)
    headers: list[KeyValueItem] = field(default_factory=list)
    body_type: str = BodyType.NONE
    body_raw: str = ""
    body_form: list[KeyValueItem] = field(default_factory=list)
    body_binary: BinaryBodyItem | None = None
    body_raw_content_type: str = "text/plain"
    auth_type: str = AuthType.NONE
    auth_config: dict[str, Any] = field(default_factory=dict)
    timeout_ms: int | None = None
    follow_redirects: bool = True
    verify_ssl: bool = True
    save_history: bool = True
    api_request: ApiRequest | None = None
    collection: Collection | None = None
    environment: Environment | None = None
    runtime_variables: dict[str, tuple[str, bool]] | None = None
    # True when auth_config was read from the saved request by the server (suite runs,
    # monitors) rather than supplied by the caller.
    auth_from_store: bool = False
    # Hosts the caller explicitly confirmed for stored secrets in this request.
    approved_secret_hosts: list[str] = field(default_factory=list)


@dataclass
class ExecutionResponse:
    history_id: str | None
    method: str
    url: str
    final_url: str
    status_code: int | None
    status_text: str
    response_headers: dict[str, str]
    response_body: str
    response_body_truncated: bool
    response_content_type: str
    is_json: bool
    response_size_bytes: int
    response_headers_size_bytes: int
    response_time_ms: int
    redirect_count: int
    is_error: bool
    error_message: str
    resolved_variables_count: int = 0
    unresolved_variables: list[str] = field(default_factory=list)
    assertion_results: list[dict[str, Any]] = field(default_factory=list)
    response_headers_list: list[dict[str, str]] = field(default_factory=list)


class RequestExecutionService:
    """Executes HTTP requests safely using httpx and persists redacted history."""

    @staticmethod
    def execute(
        req: ExecutionRequest,
        *,
        transport: httpx.BaseTransport | None = None,
    ) -> ExecutionResponse:
        method = req.method.upper()
        if method not in HttpMethod.values:
            raise DomainError(
                f"Unsupported HTTP method '{method}'.",
                code="invalid_method",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        # Validate workspace ownership for optional linked entities
        effective_collection = req.collection
        if req.api_request is not None:
            if req.api_request.collection.workspace_id != req.workspace.id:
                raise DomainError(
                    "Saved request does not belong to this workspace.",
                    code="cross_workspace_access",
                )
            effective_collection = req.api_request.collection
        if (
            effective_collection is not None
            and effective_collection.workspace_id != req.workspace.id
        ):
            raise DomainError(
                "Collection does not belong to this workspace.",
                code="cross_workspace_access",
            )
        if req.environment is not None and req.environment.workspace_id != req.workspace.id:
            raise DomainError(
                "Environment does not belong to this workspace.",
                code="cross_workspace_access",
            )

        # Resolve {{variables}} across Global -> Collection -> Environment -> Runtime
        var_ctx = VariableResolverService.build_context(
            workspace_id=str(req.workspace.id),
            collection_id=str(effective_collection.id) if effective_collection else None,
            environment_id=str(req.environment.id) if req.environment else None,
            runtime_overrides=req.runtime_variables,
        )

        # Block secret variable interpolation in URL scheme/authority before resolution
        assert_no_secret_in_url_authority(req.url, var_ctx.secret_keys, var_ctx=var_ctx)

        resolved_url_input = VariableResolverService.resolve_text(req.url, var_ctx)
        try:
            prepared_url = UrlSafetyService.validate_and_prepare(resolved_url_input)
        except DomainError as exc:
            raise scrub_domain_error(exc, list(var_ctx.secret_values)) from exc

        # Build headers from user-provided enabled items (case-insensitive dedupe, last wins)
        outgoing_headers: dict[str, str] = {}
        header_key_by_lower: dict[str, str] = {}
        for item in req.headers:
            if not item.enabled or not item.key.strip():
                continue
            clean_key = VariableResolverService.resolve_text(item.key.strip(), var_ctx)
            if clean_key:
                clean_val = VariableResolverService.resolve_text(item.value, var_ctx)
                lower = clean_key.lower()
                if lower in header_key_by_lower:
                    del outgoing_headers[header_key_by_lower[lower]]
                header_key_by_lower[lower] = clean_key
                outgoing_headers[clean_key] = clean_val

        # Build query params from enabled items
        extra_params: list[tuple[str, str]] = [
            (
                VariableResolverService.resolve_text(item.key.strip(), var_ctx),
                VariableResolverService.resolve_text(item.value, var_ctx),
            )
            for item in req.query_params
            if item.enabled and item.key.strip()
        ]

        # Decrypt stored masked auth placeholders for saved requests, inheriting collection
        # default auth when the request has auth_type == NONE and the collection defines one.
        effective_auth_type = req.auth_type
        guarded_secrets: list[GuardedSecret] = []
        if (
            effective_auth_type == AuthType.NONE
            and effective_collection is not None
            and effective_collection.default_auth_type != AuthType.NONE
        ):
            effective_auth_type = effective_collection.default_auth_type
            merged_auth_config = decrypt_auth_config(
                effective_collection.default_auth_config_encrypted
            )
            if has_literal_secret(merged_auth_config):
                guarded_secrets.append(
                    GuardedSecret(
                        kind=KIND_COLLECTION_AUTH,
                        name=effective_collection.name,
                        obj=effective_collection,
                        field="default_auth_allowed_hosts",
                    )
                )
        elif effective_auth_type != AuthType.NONE:
            merged_auth_config, used_stored_auth = resolve_execution_auth_config_tracked(
                req.auth_config,
                req.api_request.auth_config_encrypted if req.api_request else "",
            )
            if req.auth_from_store and req.api_request is not None:
                used_stored_auth = has_literal_secret(merged_auth_config)
            if used_stored_auth and req.api_request is not None:
                guarded_secrets.append(
                    GuardedSecret(
                        kind=KIND_REQUEST_AUTH,
                        name=req.api_request.name,
                        obj=req.api_request,
                        field="auth_allowed_hosts",
                    )
                )
        else:
            merged_auth_config = {}

        resolved_auth_config = (
            VariableResolverService.resolve_dict(merged_auth_config, var_ctx)
            if effective_auth_type != AuthType.NONE
            else {}
        )

        # Apply auth injection
        auth_result = AuthInjectorService.build_auth(effective_auth_type, resolved_auth_config)
        all_secrets = list(auth_result.secrets) + list(var_ctx.secret_values)
        # Respect explicit user-supplied auth headers (case-insensitive)
        existing_lower = {k.lower() for k in outgoing_headers}
        for auth_key, auth_val in auth_result.headers.items():
            if auth_key.lower() not in existing_lower:
                outgoing_headers[auth_key] = auth_val
        extra_params.extend(auth_result.query_params)

        if "accept-encoding" not in {k.lower() for k in outgoing_headers}:
            outgoing_headers["Accept-Encoding"] = "gzip, deflate"

        final_request_url = _merge_query_params(prepared_url, extra_params)

        # Only resolve templates inside the active body mode (LOW-01)
        resolved_body_raw = (
            VariableResolverService.resolve_text(req.body_raw, var_ctx)
            if req.body_type in (BodyType.JSON, BodyType.RAW)
            else ""
        )
        resolved_body_form = (
            [
                KeyValueItem(
                    key=VariableResolverService.resolve_text(item.key, var_ctx),
                    value=(
                        ""
                        if item.field_type == "file"
                        else VariableResolverService.resolve_text(item.value, var_ctx)
                    ),
                    enabled=item.enabled,
                    field_type=item.field_type,
                    filename=item.filename,
                    content_type=item.content_type,
                    content_base64=item.content_base64,
                )
                for item in req.body_form
                if item.enabled and item.key.strip()
            ]
            if req.body_type in (BodyType.URLENCODED, BodyType.FORM_DATA)
            else []
        )

        # Build body kwargs
        body_kwargs, body_snapshot = _build_request_body(
            body_type=req.body_type,
            body_raw=resolved_body_raw,
            body_form=resolved_body_form,
            body_binary=req.body_binary,
            raw_content_type=req.body_raw_content_type,
            headers=outgoing_headers,
        )

        # Validate outgoing headers are ASCII-encodable before httpx encodes them
        for hdr_name, hdr_val in outgoing_headers.items():
            try:
                hdr_name.encode("ascii")
            except UnicodeEncodeError as exc:
                raise scrub_domain_error(
                    DomainError(
                        "Request header names must contain only ASCII characters.",
                        code="invalid_header",
                        status_code=status.HTTP_400_BAD_REQUEST,
                    ),
                    all_secrets,
                ) from exc
            try:
                hdr_val.encode("ascii")
            except UnicodeEncodeError as exc:
                raise scrub_domain_error(
                    DomainError(
                        f"Request header '{hdr_name}' contains non-ASCII characters.",
                        code="invalid_header",
                        status_code=status.HTTP_400_BAD_REQUEST,
                    ),
                    all_secrets,
                ) from exc

        # Stored secrets (saved credentials, secret variables) only go to hosts that were
        # approved for them. Everything that can carry a variable is resolved by now.
        guarded_secrets.extend(
            GuardedSecret(kind=KIND_VARIABLE, name=key, obj=var, field="allowed_hosts")
            for key, var in var_ctx.used_secret_variables.items()
        )
        try:
            SecretHostPolicy.enforce(guarded_secrets, final_request_url, req.approved_secret_hosts)
        except DomainError as exc:
            raise scrub_domain_error(exc, all_secrets) from exc
        first_host = host_key(final_request_url)
        first_scheme = urlsplit(final_request_url).scheme.lower()

        # Resolve timeout and response-size bounds (honoring KODA_* with GETMAN_* fallback)
        default_timeout_ms = int(
            get_compat_setting(
                "KODA_DEFAULT_REQUEST_TIMEOUT_MS", "GETMAN_DEFAULT_REQUEST_TIMEOUT_MS", 30_000
            )
        )
        max_timeout_ms = int(
            get_compat_setting(
                "KODA_MAX_REQUEST_TIMEOUT_MS", "GETMAN_MAX_REQUEST_TIMEOUT_MS", 120_000
            )
        )
        requested_timeout_ms = (
            req.timeout_ms or req.workspace.default_timeout_ms or default_timeout_ms
        )
        effective_timeout_ms = max(1_000, min(requested_timeout_ms, max_timeout_ms))
        max_response_bytes = int(
            get_compat_setting(
                "KODA_MAX_RESPONSE_SIZE_BYTES",
                "GETMAN_MAX_RESPONSE_SIZE_BYTES",
                10 * 1024 * 1024,
            )
        )

        def _validate_redirect_request(httpx_req: httpx.Request) -> None:
            try:
                rewritten = UrlSafetyService.validate_and_prepare(str(httpx_req.url))
                if rewritten != str(httpx_req.url):
                    httpx_req.url = httpx.URL(rewritten)
                redirect_url = str(httpx_req.url)
                redirect_scheme = urlsplit(redirect_url).scheme.lower()
                # Block HTTPS -> HTTP downgrade while carrying stored secrets (MED-02)
                if (
                    guarded_secrets
                    and first_scheme == "https"
                    and redirect_scheme == "http"
                    and _request_carries_secret(httpx_req, all_secrets)
                ):
                    raise DomainError(
                        "Refused to follow an HTTPS-to-HTTP redirect while carrying "
                        "stored secrets.",
                        code="insecure_secret_redirect",
                        status_code=status.HTTP_409_CONFLICT,
                    )
                # A redirect must not carry stored secrets on to a host nobody approved.
                if (
                    guarded_secrets
                    and host_key(redirect_url) != first_host
                    and _request_carries_secret(httpx_req, all_secrets)
                ):
                    SecretHostPolicy.enforce(
                        guarded_secrets, redirect_url, req.approved_secret_hosts
                    )
            except DomainError as exc:
                raise scrub_domain_error(exc, all_secrets) from exc

        # One wall-clock budget for the whole exchange: connect, TLS, headers, body and
        # any redirects. httpx's own timeout only bounds each individual socket read.
        deadline = Deadline(effective_timeout_ms / 1000.0)
        if transport is None:
            transport = build_client_transport(
                deadline,
                verify_ssl=req.verify_ssl,
                pin_public_ips=private_ip_guard_enabled(),
            )

        started = time.perf_counter()
        status_code: int | None = None
        status_text = ""
        response_headers: dict[str, str] = {}
        response_headers_list: list[dict[str, str]] = []
        response_body = ""
        truncated = False
        content_type = ""
        response_size = 0
        headers_size = 0
        redirect_count = 0
        final_url = final_request_url
        is_error = False
        error_message = ""

        try:
            with httpx.Client(
                timeout=httpx.Timeout(effective_timeout_ms / 1000.0),
                follow_redirects=req.follow_redirects,
                max_redirects=MAX_REDIRECTS,
                verify=req.verify_ssl,
                transport=transport,
                event_hooks={"request": [_validate_redirect_request]},
            ) as client:
                with client.stream(
                    method=method,
                    url=final_request_url,
                    headers=outgoing_headers,
                    **body_kwargs,
                ) as resp:
                    status_code = resp.status_code
                    status_text = (resp.reason_phrase or "").replace("\x00", "\ufffd")[:120]
                    final_url = str(resp.url)
                    redirect_count = len(resp.history)
                    raw_header_pairs = list(resp.headers.multi_items())
                    response_headers_list = [
                        {"key": k, "value": v} for k, v in raw_header_pairs
                    ]
                    response_headers = {}
                    seen_header_keys: dict[str, str] = {}
                    for k, v in raw_header_pairs:
                        lower_k = k.lower()
                        if lower_k in seen_header_keys:
                            existing_key = seen_header_keys[lower_k]
                            sep = "\n" if lower_k == "set-cookie" else ", "
                            response_headers[existing_key] = f"{response_headers[existing_key]}{sep}{v}"
                        else:
                            seen_header_keys[lower_k] = k
                            response_headers[k] = v
                    content_type = (
                        (resp.headers.get("content-type", "") or "").replace("\x00", "\ufffd")[:255]
                    )
                    headers_size = sum(
                        len(k.encode("utf-8")) + len(v.encode("utf-8")) + 4
                        for k, v in raw_header_pairs
                    )

                    raw_bytes, truncated = read_bounded_response_body(
                        resp,
                        max_bytes=max_response_bytes,
                        deadline=deadline,
                    )
                    response_size = len(raw_bytes)
                    encoding = resp.encoding or "utf-8"
                    try:
                        decoded_body = raw_bytes.decode(encoding, errors="replace")
                    except LookupError:
                        decoded_body = raw_bytes.decode("utf-8", errors="replace")
                    response_body = decoded_body.replace("\x00", "\ufffd")

        except DomainError as exc:
            raise scrub_domain_error(exc, all_secrets) from exc
        except UnicodeEncodeError as exc:
            raise DomainError(
                "Request headers must contain only ASCII characters.",
                code="invalid_header",
                status_code=status.HTTP_400_BAD_REQUEST,
            ) from exc
        except httpx.InvalidURL as exc:
            sanitized = scrub_urls_in_text(
                redact_secrets_in_text(str(exc), all_secrets, case_insensitive=True)
            )
            raise DomainError(
                f"Invalid request URL: {sanitized}",
                code="invalid_url",
                status_code=status.HTTP_400_BAD_REQUEST,
            ) from exc
        except httpx.TimeoutException:
            is_error = True
            error_message = f"Request timed out after {effective_timeout_ms} ms."
        except httpx.TooManyRedirects:
            is_error = True
            error_message = f"Exceeded maximum redirect limit ({MAX_REDIRECTS})."
        except httpx.ConnectError as exc:
            is_error = True
            error_message = f"Connection failed: {exc}"
        except httpx.HTTPError as exc:
            is_error = True
            error_message = f"HTTP error: {exc}"

        elapsed_ms = max(0, int((time.perf_counter() - started) * 1000))
        is_json = _detect_json(content_type, response_body)

        history_id: str | None = None
        if req.save_history:
            history_entry = _persist_redacted_history(
                req=req,
                effective_auth_type=effective_auth_type,
                resolved_url=final_request_url,
                outgoing_headers=outgoing_headers,
                body_snapshot=body_snapshot,
                secrets=all_secrets,
                status_code=status_code,
                status_text=status_text,
                response_headers=response_headers,
                response_body=response_body,
                truncated=truncated,
                content_type=content_type,
                response_size=response_size,
                elapsed_ms=elapsed_ms,
                is_error=is_error,
                error_message=error_message,
            )
            history_id = str(history_entry.id)

        logger.info(
            "Executed HTTP request",
            extra={
                "workspace_id": str(req.workspace.id),
                "method": method,
                "status_code": status_code,
                "response_time_ms": elapsed_ms,
                "is_error": is_error,
            },
        )

        scrubbed_error = scrub_urls_in_text(
            redact_secrets_in_text(error_message, all_secrets, case_insensitive=True)
        )
        return ExecutionResponse(
            history_id=history_id,
            method=method,
            url=_redact_url_for_storage(final_request_url, all_secrets),
            final_url=_redact_url_for_storage(final_url, all_secrets),
            status_code=status_code,
            status_text=status_text,
            response_headers=response_headers,
            response_headers_list=response_headers_list,
            response_body=response_body,
            response_body_truncated=truncated,
            response_content_type=content_type,
            is_json=is_json,
            response_size_bytes=response_size,
            response_headers_size_bytes=headers_size,
            response_time_ms=elapsed_ms,
            redirect_count=redirect_count,
            is_error=is_error,
            error_message=scrubbed_error,
            resolved_variables_count=var_ctx.resolved_count,
            unresolved_variables=sorted(var_ctx.unresolved),
        )


def _iter_json_strings(value: Any) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for k, v in value.items():
            if isinstance(k, str):
                yield k
            yield from _iter_json_strings(v)
    elif isinstance(value, list):
        for item in value:
            yield from _iter_json_strings(item)


def _request_carries_secret(httpx_req: httpx.Request, secrets: list[str]) -> bool:
    """Whether an outgoing (redirected) request still contains any known secret value.

    Checks raw, URL-decoded (`unquote_plus`), and JSON-decoded forms so percent-encoded
    or JSON-escaped secrets cannot slip past cross-host redirect protection (HIGH-03).
    """
    values = [s for s in secrets if s]
    if not values:
        return False
    raw_url = str(httpx_req.url)
    haystacks = [
        raw_url,
        unquote_plus(raw_url),
        *httpx_req.headers.keys(),
        *httpx_req.headers.values(),
    ]
    try:
        body_text = httpx_req.content.decode("utf-8", errors="replace")
    except httpx.RequestNotRead:
        return True  # streamed body we cannot inspect: assume it does
    if body_text:
        haystacks.append(body_text)
        haystacks.append(unquote_plus(body_text))
        stripped = body_text.strip()
        if stripped and stripped[0] in '{["':
            try:
                parsed = json.loads(stripped)
            except ValueError:
                parsed = None
            if parsed is not None:
                haystacks.extend(_iter_json_strings(parsed))
    return any(secret in text for secret in values for text in haystacks)


def _merge_query_params(url: str, extra_params: list[tuple[str, str]]) -> str:
    if not extra_params:
        return url
    parsed = urlparse(url)
    existing = parse_qsl(parsed.query, keep_blank_values=True)
    merged = existing + extra_params
    return urlunparse(parsed._replace(query=urlencode(merged, doseq=True)))


def _max_request_file_size_bytes() -> int:
    return max(
        1,
        int(
            get_compat_setting(
                "KODA_MAX_REQUEST_FILE_SIZE_BYTES",
                "GETMAN_MAX_REQUEST_FILE_SIZE_BYTES",
                10 * 1024 * 1024,
            )
        ),
    )


def _sanitize_upload_filename(filename: str) -> str:
    # Strip directory components (both POSIX and Windows separators) and control/quote characters
    base = re.split(r"[\\/]", filename or "")[-1]
    cleaned = re.sub(r'[\r\n\x00"]', "", base).strip()[:255]
    return cleaned or "file"


def _sanitize_content_type(content_type: str, filename: str = "") -> str:
    cleaned = re.sub(r"[\r\n\x00]", "", content_type or "").strip()[:255]
    if cleaned:
        return cleaned
    guessed, _ = mimetypes.guess_type(filename)
    return guessed or "application/octet-stream"


def _decode_file_base64(content_base64: str, *, max_bytes: int, label: str) -> bytes:
    cleaned = "".join((content_base64 or "").split())
    if not cleaned:
        return b""
    estimated_bytes = (len(cleaned) * 3) // 4
    if estimated_bytes > max_bytes + 4:
        raise DomainError(
            f"{label} exceeds the maximum allowed upload size ({max_bytes // (1024 * 1024)} MB).",
            code="file_too_large",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    try:
        raw = base64.b64decode(cleaned, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise DomainError(
            f"{label} contains invalid base64 file content.",
            code="invalid_file_body",
            status_code=status.HTTP_400_BAD_REQUEST,
        ) from exc
    if len(raw) > max_bytes:
        raise DomainError(
            f"{label} exceeds the maximum allowed upload size ({max_bytes // (1024 * 1024)} MB).",
            code="file_too_large",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return raw


def _build_request_body(
    *,
    body_type: str,
    body_raw: str,
    body_form: list[KeyValueItem],
    body_binary: BinaryBodyItem | None = None,
    raw_content_type: str,
    headers: dict[str, str],
) -> tuple[dict[str, Any], str]:
    existing_lower = {k.lower() for k in headers}

    if body_type == BodyType.NONE:
        return {}, ""

    if body_type == BodyType.JSON:
        if body_raw.strip():
            try:
                parsed = json.loads(body_raw)
            except json.JSONDecodeError as exc:
                raise DomainError(
                    f"Invalid JSON request body: {exc.msg} (line {exc.lineno}, col {exc.colno}).",
                    code="invalid_json_body",
                    status_code=status.HTTP_400_BAD_REQUEST,
                ) from exc
            if "content-type" not in existing_lower:
                headers["Content-Type"] = "application/json"
            serialized = json.dumps(parsed)
            return {"content": serialized.encode("utf-8")}, body_raw
        return {}, ""

    if body_type == BodyType.URLENCODED:
        pairs = [
            (item.key.strip(), item.value)
            for item in body_form
            if item.enabled and item.key.strip() and item.field_type != "file"
        ]
        if "content-type" not in existing_lower:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        encoded_body = urlencode(pairs, doseq=True)
        return {"content": encoded_body.encode("utf-8")}, encoded_body

    if body_type == BodyType.FORM_DATA:
        # httpx sends multipart/form-data when `files` is provided as (None, value) or (filename, bytes, mime) tuples
        max_file_bytes = _max_request_file_size_bytes()
        total_file_bytes = 0
        multipart_fields: list[tuple[str, Any]] = []
        snapshot_items: list[dict[str, Any]] = []
        for item in body_form:
            key = item.key.strip()
            if not item.enabled or not key:
                continue
            if item.field_type == "file":
                if not item.filename and not item.content_base64:
                    continue
                raw_bytes = _decode_file_base64(
                    item.content_base64,
                    max_bytes=max_file_bytes,
                    label=f"Form field '{key}'",
                )
                total_file_bytes += len(raw_bytes)
                if total_file_bytes > max_file_bytes:
                    raise DomainError(
                        f"Combined file uploads exceed the maximum allowed size "
                        f"({max_file_bytes // (1024 * 1024)} MB).",
                        code="file_too_large",
                        status_code=status.HTTP_400_BAD_REQUEST,
                    )
                safe_name = _sanitize_upload_filename(item.filename)
                mime_type = _sanitize_content_type(item.content_type, safe_name)
                multipart_fields.append((key, (safe_name, raw_bytes, mime_type)))
                snapshot_items.append(
                    {
                        "key": key,
                        "type": "file",
                        "filename": safe_name,
                        "content_type": mime_type,
                        "size_bytes": len(raw_bytes),
                    }
                )
            else:
                multipart_fields.append((key, (None, item.value)))
                snapshot_items.append({"key": key, "value": item.value})

        if not multipart_fields:
            return {}, ""
        # Remove manual multipart Content-Type without boundary so httpx generates a valid boundary
        for existing_key in list(headers.keys()):
            if (
                existing_key.lower() == "content-type"
                and "boundary=" not in headers[existing_key].lower()
            ):
                del headers[existing_key]
        snapshot = json.dumps(snapshot_items, indent=2)
        return {"files": multipart_fields}, snapshot

    if body_type == BodyType.RAW:
        if "content-type" not in existing_lower and raw_content_type:
            headers["Content-Type"] = raw_content_type
        return {"content": body_raw.encode("utf-8")}, body_raw

    if body_type == BodyType.BINARY:
        if body_binary is None or (not body_binary.filename and not body_binary.content_base64):
            return {}, ""
        max_file_bytes = _max_request_file_size_bytes()
        raw_bytes = _decode_file_base64(
            body_binary.content_base64,
            max_bytes=max_file_bytes,
            label="Binary request body",
        )
        safe_name = _sanitize_upload_filename(body_binary.filename)
        mime_type = _sanitize_content_type(body_binary.content_type, safe_name)
        if "content-type" not in existing_lower:
            headers["Content-Type"] = mime_type
        snapshot = json.dumps(
            {
                "filename": safe_name,
                "content_type": mime_type,
                "size_bytes": len(raw_bytes),
            },
            indent=2,
        )
        return {"content": raw_bytes}, snapshot

    raise DomainError(
        f"Unsupported body_type '{body_type}'.",
        code="invalid_body_type",
        status_code=status.HTTP_400_BAD_REQUEST,
    )


def _detect_json(content_type: str, body: str) -> bool:
    if "json" in content_type.lower():
        return True
    stripped = body.strip()
    if not stripped or stripped[0] not in "{[":
        return False
    try:
        json.loads(stripped)
        return True
    except ValueError:
        return False


def _sanitize_null_bytes(value: Any) -> Any:
    """Recursively replace NUL bytes with U+FFFD so PostgreSQL text/JSONB inserts never fail."""
    if isinstance(value, str):
        return value.replace("\x00", "\ufffd")
    if isinstance(value, dict):
        return {_sanitize_null_bytes(k): _sanitize_null_bytes(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_sanitize_null_bytes(item) for item in value]
    if isinstance(value, tuple):
        return tuple(_sanitize_null_bytes(item) for item in value)
    return value


def _persist_redacted_history(
    *,
    req: ExecutionRequest,
    effective_auth_type: str,
    resolved_url: str,
    outgoing_headers: dict[str, str],
    body_snapshot: str,
    secrets: list[str],
    status_code: int | None,
    status_text: str,
    response_headers: dict[str, str],
    response_body: str,
    truncated: bool,
    content_type: str,
    response_size: int,
    elapsed_ms: int,
    is_error: bool,
    error_message: str,
) -> RequestHistory:
    redacted_headers = _sanitize_null_bytes(
        {
            redact_secrets_in_text(str(k), secrets): (
                v if v == REDACTED_VALUE else redact_secrets_in_text(str(v), secrets)
            )
            for k, v in redact_mapping(outgoing_headers).items()
        }
    )
    redacted_url = _sanitize_null_bytes(_redact_url_for_storage(resolved_url, secrets))
    redacted_params = _sanitize_null_bytes(
        [
            {
                "key": redact_secrets_in_text(item.key, secrets),
                "value": REDACTED_VALUE
                if is_sensitive_key(item.key)
                else redact_secrets_in_text(item.value, secrets),
                "enabled": item.enabled,
            }
            for item in req.query_params
        ]
    )
    redacted_body = _redact_body_snapshot(
        body_type=req.body_type,
        body_snapshot=body_snapshot,
        secrets=secrets,
    ).replace("\x00", "\ufffd")[:MAX_HISTORY_BODY_CHARS]

    stored_response_body = response_body.replace("\x00", "\ufffd")
    stored_truncated = truncated
    if len(stored_response_body) > MAX_HISTORY_BODY_CHARS:
        stored_response_body = stored_response_body[:MAX_HISTORY_BODY_CHARS]
        stored_truncated = True

    redacted_response_headers = _sanitize_null_bytes(
        {
            redact_secrets_in_text(str(k), secrets): (
                v if v == REDACTED_VALUE else redact_secrets_in_text(str(v), secrets)
            )
            for k, v in redact_mapping(response_headers).items()
        }
    )
    redacted_error_message = scrub_urls_in_text(
        redact_secrets_in_text(error_message, secrets, case_insensitive=True)
    ).replace("\x00", "\ufffd")

    return RequestHistory.objects.create(
        workspace=req.workspace,
        api_request=req.api_request,
        environment=req.environment,
        method=req.method.upper(),
        url=redacted_url,
        query_params=redacted_params,
        request_headers=redacted_headers,
        body_type=req.body_type,
        request_body=redacted_body,
        auth_type=effective_auth_type,
        status_code=status_code,
        status_text=status_text[:120],
        response_headers=redacted_response_headers,
        response_body=stored_response_body,
        response_body_truncated=stored_truncated,
        response_content_type=content_type[:255],
        response_size_bytes=response_size,
        response_time_ms=elapsed_ms,
        is_error=is_error,
        error_message=redacted_error_message,
    )


def _redact_url_for_storage(url: str, secrets: list[str]) -> str:
    """Redact userinfo, sensitive query params, and percent-encoded secret values in URLs."""
    if not url:
        return url
    cleaned = redact_url_query(url)
    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return redact_secrets_in_text(cleaned, secrets)

    # Decode query keys and values before secret matching so percent-encoded secrets are caught (HIGH-03)
    new_query = parsed.query
    if parsed.query:
        pairs = parse_qsl(parsed.query, keep_blank_values=True)
        redacted_pairs = [
            (
                redact_secrets_in_text(k, secrets),
                REDACTED_VALUE
                if is_sensitive_key(k)
                else redact_secrets_in_text(v, secrets),
            )
            for k, v in pairs
        ]
        new_query = urlencode(redacted_pairs, doseq=True)

    # Also catch secrets placed in path or fragment (raw or percent-encoded)
    new_path = parsed.path
    if new_path and secrets:
        decoded_path = unquote(new_path)
        scrubbed_path = redact_secrets_in_text(decoded_path, secrets)
        if scrubbed_path != decoded_path:
            new_path = scrubbed_path
    new_fragment = parsed.fragment
    if new_fragment and secrets:
        decoded_frag = unquote(new_fragment)
        scrubbed_frag = redact_secrets_in_text(decoded_frag, secrets)
        if scrubbed_frag != decoded_frag:
            new_fragment = scrubbed_frag

    rebuilt = urlunparse(parsed._replace(path=new_path, query=new_query, fragment=new_fragment))
    return redact_secrets_in_text(rebuilt, secrets)


def _redact_url_query(url: str) -> str:
    return _redact_url_for_storage(url, [])


def _redact_body_snapshot(*, body_type: str, body_snapshot: str, secrets: list[str]) -> str:
    if not body_snapshot:
        return ""

    if body_type == BodyType.JSON:
        try:
            parsed = json.loads(body_snapshot)
            if isinstance(parsed, (dict, list, str)):
                cleaned = json.dumps(redact_json_secrets(parsed, secrets), indent=2)
                return redact_secrets_in_text(cleaned, secrets)
        except ValueError:
            pass

    if body_type == BodyType.URLENCODED:
        pairs = parse_qsl(body_snapshot, keep_blank_values=True)
        redacted_pairs = [
            (
                redact_secrets_in_text(k, secrets),
                REDACTED_VALUE if is_sensitive_key(k) else redact_secrets_in_text(v, secrets),
            )
            for k, v in pairs
        ]
        return urlencode(redacted_pairs, doseq=True)

    if body_type == BodyType.FORM_DATA:
        try:
            items = json.loads(body_snapshot)
            if isinstance(items, list):
                redacted_items: list[dict[str, Any]] = []
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    key_str = str(item.get("key", ""))
                    safe_key = redact_secrets_in_text(key_str, secrets)
                    if item.get("type") == "file":
                        redacted_items.append(
                            {
                                "key": safe_key,
                                "type": "file",
                                "filename": redact_secrets_in_text(
                                    str(item.get("filename", "")), secrets
                                ),
                                "content_type": str(item.get("content_type", "")),
                                "size_bytes": int(item.get("size_bytes", 0)),
                            }
                        )
                    else:
                        redacted_items.append(
                            {
                                "key": safe_key,
                                "value": (
                                    REDACTED_VALUE
                                    if is_sensitive_key(key_str)
                                    else redact_secrets_in_text(str(item.get("value", "")), secrets)
                                ),
                            }
                        )
                return json.dumps(redacted_items, indent=2)
        except ValueError:
            pass

    return redact_secrets_in_text(body_snapshot, secrets)
