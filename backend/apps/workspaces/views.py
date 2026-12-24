from typing import Any

from rest_framework import status, viewsets
from rest_framework.request import Request
from rest_framework.response import Response

from apps.workspaces.models import Workspace
from apps.workspaces.serializers import WorkspaceSerializer
from apps.workspaces.services import WorkspaceService


class WorkspaceViewSet(viewsets.ModelViewSet):
    """REST endpoints for managing local switchable workspaces."""

    serializer_class = WorkspaceSerializer
    pagination_class = None  # Workspaces list is small and rendered directly in the top switcher.
    search_fields = ["name", "description"]

    def get_queryset(self):
        return WorkspaceService.list_workspaces()

    def create(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        workspace = WorkspaceService.create_workspace(serializer.validated_data)
        output = self.get_serializer(workspace)
        return Response(output.data, status=status.HTTP_201_CREATED)

    def update(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        partial = kwargs.pop("partial", False)
        instance: Workspace = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        workspace = WorkspaceService.update_workspace(instance, serializer.validated_data)
        output = self.get_serializer(workspace)
        return Response(output.data)

    def destroy(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        instance: Workspace = self.get_object()
        WorkspaceService.delete_workspace(instance)
        return Response(status=status.HTTP_204_NO_CONTENT)
