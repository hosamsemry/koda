"""Access guard for the local API: cross-origin rejection and the per-launch token."""

from __future__ import annotations

import secrets
from collections.abc import Callable
from urllib.parse import urlsplit

from django.conf import settings
from django.http import HttpRequest, HttpResponse, JsonResponse

API_PREFIX = "/api/"
TOKEN_HEADER = "X-Koda-Token"
# Liveness only. The desktop launcher probes it before it has a token to send.
TOKEN_EXEMPT_PATHS = frozenset({"/api/v1/health/"})


def _error(status: int, code: str, message: str) -> JsonResponse:
    return JsonResponse({"error": {"code": code, "message": message}}, status=status)


class ApiAccessGuardMiddleware:
    """Rejects API calls from other web origins and, when configured, without the token.

    Koda has no login, so anything that can reach the port can read saved requests and
    make the server send HTTP on its behalf. Two checks apply to every `/api/` request:

    * Origin: a browser request coming from another origin is refused outright. CORS
      alone is not enough, because "simple" requests (form-encoded POSTs) skip the
      preflight and are executed even though the response is unreadable.
    * Token: when `KODA_API_TOKEN` is set (always, in the desktop app) the request must
      carry it in `X-Koda-Token`. Only the bundled UI is handed the token.
    """

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        if request.path.startswith(API_PREFIX):
            rejection = self._check_origin(request) or self._check_token(request)
            if rejection is not None:
                return rejection
        return self.get_response(request)

    @staticmethod
    def _check_origin(request: HttpRequest) -> HttpResponse | None:
        origin = request.headers.get("Origin")
        if origin is None:
            # Non-CORS browser requests (<img>, <form method=get>, ...) carry no Origin
            # but do announce where they come from.
            if request.headers.get("Sec-Fetch-Site") in {"cross-site", "same-site"}:
                return _error(403, "cross_origin_blocked", "Cross-origin API access is blocked.")
            return None

        if getattr(settings, "CORS_ALLOW_ALL_ORIGINS", False):
            return None
        if origin in getattr(settings, "CORS_ALLOWED_ORIGINS", []):
            return None
        try:
            parts = urlsplit(origin)
            same_origin = (
                parts.scheme.lower() in {"http", "https"}
                and parts.scheme.lower() == request.scheme.lower()
                and parts.netloc.lower() == request.get_host().lower()
                and not parts.path
                and not parts.query
                and not parts.fragment
            )
        except Exception:
            same_origin = False
        if same_origin:
            return None
        return _error(
            403,
            "cross_origin_blocked",
            "Cross-origin API access is blocked. Add the origin to CORS_ALLOWED_ORIGINS "
            "if this frontend is yours.",
        )

    @staticmethod
    def _check_token(request: HttpRequest) -> HttpResponse | None:
        expected = getattr(settings, "KODA_API_TOKEN", "")
        if not expected or request.path in TOKEN_EXEMPT_PATHS:
            return None
        cors_enabled = bool(
            getattr(settings, "CORS_ALLOW_ALL_ORIGINS", False)
            or getattr(settings, "CORS_ALLOWED_ORIGINS", [])
        )
        if (
            cors_enabled
            and request.method == "OPTIONS"
            and "Origin" in request.headers
            and "Access-Control-Request-Method" in request.headers
        ):
            return None  # CORS preflight never carries custom headers
        supplied = request.headers.get(TOKEN_HEADER, "")
        if supplied and secrets.compare_digest(supplied.encode(), expected.encode()):
            return None
        return _error(401, "api_token_required", "Missing or invalid API session token.")
