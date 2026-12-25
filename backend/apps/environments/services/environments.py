"""Business logic for Environments and encrypted scoped Variables."""

from __future__ import annotations

from typing import Any

from django.db import transaction
from rest_framework import status

from apps.collections.models import Collection
from apps.core.exceptions import DomainError
from apps.core.services.crypto import MASKED_PLACEHOLDER, EncryptionService
from apps.environments.models import Environment, Variable, VariableScope
from apps.workspaces.models import Workspace


class EnvironmentService:
    """Manages workspace environments and active environment selection."""

    @staticmethod
    @transaction.atomic
    def create_environment(workspace: Workspace, validated_data: dict[str, Any]) -> Environment:
        name = validated_data["name"].strip()
        if Environment.objects.filter(workspace=workspace, name__iexact=name).exists():
            raise DomainError(
                f"An environment named '{name}' already exists in this workspace.",
                code="environment_duplicate_name",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        is_active = bool(validated_data.get("is_active", False))
        if is_active:
            Environment.objects.filter(workspace=workspace, is_active=True).update(is_active=False)

        env = Environment.objects.create(
            workspace=workspace,
            name=name,
            description=validated_data.get("description", ""),
            is_active=is_active,
        )

        variables = validated_data.get("variables")
        if variables is not None:
            VariableService.sync_scope_variables(
                workspace=workspace,
                scope=VariableScope.ENVIRONMENT,
                environment=env,
                items=variables,
            )

        return env

    @staticmethod
    @transaction.atomic
    def update_environment(env: Environment, validated_data: dict[str, Any]) -> Environment:
        if "name" in validated_data:
            new_name = validated_data["name"].strip()
            conflict = (
                Environment.objects.filter(workspace=env.workspace, name__iexact=new_name)
                .exclude(pk=env.pk)
                .exists()
            )
            if conflict:
                raise DomainError(
                    f"An environment named '{new_name}' already exists in this workspace.",
                    code="environment_duplicate_name",
                )
            env.name = new_name

        if "description" in validated_data:
            env.description = validated_data["description"]

        if "is_active" in validated_data:
            is_active = bool(validated_data["is_active"])
            if is_active:
                Environment.objects.filter(workspace=env.workspace, is_active=True).exclude(
                    pk=env.pk
                ).update(is_active=False)
            env.is_active = is_active

        env.save()

        if "variables" in validated_data and validated_data["variables"] is not None:
            VariableService.sync_scope_variables(
                workspace=env.workspace,
                scope=VariableScope.ENVIRONMENT,
                environment=env,
                items=validated_data["variables"],
            )

        return env

    @staticmethod
    @transaction.atomic
    def duplicate_environment(env: Environment) -> Environment:
        suffix = " (copy)"
        candidate = f"{env.name[: 120 - len(suffix)]}{suffix}"
        counter = 2
        while Environment.objects.filter(workspace=env.workspace, name__iexact=candidate).exists():
            suffix = f" (copy {counter})"
            candidate = f"{env.name[: 120 - len(suffix)]}{suffix}"
            counter += 1

        cloned = Environment.objects.create(
            workspace=env.workspace,
            name=candidate,
            description=env.description,
            is_active=False,
        )
        for var in Variable.objects.filter(environment=env, scope=VariableScope.ENVIRONMENT):
            Variable.objects.create(
                workspace=env.workspace,
                scope=VariableScope.ENVIRONMENT,
                environment=cloned,
                key=var.key,
                value_plain=var.value_plain,
                value_encrypted=var.value_encrypted,
                is_secret=var.is_secret,
                enabled=var.enabled,
            )
        return cloned

    @staticmethod
    @transaction.atomic
    def activate_environment(
        workspace: Workspace, environment_id: str | None
    ) -> Environment | None:
        Environment.objects.filter(workspace=workspace, is_active=True).update(is_active=False)
        if not environment_id:
            return None
        try:
            env = Environment.objects.get(id=environment_id, workspace=workspace)
        except Environment.DoesNotExist as exc:
            raise DomainError(
                "Environment not found in this workspace.",
                code="environment_not_found",
                status_code=status.HTTP_404_NOT_FOUND,
            ) from exc
        env.is_active = True
        env.save(update_fields=["is_active", "updated_at"])
        return env


class VariableService:
    """CRUD and atomic bulk-sync for Global, Collection, and Environment variables."""

    @staticmethod
    def serialize_variable(var: Variable) -> dict[str, Any]:
        """Never expose plaintext for secret variables in API responses."""
        has_value = bool(var.value_encrypted if var.is_secret else var.value_plain)
        return {
            "id": str(var.id),
            "workspace": str(var.workspace_id),
            "scope": var.scope,
            "collection": str(var.collection_id) if var.collection_id else None,
            "environment": str(var.environment_id) if var.environment_id else None,
            "key": var.key,
            "value": MASKED_PLACEHOLDER
            if (var.is_secret and has_value)
            else ("" if var.is_secret else var.value_plain),
            "has_value": has_value,
            "is_secret": var.is_secret,
            "enabled": var.enabled,
        }

    @staticmethod
    def decrypt_value(var: Variable) -> str:
        if var.is_secret:
            return EncryptionService().decrypt(var.value_encrypted) if var.value_encrypted else ""
        return var.value_plain

    @staticmethod
    @transaction.atomic
    def sync_scope_variables(
        *,
        workspace: Workspace,
        scope: str,
        items: list[dict[str, Any]],
        collection: Collection | None = None,
        environment: Environment | None = None,
    ) -> list[Variable]:
        """Atomically replace a scope's variable list while preserving masked secret values."""
        if scope == VariableScope.COLLECTION and collection is None:
            raise DomainError("Collection is required for collection-scoped variables.")
        if scope == VariableScope.ENVIRONMENT and environment is None:
            raise DomainError("Environment is required for environment-scoped variables.")

        qs = Variable.objects.select_for_update().filter(
            workspace=workspace,
            scope=scope,
            collection=collection if scope == VariableScope.COLLECTION else None,
            environment=environment if scope == VariableScope.ENVIRONMENT else None,
        )
        existing_by_id = {str(v.id): v for v in qs}
        existing_by_key = {v.key: v for v in qs}

        crypto = EncryptionService()
        kept_ids: set[str] = set()
        seen_keys: set[str] = set()
        saved: list[Variable] = []

        for item in items:
            key = str(item.get("key") or "").strip()
            if not key:
                continue
            if key in seen_keys:
                raise DomainError(
                    f"Duplicate variable key '{key}' in the same scope.",
                    code="duplicate_variable_key",
                )
            seen_keys.add(key)

            raw_value = str(item.get("value") or "")
            is_secret = bool(item.get("is_secret", False))
            enabled = bool(item.get("enabled", True))
            item_id = str(item["id"]) if item.get("id") else None

            if item_id and item_id in kept_ids:
                raise DomainError(
                    f"Duplicate variable id '{item_id}' in sync payload.",
                    code="duplicate_variable_id",
                )

            existing = existing_by_id.get(item_id) if item_id else existing_by_key.get(key)
            if existing is not None and str(existing.id) in kept_ids:
                existing = None

            # Determine stored plaintext/ciphertext
            if is_secret:
                if raw_value == MASKED_PLACEHOLDER and existing is not None:
                    value_encrypted = (
                        existing.value_encrypted
                        if existing.is_secret
                        else (crypto.encrypt(existing.value_plain) if existing.value_plain else "")
                    )
                else:
                    value_encrypted = crypto.encrypt(raw_value) if raw_value else ""
                value_plain = ""
            else:
                if raw_value == MASKED_PLACEHOLDER and existing is not None and existing.is_secret:
                    # Converting secret -> plain without supplying a new value clears it safely
                    value_plain = ""
                else:
                    value_plain = raw_value
                value_encrypted = ""

            if existing is not None:
                existing.key = key
                existing.value_plain = value_plain
                existing.value_encrypted = value_encrypted
                existing.is_secret = is_secret
                existing.enabled = enabled
                existing.save()
                kept_ids.add(str(existing.id))
                saved.append(existing)
            else:
                created = Variable.objects.create(
                    workspace=workspace,
                    scope=scope,
                    collection=collection if scope == VariableScope.COLLECTION else None,
                    environment=environment if scope == VariableScope.ENVIRONMENT else None,
                    key=key,
                    value_plain=value_plain,
                    value_encrypted=value_encrypted,
                    is_secret=is_secret,
                    enabled=enabled,
                )
                kept_ids.add(str(created.id))
                saved.append(created)

        # Delete removed variables
        delete_ids = [vid for vid in existing_by_id if vid not in kept_ids]
        if delete_ids:
            Variable.objects.filter(id__in=delete_ids).delete()

        return saved
