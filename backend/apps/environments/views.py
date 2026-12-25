from typing import Any

from django.db.models import Prefetch
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.exceptions import DomainError
from apps.environments.models import Environment, Variable, VariableScope
from apps.environments.serializers import (
    ActivateEnvironmentSerializer,
    BulkVariablesSerializer,
    EnvironmentSerializer,
)
from apps.environments.services.environments import EnvironmentService, VariableService


class EnvironmentViewSet(viewsets.ModelViewSet):
    """REST endpoints for workspace Environments and activation switching."""

    serializer_class = EnvironmentSerializer
    pagination_class = None

    def get_queryset(self):
        qs = Environment.objects.prefetch_related(
            Prefetch(
                "variables",
                queryset=Variable.objects.filter(scope=VariableScope.ENVIRONMENT).order_by(
                    "key", "created_at"
                ),
                to_attr="prefetched_env_variables",
            )
        ).all()
        workspace_id = self.request.query_params.get("workspace")
        if workspace_id:
            qs = qs.filter(workspace_id=workspace_id)
        return qs

    def create(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        workspace = serializer.validated_data.pop("workspace")
        env = EnvironmentService.create_environment(workspace, serializer.validated_data)
        return Response(self.get_serializer(env).data, status=status.HTTP_201_CREATED)

    def update(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        partial = kwargs.pop("partial", False)
        instance: Environment = self.get_object()
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        env = EnvironmentService.update_environment(instance, serializer.validated_data)
        return Response(self.get_serializer(env).data)

    @action(detail=True, methods=["post"], url_path="duplicate")
    def duplicate(self, request: Request, pk: str | None = None) -> Response:
        instance: Environment = self.get_object()
        cloned = EnvironmentService.duplicate_environment(instance)
        return Response(self.get_serializer(cloned).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=["post"], url_path="activate")
    def activate(self, request: Request) -> Response:
        serializer = ActivateEnvironmentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        env_id = serializer.validated_data.get("environment_id")
        active = EnvironmentService.activate_environment(
            workspace=serializer.validated_data["workspace"],
            environment_id=str(env_id) if env_id else None,
        )
        return Response(
            {
                "active_environment_id": str(active.id) if active else None,
                "active_environment_name": active.name if active else None,
            }
        )


class ScopedVariablesView(APIView):
    """List and bulk-sync Global, Collection, or Environment variables (secrets masked)."""

    def get(self, request: Request) -> Response:
        workspace_id = request.query_params.get("workspace")
        scope = request.query_params.get("scope", VariableScope.GLOBAL)
        if not workspace_id:
            raise DomainError("Query parameter 'workspace' is required.", code="missing_workspace")
        if scope not in VariableScope.values:
            raise DomainError(f"Invalid scope '{scope}'.", code="invalid_scope")

        qs = Variable.objects.filter(workspace_id=workspace_id, scope=scope)
        if scope == VariableScope.COLLECTION:
            col_id = request.query_params.get("collection")
            if not col_id:
                raise DomainError(
                    "Query parameter 'collection' is required for collection scope.",
                    code="missing_collection",
                )
            qs = qs.filter(collection_id=col_id)
        elif scope == VariableScope.ENVIRONMENT:
            env_id = request.query_params.get("environment")
            if not env_id:
                raise DomainError(
                    "Query parameter 'environment' is required for environment scope.",
                    code="missing_environment",
                )
            qs = qs.filter(environment_id=env_id)

        return Response([VariableService.serialize_variable(v) for v in qs])

    def put(self, request: Request) -> Response:
        serializer = BulkVariablesSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        collection = data.get("collection")
        environment = data.get("environment")
        workspace = data["workspace"]

        if collection is not None and collection.workspace_id != workspace.id:
            raise DomainError("Collection does not belong to the specified workspace.")
        if environment is not None and environment.workspace_id != workspace.id:
            raise DomainError("Environment does not belong to the specified workspace.")

        saved = VariableService.sync_scope_variables(
            workspace=workspace,
            scope=data["scope"],
            collection=collection,
            environment=environment,
            items=data.get("variables", []),
        )
        return Response([VariableService.serialize_variable(v) for v in saved])
