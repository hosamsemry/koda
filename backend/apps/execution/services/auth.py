"""Authentication injection for outgoing HTTP requests and OAuth 2.0 token fetching."""

from __future__ import annotations

import base64
from dataclasses import dataclass, field
from typing import Any

import httpx
from rest_framework import status

from apps.core.exceptions import DomainError
from apps.execution.models import AuthType
from apps.execution.services.net import Deadline, build_guarded_transport
from apps.execution.services.url_guard import UrlSafetyService, private_ip_guard_enabled


@dataclass
class AuthInjectionResult:
    headers: dict[str, str] = field(default_factory=dict)
    query_params: list[tuple[str, str]] = field(default_factory=list)
    secrets: list[str] = field(default_factory=list)


class AuthInjectorService:
    """Computes outgoing headers/query parameters for the selected auth type."""

    @staticmethod
    def build_auth(auth_type: str, auth_config: dict[str, Any] | None) -> AuthInjectionResult:
        config = auth_config or {}
        result = AuthInjectionResult()

        if not auth_type or auth_type == AuthType.NONE:
            return result

        if auth_type == AuthType.BASIC:
            username = str(config.get("username", ""))
            password = str(config.get("password", ""))
            raw = f"{username}:{password}".encode()
            encoded = base64.b64encode(raw).decode("ascii")
            result.headers["Authorization"] = f"Basic {encoded}"
            if password:
                result.secrets.append(password)
            result.secrets.append(encoded)
            return result

        if auth_type == AuthType.BEARER:
            token = str(config.get("token", "")).strip()
            prefix = str(config.get("prefix", "Bearer")).strip() or "Bearer"
            if token:
                result.headers["Authorization"] = f"{prefix} {token}"
                result.secrets.append(token)
            return result

        if auth_type == AuthType.API_KEY:
            key = str(config.get("key", "")).strip()
            value = str(config.get("value", ""))
            add_to = str(config.get("add_to", "header")).strip().lower()
            if key and value:
                if add_to == "query":
                    result.query_params.append((key, value))
                else:
                    result.headers[key] = value
                result.secrets.append(value)
            return result

        if auth_type == AuthType.OAUTH2:
            access_token = str(config.get("access_token", "")).strip()
            prefix = str(config.get("header_prefix", "Bearer")).strip() or "Bearer"
            if access_token:
                result.headers["Authorization"] = f"{prefix} {access_token}"
                result.secrets.append(access_token)
            return result

        raise DomainError(
            f"Unsupported auth_type '{auth_type}'.",
            code="unsupported_auth_type",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    @staticmethod
    def fetch_oauth2_client_credentials(
        *,
        token_url: str,
        client_id: str,
        client_secret: str,
        scope: str = "",
        audience: str = "",
        timeout_ms: int = 15_000,
        transport: httpx.BaseTransport | None = None,
    ) -> dict[str, Any]:
        """Fetch an OAuth 2.0 access token using the client_credentials grant."""
        safe_url = UrlSafetyService.validate_and_prepare(token_url)
        form_data: dict[str, str] = {
            "grant_type": "client_credentials",
            "client_id": client_id,
            "client_secret": client_secret,
        }
        if scope.strip():
            form_data["scope"] = scope.strip()
        if audience.strip():
            form_data["audience"] = audience.strip()

        timeout = httpx.Timeout(timeout_ms / 1000.0)
        max_token_bytes = 256 * 1024
        deadline = Deadline(timeout_ms / 1000.0)
        if transport is None:
            transport = build_guarded_transport(
                deadline, pin_public_ips=private_ip_guard_enabled()
            )
        try:
            with httpx.Client(
                timeout=timeout, transport=transport, follow_redirects=False
            ) as client:
                with client.stream(
                    "POST",
                    safe_url,
                    data=form_data,
                    headers={"Accept": "application/json"},
                ) as response:
                    status_code = response.status_code
                    chunks: list[bytes] = []
                    total = 0
                    for chunk in response.iter_bytes():
                        if deadline.expired():
                            raise httpx.ReadTimeout("Total request deadline exceeded.")
                        total += len(chunk)
                        if total > max_token_bytes:
                            raise DomainError(
                                "OAuth 2.0 token endpoint response exceeded maximum allowed size.",
                                code="oauth2_response_too_large",
                                status_code=status.HTTP_502_BAD_GATEWAY,
                            )
                        chunks.append(chunk)
                    encoding = response.encoding or "utf-8"
                    raw_body = b"".join(chunks).decode(encoding, errors="replace")
        except DomainError:
            raise
        except httpx.TimeoutException as exc:
            raise DomainError(
                "OAuth 2.0 token request timed out.",
                code="oauth2_timeout",
                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            ) from exc
        except httpx.HTTPError as exc:
            raise DomainError(
                f"OAuth 2.0 token request failed: {exc}",
                code="oauth2_network_error",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from exc

        try:
            import json as _json

            payload = _json.loads(raw_body)
        except ValueError as exc:
            raise DomainError(
                "OAuth 2.0 token endpoint returned non-JSON response "
                f"(HTTP {status_code}).",
                code="oauth2_invalid_response",
                status_code=status.HTTP_502_BAD_GATEWAY,
            ) from exc

        if not isinstance(payload, dict):
            raise DomainError(
                f"OAuth 2.0 token endpoint returned unexpected JSON payload (HTTP {status_code}).",
                code="oauth2_invalid_response",
                status_code=status.HTTP_502_BAD_GATEWAY,
            )

        if status_code >= 400 or "access_token" not in payload:
            err_msg = (
                payload.get("error_description") or payload.get("error") or "Token fetch failed"
            )
            raise DomainError(
                f"OAuth 2.0 token endpoint error ({status_code}): {err_msg}",
                code="oauth2_token_error",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        return {
            "access_token": payload["access_token"],
            "token_type": payload.get("token_type", "Bearer"),
            "expires_in": payload.get("expires_in"),
            "scope": payload.get("scope", scope),
        }
