"""Business logic for local workspace lifecycle management."""
from __future__ import annotations

from typing import Any

from django.db import transaction
from django.db.models import QuerySet
from rest_framework import status

from apps.core.exceptions import DomainError
from apps.workspaces.models import Workspace

DEFAULT_WORKSPACE_NAME = "Default Workspace"


class WorkspaceService:
    """Encapsulates workspace invariants outside DRF views and serializers."""

    @staticmethod
    @transaction.atomic
    def ensure_default_workspace() -> Workspace:
        locked = list(Workspace.objects.select_for_update().order_by("created_at"))
        for ws in locked:
            if ws.is_default:
                return ws

        if locked:
            first_workspace = locked[0]
            first_workspace.is_default = True
            first_workspace.save(update_fields=["is_default", "updated_at"])
            return first_workspace

        return Workspace.objects.create(
            name=DEFAULT_WORKSPACE_NAME,
            description="Default local workspace for API requests, collections, and monitors.",
            is_default=True,
        )

    @classmethod
    def list_workspaces(cls) -> QuerySet[Workspace]:
        if not Workspace.objects.exists():
            cls.ensure_default_workspace()
        return Workspace.objects.all()

    @staticmethod
    @transaction.atomic
    def create_workspace(validated_data: dict[str, Any]) -> Workspace:
        locked_existing = list(Workspace.objects.select_for_update().all())
        name = validated_data["name"].strip()
        if Workspace.objects.filter(name__iexact=name).exists():
            raise DomainError(
                f"A workspace named '{name}' already exists.",
                code="workspace_duplicate_name",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        wants_default = bool(validated_data.get("is_default", False))
        has_any = bool(locked_existing)
        is_default = wants_default or not has_any

        if is_default:
            Workspace.objects.filter(is_default=True).update(is_default=False)

        return Workspace.objects.create(
            name=name,
            description=validated_data.get("description", ""),
            history_retention_days=validated_data.get("history_retention_days", 30),
            default_timeout_ms=validated_data.get("default_timeout_ms", 30_000),
            is_default=is_default,
        )

    @staticmethod
    @transaction.atomic
    def update_workspace(workspace: Workspace, validated_data: dict[str, Any]) -> Workspace:
        list(Workspace.objects.select_for_update().all())
        try:
            workspace.refresh_from_db()
        except Workspace.DoesNotExist as exc:
            raise DomainError(
                "Workspace not found.",
                code="not_found",
                status_code=status.HTTP_404_NOT_FOUND,
            ) from exc

        update_fields: list[str] = []
        if "name" in validated_data:
            new_name = validated_data["name"].strip()
            conflict = (
                Workspace.objects.filter(name__iexact=new_name)
                .exclude(pk=workspace.pk)
                .exists()
            )
            if conflict:
                raise DomainError(
                    f"A workspace named '{new_name}' already exists.",
                    code="workspace_duplicate_name",
                    status_code=status.HTTP_400_BAD_REQUEST,
                )
            workspace.name = new_name
            update_fields.append("name")

        if "description" in validated_data:
            workspace.description = validated_data["description"]
            update_fields.append("description")
        if "history_retention_days" in validated_data:
            workspace.history_retention_days = validated_data["history_retention_days"]
            update_fields.append("history_retention_days")
        if "default_timeout_ms" in validated_data:
            workspace.default_timeout_ms = validated_data["default_timeout_ms"]
            update_fields.append("default_timeout_ms")

        if "is_default" in validated_data:
            wants_default = bool(validated_data["is_default"])
            if wants_default and not workspace.is_default:
                Workspace.objects.filter(is_default=True).exclude(pk=workspace.pk).update(
                    is_default=False
                )
                workspace.is_default = True
                update_fields.append("is_default")
            elif not wants_default and workspace.is_default:
                other = (
                    Workspace.objects.exclude(pk=workspace.pk).order_by("created_at").first()
                )
                if other is None:
                    raise DomainError(
                        "Cannot unset default on the only workspace.",
                        code="workspace_must_have_default",
                        status_code=status.HTTP_400_BAD_REQUEST,
                    )
                other.is_default = True
                other.save(update_fields=["is_default", "updated_at"])
                workspace.is_default = False
                update_fields.append("is_default")

        if update_fields:
            update_fields.append("updated_at")
            workspace.save(update_fields=update_fields)
        return workspace

    @staticmethod
    @transaction.atomic
    def delete_workspace(workspace: Workspace) -> None:
        locked = list(Workspace.objects.select_for_update().order_by("created_at"))
        try:
            workspace.refresh_from_db()
        except Workspace.DoesNotExist as exc:
            raise DomainError(
                "Workspace not found.",
                code="not_found",
                status_code=status.HTTP_404_NOT_FOUND,
            ) from exc

        if len(locked) <= 1:
            raise DomainError(
                "Cannot delete the last remaining workspace.",
                code="workspace_last_remaining",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        workspace_id = str(workspace.id)
        was_default = workspace.is_default
        workspace.delete()

        if was_default:
            replacement = Workspace.objects.order_by("created_at").first()
            if replacement is not None:
                replacement.is_default = True
                replacement.save(update_fields=["is_default", "updated_at"])

        from apps.analytics.services import AnalyticsService

        transaction.on_commit(lambda: AnalyticsService.invalidate_workspace_cache(workspace_id))
