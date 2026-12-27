import re
from typing import Any
from urllib.parse import quote

from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import mixins, status, viewsets
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.collections.models import Collection, RequestExample
from apps.collections.serializers import CollectionSerializer
from apps.core.exceptions import DomainError
from apps.docs.serializers import OpenApiImportSerializer, RequestExampleSerializer
from apps.docs.services.generator import DocsGeneratorService, create_redacted_example
from apps.docs.services.openapi import OpenApiService


def _content_disposition_attachment(raw_name: str, suffix: str) -> str:
    ascii_slug = re.sub(r"[^a-z0-9]+", "-", raw_name.lower()).strip("-") or "api"
    utf8_slug = (
        re.sub(r"[^\w\-]+", "-", raw_name.strip(), flags=re.UNICODE).strip("-") or ascii_slug
    )
    encoded = quote(f"{utf8_slug}{suffix}", safe="")
    return f'attachment; filename="{ascii_slug}{suffix}"; filename*=UTF-8\'\'{encoded}'


class CollectionDocsView(APIView):
    """Returns auto-generated structured documentation for a Collection."""

    def get(self, request: Request, collection_id: str) -> Response:
        collection = get_object_or_404(Collection, id=collection_id)
        return Response(DocsGeneratorService.build_collection_doc(collection))


class CollectionDocsExportView(APIView):
    """Exports Collection documentation as Markdown, standalone HTML, or OpenAPI 3.0 JSON."""

    def get(self, request: Request, collection_id: str) -> HttpResponse | Response:
        collection = get_object_or_404(Collection, id=collection_id)
        export_format = (request.query_params.get("export_format") or "markdown").lower()

        if export_format == "markdown":
            content = DocsGeneratorService.render_markdown(collection)
            resp = HttpResponse(content, content_type="text/markdown; charset=utf-8")
            resp["Content-Disposition"] = _content_disposition_attachment(
                collection.name, ".docs.md"
            )
            return resp

        if export_format == "html":
            content = DocsGeneratorService.render_html(collection)
            resp = HttpResponse(content, content_type="text/html; charset=utf-8")
            resp["Content-Disposition"] = _content_disposition_attachment(
                collection.name, ".docs.html"
            )
            return resp

        if export_format == "openapi":
            spec = OpenApiService.export_openapi_30(collection)
            return Response(spec)

        raise DomainError(
            f"Unsupported export_format '{export_format}'. Use 'markdown', 'html', or 'openapi'.",
            code="invalid_export_format",
        )


class OpenApiImportView(APIView):
    """Imports an OpenAPI 3.x JSON or YAML specification into a new Collection."""

    def post(self, request: Request) -> Response:
        serializer = OpenApiImportSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        collection = OpenApiService.import_openapi(
            workspace=serializer.validated_data["workspace"],
            raw_spec=serializer.validated_data["spec"],
        )
        return Response(CollectionSerializer(collection).data, status=status.HTTP_201_CREATED)


class RequestExampleViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """Manage saved request/response examples attached to ApiRequests."""

    serializer_class = RequestExampleSerializer
    pagination_class = None

    def get_queryset(self):
        qs = RequestExample.objects.select_related("request").all()
        request_id = self.request.query_params.get("request")
        if request_id:
            qs = qs.filter(request_id=request_id)
        return qs

    def create(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        d = serializer.validated_data
        example = create_redacted_example(
            request_obj=d["request"],
            name=d["name"],
            request_method=d.get("request_method", d["request"].method),
            request_url=d.get("request_url", d["request"].url),
            request_headers=d.get("request_headers", {}),
            request_body=d.get("request_body", ""),
            response_status=d.get("response_status", 200),
            response_headers=d.get("response_headers", {}),
            response_body=d.get("response_body", ""),
        )
        return Response(self.get_serializer(example).data, status=status.HTTP_201_CREATED)
