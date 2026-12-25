from typing import Any

from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response

from apps.collections.models import ApiRequest, Collection, Folder
from apps.collections.serializers import (
    ApiRequestSerializer,
    CollectionSerializer,
    FolderSerializer,
    ImportCollectionSerializer,
    ReorderCollectionSerializer,
)
from apps.collections.services.collections import CollectionService
from apps.collections.services.import_export import CollectionTransferService
from apps.core.exceptions import DomainError


class CollectionViewSet(viewsets.ModelViewSet):
    """REST endpoints for Collections, hierarchy tree, reordering, and import/export."""

    serializer_class = CollectionSerializer
    pagination_class = None

    def get_queryset(self):
        qs = Collection.objects.all()
        workspace_id = self.request.query_params.get("workspace")
        if workspace_id:
            qs = qs.filter(workspace_id=workspace_id)
        return qs

    def create(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        workspace = serializer.validated_data.pop("workspace")
        collection = CollectionService.create_collection(workspace, serializer.validated_data)
        return Response(self.get_serializer(collection).data, status=status.HTTP_201_CREATED)

    def update(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        partial = kwargs.pop("partial", False)
        instance: Collection = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        collection = CollectionService.update_collection(instance, serializer.validated_data)
        return Response(self.get_serializer(collection).data)

    @action(detail=False, methods=["get"], url_path="tree")
    def tree(self, request: Request) -> Response:
        workspace_id = request.query_params.get("workspace")
        if not workspace_id:
            raise DomainError("Query parameter 'workspace' is required.", code="missing_workspace")
        return Response(CollectionService.get_workspace_tree(workspace_id))

    @action(detail=True, methods=["post"], url_path="reorder")
    def reorder(self, request: Request, pk: str | None = None) -> Response:
        collection: Collection = self.get_object()
        serializer = ReorderCollectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        CollectionService.reorder_collection_items(
            collection=collection,
            folders=serializer.validated_data.get("folders", []),
            requests=serializer.validated_data.get("requests", []),
        )
        return Response({"status": "ok"})

    @action(detail=True, methods=["get"], url_path="export")
    def export_collection(self, request: Request, pk: str | None = None) -> Response:
        collection: Collection = self.get_object()
        export_format = (request.query_params.get("export_format") or "native").lower()
        if export_format == "postman":
            data = CollectionTransferService.export_postman_v21(collection)
        elif export_format == "native":
            data = CollectionTransferService.export_native(collection)
        else:
            raise DomainError(
                f"Unsupported export_format '{export_format}'. Use 'native' or 'postman'.",
                code="invalid_export_format",
            )
        return Response(data)

    @action(detail=False, methods=["post"], url_path="import")
    def import_collection(self, request: Request) -> Response:
        serializer = ImportCollectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        collection = CollectionTransferService.import_payload(
            workspace=serializer.validated_data["workspace"],
            payload=serializer.validated_data["payload"],
        )
        return Response(self.get_serializer(collection).data, status=status.HTTP_201_CREATED)


class FolderViewSet(viewsets.ModelViewSet):
    """REST endpoints for managing nested folders inside a collection."""

    serializer_class = FolderSerializer
    pagination_class = None

    def get_queryset(self):
        qs = Folder.objects.select_related("collection", "parent").all()
        collection_id = self.request.query_params.get("collection")
        if collection_id:
            qs = qs.filter(collection_id=collection_id)
        return qs

    def create(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        folder = CollectionService.create_folder(serializer.validated_data)
        return Response(self.get_serializer(folder).data, status=status.HTTP_201_CREATED)

    def update(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        partial = kwargs.pop("partial", False)
        instance: Folder = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        folder = CollectionService.update_folder(instance, serializer.validated_data)
        return Response(self.get_serializer(folder).data)


class ApiRequestViewSet(viewsets.ModelViewSet):
    """REST endpoints for saved API requests and duplication."""

    serializer_class = ApiRequestSerializer
    pagination_class = None

    def get_queryset(self):
        qs = (
            ApiRequest.objects.select_related("collection", "folder")
            .prefetch_related("assertions", "extractors")
            .all()
        )
        collection_id = self.request.query_params.get("collection")
        if collection_id:
            qs = qs.filter(collection_id=collection_id)
        workspace_id = self.request.query_params.get("workspace")
        if workspace_id:
            qs = qs.filter(collection__workspace_id=workspace_id)
        return qs

    def create(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        saved = CollectionService.create_request(serializer.validated_data)
        return Response(self.get_serializer(saved).data, status=status.HTTP_201_CREATED)

    def update(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        partial = kwargs.pop("partial", False)
        instance: ApiRequest = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        saved = CollectionService.update_request(instance, serializer.validated_data)
        return Response(self.get_serializer(saved).data)

    @action(detail=True, methods=["post"], url_path="duplicate")
    def duplicate(self, request: Request, pk: str | None = None) -> Response:
        instance: ApiRequest = self.get_object()
        cloned = CollectionService.duplicate_request(instance)
        return Response(self.get_serializer(cloned).data, status=status.HTTP_201_CREATED)
