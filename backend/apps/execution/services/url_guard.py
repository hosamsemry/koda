"""URL scheme validation, Docker localhost rewrite, and optional SSRF IP guard."""

from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlparse, urlunparse

import httpx
from rest_framework import status

from apps.core.exceptions import DomainError
from apps.core.services.settings_compat import get_compat_setting

ALLOWED_SCHEMES = frozenset({"http", "https"})
LOCALHOST_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


class UrlSafetyError(DomainError):
    status_code = status.HTTP_400_BAD_REQUEST
    code = "unsafe_url"


def _is_blocked_ip(ip_str: str) -> bool:
    ip = ipaddress.ip_address(ip_str)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return (
        not ip.is_global
        or ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


class UrlSafetyService:
    """Validates target URLs before execution and across redirects."""

    @staticmethod
    def validate_and_prepare(
        raw_url: str,
        *,
        block_private_ips: bool | None = None,
        rewrite_localhost_for_docker: bool | None = None,
    ) -> str:
        url = (raw_url or "").strip()
        if not url:
            raise UrlSafetyError("Request URL cannot be empty.", code="invalid_url")

        try:
            parsed = urlparse(url)
        except ValueError as exc:
            raise UrlSafetyError("Malformed request URL.", code="invalid_url") from exc
        scheme = (parsed.scheme or "").lower()
        if scheme not in ALLOWED_SCHEMES:
            raise UrlSafetyError(
                f"Unsupported URL scheme '{scheme or 'missing'}'. Only http and https are allowed.",
                code="unsupported_scheme",
            )

        hostname = parsed.hostname
        if not hostname:
            raise UrlSafetyError("Request URL must include a valid hostname.", code="invalid_url")

        try:
            port = parsed.port
        except ValueError as exc:
            raise UrlSafetyError(
                "Request URL contains an invalid port number (check unresolved {{variables}}).",
                code="invalid_url",
            ) from exc

        try:
            httpx.URL(url)
        except httpx.InvalidURL as exc:
            raise UrlSafetyError(f"Malformed request URL: {exc}", code="invalid_url") from exc

        should_block = (
            bool(get_compat_setting("KODA_BLOCK_PRIVATE_IPS", "GETMAN_BLOCK_PRIVATE_IPS", False))
            if block_private_ips is None
            else block_private_ips
        )
        should_rewrite = (
            bool(
                get_compat_setting(
                    "KODA_REWRITE_LOCALHOST_FOR_DOCKER",
                    "GETMAN_REWRITE_LOCALHOST_FOR_DOCKER",
                    False,
                )
            )
            if rewrite_localhost_for_docker is None
            else rewrite_localhost_for_docker
        )

        if should_block:
            UrlSafetyService._assert_public_host(
                hostname, port or (443 if scheme == "https" else 80)
            )

        if should_rewrite and hostname.lower() in LOCALHOST_HOSTS:
            netloc = "host.docker.internal"
            if port:
                netloc = f"{netloc}:{port}"
            if parsed.username is not None or parsed.password is not None:
                auth = parsed.username or ""
                if parsed.password is not None:
                    auth = f"{auth}:{parsed.password}"
                netloc = f"{auth}@{netloc}"
            return urlunparse(parsed._replace(netloc=netloc))

        return url

    @staticmethod
    def _assert_public_host(hostname: str, port: int) -> None:
        resolve_public_addresses(hostname, port)


def private_ip_guard_enabled() -> bool:
    return bool(get_compat_setting("KODA_BLOCK_PRIVATE_IPS", "GETMAN_BLOCK_PRIVATE_IPS", False))


def resolve_public_addresses(hostname: str, port: int) -> list[str]:
    """Resolve a host and return its addresses, refusing if any of them is non-public.

    Callers that go on to open a connection must dial one of the returned addresses
    rather than resolving the name again, otherwise the answer can change in between.
    """
    # Literal IP addresses need no DNS.
    try:
        literal_blocked = _is_blocked_ip(hostname)
    except ValueError:
        literal_blocked = None
    if literal_blocked is True:
        raise UrlSafetyError(
            f"Target IP '{hostname}' is blocked by private-network SSRF policy.",
            code="ssrf_blocked",
        )
    if literal_blocked is False:
        return [hostname]

    lowered = hostname.lower()
    if lowered in {"localhost", "host.docker.internal"} or lowered.endswith(".local"):
        raise UrlSafetyError(
            f"Target host '{hostname}' is blocked by private-network SSRF policy.",
            code="ssrf_blocked",
        )

    try:
        addr_infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as exc:
        raise UrlSafetyError(
            f"Could not resolve hostname '{hostname}'.",
            code="dns_resolution_failed",
        ) from exc

    addresses: list[str] = []
    for _, _, _, _, sockaddr in addr_infos:
        resolved_ip = str(sockaddr[0])
        if _is_blocked_ip(resolved_ip):
            raise UrlSafetyError(
                f"Target host '{hostname}' resolves to blocked private IP '{resolved_ip}'.",
                code="ssrf_blocked",
            )
        if resolved_ip not in addresses:
            addresses.append(resolved_ip)
    if not addresses:
        raise UrlSafetyError(
            f"Could not resolve hostname '{hostname}'.",
            code="dns_resolution_failed",
        )
    return addresses
