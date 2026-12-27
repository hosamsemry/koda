from __future__ import annotations

import html
import logging
import mimetypes
from pathlib import Path
from typing import Any

from django.conf import settings
from django.core.cache import cache
from django.db import connection
from django.http import FileResponse, Http404, HttpRequest, HttpResponse
from rest_framework import status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

logger = logging.getLogger(__name__)

# Ensure modern web MIME types are registered (Windows registry can lack .js/.svg/.webmanifest)
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("application/manifest+json", ".webmanifest")


def serve_spa_asset(request: HttpRequest, asset_path: str = "") -> HttpResponse:
    """Serve pre-built React SPA assets when running in standalone desktop (.exe) mode."""
    dist_raw = getattr(settings, "KODA_FRONTEND_DIST_DIR", "")
    if not dist_raw:
        raise Http404("Frontend bundle not configured.")

    if "\x00" in asset_path:
        raise Http404("Invalid asset path.")

    try:
        dist_root = Path(dist_raw).resolve()
        index_file = (dist_root / "index.html").resolve()
    except (ValueError, OSError) as exc:
        raise Http404("Invalid frontend bundle path.") from exc

    if asset_path:
        try:
            candidate = (dist_root / asset_path).resolve()
            candidate.relative_to(dist_root)
        except (ValueError, OSError) as exc:
            raise Http404("Invalid asset path.") from exc
        if candidate == index_file:
            if not index_file.is_file():
                raise Http404("Frontend index.html not found.")
            return _render_index(index_file)
        if candidate.is_file():
            content_type, _ = mimetypes.guess_type(str(candidate))
            return FileResponse(
                candidate.open("rb"),
                content_type=content_type or "application/octet-stream",
            )

    if not index_file.is_file():
        raise Http404("Frontend index.html not found.")
    return _render_index(index_file)


def _render_index(index_file: Path) -> HttpResponse:
    """Serve index.html, handing the API session token to the bundled UI when one is set.

    Other origins cannot read this response (no CORS headers are sent for it), so the
    token reaches only pages loaded from this server.
    """
    document = index_file.read_text(encoding="utf-8")
    token = getattr(settings, "KODA_API_TOKEN", "")
    if token:
        meta = f'<meta name="koda-api-token" content="{html.escape(token, quote=True)}" />'
        if "<head>" in document:
            document = document.replace("<head>", f"<head>\n    {meta}", 1)
        else:
            document = meta + document
    response = HttpResponse(document, content_type="text/html; charset=utf-8")
    response["Cache-Control"] = "no-store"
    response["Cross-Origin-Resource-Policy"] = "same-origin"
    return response


class HealthCheckView(APIView):
    """Reports liveness and connectivity to the active database and cache backend."""

    def get(self, request: Request) -> Response:
        checks: dict[str, dict[str, Any]] = {}
        overall_ok = True

        # Database check
        try:
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1")
            checks["database"] = {"status": "ok", "engine": connection.vendor}
        except Exception as exc:
            logger.error("Database health check failed: %s", exc)
            checks["database"] = {"status": "error", "engine": connection.vendor}
            overall_ok = False

        # Cache check (Redis or standalone LocMem)
        cache_backend = getattr(settings, "KODA_CACHE_BACKEND", "redis")
        try:
            cache.set("getman:health", "ok", timeout=5)
            val = cache.get("getman:health")
            if val == "ok":
                checks["cache"] = {"status": "ok", "backend": cache_backend}
            else:
                checks["cache"] = {"status": "degraded", "backend": cache_backend}
                overall_ok = False
        except Exception as exc:
            logger.warning("Cache health check failed: %s", exc)
            checks["cache"] = {"status": "error", "backend": cache_backend}
            overall_ok = False

        scheduler_mode = (
            "in-process"
            if getattr(settings, "KODA_USE_INPROCESS_SCHEDULER", False)
            else "celery"
        )
        http_status = status.HTTP_200_OK if overall_ok else status.HTTP_503_SERVICE_UNAVAILABLE
        return Response(
            {
                "status": "ok" if overall_ok else "degraded",
                "service": "getman-api",
                "runtime": {
                    "database": connection.vendor,
                    "cache": cache_backend,
                    "scheduler": scheduler_mode,
                },
                "checks": checks,
            },
            status=http_status,
        )
