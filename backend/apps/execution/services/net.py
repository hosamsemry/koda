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

import httpcore
import httpx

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
    """True when httpx would route through a proxy taken from the environment/OS."""
    try:
        return bool(urllib.request.getproxies())
    except Exception:
        return False


def build_guarded_transport(
    deadline: Deadline,
    *,
    verify_ssl: bool = True,
    pin_public_ips: bool = False,
) -> httpx.BaseTransport | None:
    """Return a transport enforcing the deadline (and IP pinning), or None behind a proxy.

    Passing an explicit transport makes httpx ignore HTTP(S)_PROXY, so when a proxy is
    configured we return None and let httpx build its own proxy transport. In that case
    the caller still enforces the deadline between body chunks, and target resolution
    happens on the proxy.
    """
    if environment_proxies_configured():
        return None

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
