"""Deadline-aware, IP-pinning network layer for outgoing HTTP requests.

httpx timeouts are per socket operation, so a server that trickles one byte at a time
never trips them. The backend here sits under httpx/httpcore and clamps every connect,
TLS handshake, read, and write to one shared wall-clock deadline for the whole exchange
(redirects included).

When the private-network guard is on, the same backend resolves the hostname itself,
checks every address, and connects to the address it checked. That closes the gap where
a hostname resolves to a public IP at validation time and a private one at connect time.
"""

from __future__ import annotations

import ssl
import time
import typing
import urllib.request
import zlib
from urllib.parse import urlsplit

try:
    from compression import zstd as _stdlib_zstd
except ImportError:  # pragma: no cover - Python < 3.14
    _stdlib_zstd = None

import httpcore
import httpx
from rest_framework import status

from apps.core.exceptions import DomainError
from apps.execution.services.url_guard import resolve_public_addresses


class Deadline:
    """A single wall-clock budget shared by every socket operation of one execution."""

    def __init__(self, seconds: float) -> None:
        self.seconds = seconds
        self._expires_at = time.monotonic() + seconds

    def remaining(self) -> float:
        return self._expires_at - time.monotonic()

    def expired(self) -> bool:
        return self.remaining() <= 0

    def clamp(self, timeout: float | None, exc_type: type[Exception]) -> float:
        remaining = self.remaining()
        if remaining <= 0:
            raise exc_type(f"Total request deadline of {self.seconds:g}s exceeded.")
        if timeout is None:
            return remaining
        return min(timeout, remaining)


class _DeadlineStream(httpcore.NetworkStream):
    def __init__(self, stream: httpcore.NetworkStream, deadline: Deadline) -> None:
        self._stream = stream
        self._deadline = deadline

    def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        return self._stream.read(
            max_bytes, timeout=self._deadline.clamp(timeout, httpcore.ReadTimeout)
        )

    def write(self, buffer: bytes, timeout: float | None = None) -> None:
        self._stream.write(buffer, timeout=self._deadline.clamp(timeout, httpcore.WriteTimeout))

    def close(self) -> None:
        self._stream.close()

    def start_tls(
        self,
        ssl_context: ssl.SSLContext,
        server_hostname: str | None = None,
        timeout: float | None = None,
    ) -> httpcore.NetworkStream:
        inner = self._stream.start_tls(
            ssl_context,
            server_hostname=server_hostname,
            timeout=self._deadline.clamp(timeout, httpcore.ConnectTimeout),
        )
        return _DeadlineStream(inner, self._deadline)

    def get_extra_info(self, info: str) -> typing.Any:
        return self._stream.get_extra_info(info)


class GuardedNetworkBackend(httpcore.NetworkBackend):
    """Wraps the default sync backend with a total deadline and optional IP pinning."""

    def __init__(
        self,
        deadline: Deadline,
        *,
        pin_public_ips: bool = False,
        inner: httpcore.NetworkBackend | None = None,
    ) -> None:
        self._deadline = deadline
        self._pin_public_ips = pin_public_ips
        self._inner = inner or httpcore.SyncBackend()

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: typing.Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.NetworkStream:
        # TLS server name and the Host header come from the request URL, not from the
        # address dialled here, so connecting by IP is invisible to the remote server.
        targets = resolve_public_addresses(host, port) if self._pin_public_ips else [host]

        last_error: Exception | None = None
        for target in targets:
            try:
                stream = self._inner.connect_tcp(
                    target,
                    port,
                    timeout=self._deadline.clamp(timeout, httpcore.ConnectTimeout),
                    local_address=local_address,
                    socket_options=socket_options,
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout) as exc:
                last_error = exc
                continue
            return _DeadlineStream(stream, self._deadline)

        assert last_error is not None
        raise last_error

    def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: typing.Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.NetworkStream:
        raise httpcore.ConnectError("Unix domain sockets are not supported.")

    def sleep(self, seconds: float) -> None:
        self._inner.sleep(seconds)


def environment_proxies_configured() -> bool:
    """True when any actual HTTP/HTTPS proxy (excluding NO_PROXY) is configured in env/OS."""
    try:
        raw_proxies = urllib.request.getproxies()
    except Exception:
        return False

    # `urllib.request.getproxies()` places NO_PROXY under key "no", which is not a proxy.
    proxies = {k.lower(): v for k, v in raw_proxies.items() if k.lower() != "no" and v}
    return any(scheme in proxies for scheme in ("http", "https", "all"))


def resolve_proxy_for_url(url: str) -> str | None:
    """Return the active env/OS proxy URL for `url`, or None when direct/bypassed."""
    try:
        raw_proxies = urllib.request.getproxies()
    except Exception:
        return None

    # `urllib.request.getproxies()` places NO_PROXY under key "no", which is not a proxy.
    proxies = {k.lower(): v for k, v in raw_proxies.items() if k.lower() != "no" and v}
    if not any(scheme in proxies for scheme in ("http", "https", "all")):
        return None

    try:
        parsed = urlsplit(url)
    except ValueError:
        return None

    scheme = (parsed.scheme or "").lower()
    hostname = parsed.hostname or ""
    try:
        port = parsed.port
    except ValueError:
        port = None

    if hostname:
        if port:
            host_port = f"[{hostname}]:{port}" if ":" in hostname else f"{hostname}:{port}"
        else:
            host_port = hostname
        try:
            if urllib.request.proxy_bypass(hostname) or urllib.request.proxy_bypass(host_port):
                return None
        except Exception:
            pass

    proxy_url = proxies.get(scheme) or proxies.get("all")
    if not proxy_url:
        return None
    proxy_url = proxy_url.strip()
    if "://" not in proxy_url:
        proxy_url = f"http://{proxy_url}"
    return proxy_url


def proxy_applies_to_url(url: str | None = None) -> bool:
    """True when httpx would route `url` through an active env/OS proxy."""
    if not environment_proxies_configured():
        return False
    if url is None:
        return True
    return resolve_proxy_for_url(url) is not None


def _create_guarded_transport(
    deadline: Deadline,
    *,
    verify_ssl: bool = True,
    pin_public_ips: bool = False,
) -> httpx.HTTPTransport:
    transport = httpx.HTTPTransport(verify=verify_ssl, retries=0)
    limits = httpx.Limits(max_connections=10, max_keepalive_connections=0)
    # httpx exposes no public hook for the network backend; swapping the pool is the
    # established way to supply one.
    transport._pool = httpcore.ConnectionPool(  # noqa: SLF001
        ssl_context=httpx.create_ssl_context(verify=verify_ssl),
        max_connections=limits.max_connections,
        max_keepalive_connections=limits.max_keepalive_connections,
        http1=True,
        http2=False,
        retries=0,
        network_backend=GuardedNetworkBackend(deadline, pin_public_ips=pin_public_ips),
    )
    return transport


class ProxyAwareGuardedTransport(httpx.BaseTransport):
    """Per-hop transport that routes proxied hops via proxy transports and direct hops via GuardedNetworkBackend.

    Prevents redirects from a proxied hop to a non-proxied scheme or NO_PROXY host from
    dropping the shared wall-clock deadline and IP-pinning guard.
    """

    def __init__(
        self,
        guarded_transport: httpx.BaseTransport,
        *,
        verify_ssl: bool = True,
    ) -> None:
        self._guarded = guarded_transport
        self._verify_ssl = verify_ssl
        self._proxy_transports: dict[str, httpx.HTTPTransport] = {}

    def _get_proxy_transport(self, proxy_url: str) -> httpx.HTTPTransport:
        transport = self._proxy_transports.get(proxy_url)
        if transport is None:
            transport = httpx.HTTPTransport(
                proxy=proxy_url,
                verify=self._verify_ssl,
                retries=0,
            )
            self._proxy_transports[proxy_url] = transport
        return transport

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        proxy_url = resolve_proxy_for_url(str(request.url))
        if proxy_url:
            return self._get_proxy_transport(proxy_url).handle_request(request)
        return self._guarded.handle_request(request)

    def close(self) -> None:
        self._guarded.close()
        for transport in self._proxy_transports.values():
            transport.close()


def build_guarded_transport(
    deadline: Deadline,
    *,
    verify_ssl: bool = True,
    pin_public_ips: bool = False,
    target_url: str | None = None,
) -> httpx.BaseTransport | None:
    """Return a transport enforcing the deadline (and IP pinning), or None behind a proxy.

    Passing an explicit transport makes httpx ignore HTTP(S)_PROXY, so when a proxy is
    configured for the target URL we return None and let httpx build its own proxy
    transport. In that case the caller still enforces the deadline between body chunks,
    and target resolution happens on the proxy.
    """
    if proxy_applies_to_url(target_url):
        return None
    return _create_guarded_transport(
        deadline,
        verify_ssl=verify_ssl,
        pin_public_ips=pin_public_ips,
    )


def build_client_transport(
    deadline: Deadline,
    *,
    verify_ssl: bool = True,
    pin_public_ips: bool = False,
) -> httpx.BaseTransport:
    """Return a transport that always enforces GuardedNetworkBackend on direct/NO_PROXY hops."""
    guarded = _create_guarded_transport(
        deadline,
        verify_ssl=verify_ssl,
        pin_public_ips=pin_public_ips,
    )
    if not environment_proxies_configured():
        return guarded
    return ProxyAwareGuardedTransport(guarded, verify_ssl=verify_ssl)


def read_bounded_response_body(
    resp: httpx.Response,
    *,
    max_bytes: int,
    deadline: Deadline,
    raise_on_exceed: bool = False,
    exceed_error_message: str = "Response exceeded maximum allowed size.",
    exceed_error_code: str = "response_too_large",
    exceed_status_code: int = status.HTTP_502_BAD_GATEWAY,
) -> tuple[bytes, bool]:
    """Read an httpx streaming response with strict bounds on compressed AND decompressed bytes.

    Uses `resp.iter_raw()` + incremental `zlib.decompressobj(max_length=...)` so gzip/deflate
    decompression bombs cannot expand past `max_bytes` inside a single read step.
    """

    def _handle_exceed() -> bool:
        if raise_on_exceed:
            raise DomainError(
                exceed_error_message,
                code=exceed_error_code,
                status_code=exceed_status_code,
            )
        return True

    # Eagerly constructed responses (e.g. httpx.MockTransport) already hold `_content`.
    if hasattr(resp, "_content"):
        if deadline.expired():
            raise httpx.ReadTimeout("Total request deadline exceeded.")
        content = resp._content  # noqa: SLF001
        if len(content) > max_bytes:
            _handle_exceed()
            return content[:max_bytes], True
        return content, False

    raw_encoding = (resp.headers.get("content-encoding") or "").strip().lower()
    encodings = [
        enc.strip()
        for enc in raw_encoding.split(",")
        if enc.strip() and enc.strip() != "identity"
    ]

    decompressor: zlib._Decompress | None = None
    zstd_decompressor: typing.Any = None
    is_gzip = False
    is_deflate = False
    first_chunk_seen = False
    if len(encodings) == 1:
        enc = encodings[0]
        if enc in {"gzip", "x-gzip"}:
            decompressor = zlib.decompressobj(16 + zlib.MAX_WBITS)
            is_gzip = True
        elif enc == "deflate":
            decompressor = zlib.decompressobj(zlib.MAX_WBITS)
            is_deflate = True
        elif enc == "zstd" and _stdlib_zstd is not None:
            zstd_decompressor = _stdlib_zstd.ZstdDecompressor()
        else:
            raise httpx.DecodingError(f"Unsupported Content-Encoding: {enc}")
    elif len(encodings) > 1:
        raise httpx.DecodingError(f"Unsupported chained Content-Encoding: {raw_encoding}")

    chunks: list[bytes] = []
    total_out = 0
    total_raw = 0
    max_raw_bytes = max(max_bytes * 4, 256 * 1024)
    truncated = False

    def _append_bounded(data: bytes) -> bool:
        nonlocal total_out
        if not data:
            return False
        remaining = max_bytes - total_out
        if remaining <= 0:
            return _handle_exceed()
        if len(data) > remaining:
            chunks.append(data[:remaining])
            total_out += remaining
            return _handle_exceed()
        chunks.append(data)
        total_out += len(data)
        return False

    for raw_chunk in resp.iter_raw():
        if deadline.expired():
            raise httpx.ReadTimeout("Total request deadline exceeded.")
        if not raw_chunk:
            continue
        total_raw += len(raw_chunk)

        if decompressor is None and zstd_decompressor is None:
            if _append_bounded(raw_chunk):
                truncated = True
                break
            continue

        if total_raw > max_raw_bytes:
            truncated = _handle_exceed()
            break

        if zstd_decompressor is not None:
            pending = raw_chunk
            while True:
                if deadline.expired():
                    raise httpx.ReadTimeout("Total request deadline exceeded.")
                remaining = max_bytes - total_out
                max_len = remaining + 1 if remaining > 0 else 1
                try:
                    out = zstd_decompressor.decompress(pending, max_length=max_len)
                except _stdlib_zstd.ZstdError as exc:
                    raise httpx.DecodingError(f"Failed to decode zstd response: {exc}") from exc
                pending = b""
                if out and _append_bounded(out):
                    truncated = True
                    break
                if zstd_decompressor.eof:
                    if zstd_decompressor.unused_data:
                        pending = zstd_decompressor.unused_data
                        zstd_decompressor = _stdlib_zstd.ZstdDecompressor()
                        continue
                    break
                if zstd_decompressor.needs_input:
                    break
            if truncated:
                break
            continue

        pending = raw_chunk
        while pending:
            if deadline.expired():
                raise httpx.ReadTimeout("Total request deadline exceeded.")
            remaining = max_bytes - total_out
            max_len = remaining + 1 if remaining > 0 else 1
            try:
                out = decompressor.decompress(pending, max_len)
            except zlib.error as exc:
                if is_deflate and not first_chunk_seen:
                    # RFC 1951 raw deflate fallback when server omits zlib header
                    decompressor = zlib.decompressobj(-zlib.MAX_WBITS)
                    is_deflate = False
                    try:
                        out = decompressor.decompress(pending, max_len)
                    except zlib.error as inner_exc:
                        raise httpx.DecodingError(
                            f"Failed to decode deflate response: {inner_exc}"
                        ) from inner_exc
                else:
                    raise httpx.DecodingError(
                        f"Failed to decode compressed response: {exc}"
                    ) from exc
            first_chunk_seen = True
            if out and _append_bounded(out):
                truncated = True
                break
            if decompressor.unconsumed_tail:
                pending = decompressor.unconsumed_tail
            elif is_gzip and decompressor.eof and decompressor.unused_data:
                unused = decompressor.unused_data
                decompressor = zlib.decompressobj(16 + zlib.MAX_WBITS)
                pending = unused
            else:
                pending = b""
        if truncated:
            break

    if not truncated and decompressor is not None:
        try:
            tail = decompressor.flush()
        except zlib.error as exc:
            raise httpx.DecodingError(f"Failed to finalize compressed response: {exc}") from exc
        if tail and _append_bounded(tail):
            truncated = True

    return b"".join(chunks), truncated
