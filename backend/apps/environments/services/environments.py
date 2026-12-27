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
        Workspace.objects.select_for_update().filter(pk=workspace.pk).first()
        name = validated_data["name"].strip()
        if Environment.objects.filter(workspace=workspace, name__iexact=name).exists():
            raise DomainError(
                f"An environment named '{name}' already exists in this workspace.",
                code="environment_duplicate_name",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        is_active = bool(validated_data.get("is_active", False))
        if is_active:
            Environment.objects.select_for_update().filter(
                workspace=workspace, is_active=True
            ).update(is_active=False)

        env = Environment.objects.create(
            workspace=workspace,
            name=name,
            description=validated_data.get("description", ""),
            is_active=is_active,
        )

        variables = validated_data.get("variables")
        if variables is not None:
            saved_vars = VariableService.sync_scope_variables(
                workspace=workspace,
                scope=VariableScope.ENVIRONMENT,
                environment=env,
                items=variables,
            )
            env.prefetched_env_variables = sorted(saved_vars, key=lambda v: (v.key, v.created_at))

        return env

    @staticmethod
    @transaction.atomic
    def update_environment(env: Environment, validated_data: dict[str, Any]) -> Environment:
        Workspace.objects.select_for_update().filter(pk=env.workspace_id).first()
        try:
            env.refresh_from_db()
        except Environment.DoesNotExist as exc:
            raise DomainError(
                "Environment not found.",
                code="environment_not_found",
                status_code=status.HTTP_404_NOT_FOUND,
            ) from exc

        update_fields: list[str] = []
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
            update_fields.append("name")

        if "description" in validated_data:
            env.description = validated_data["description"]
            update_fields.append("description")

        if "is_active" in validated_data:
            is_active = bool(validated_data["is_active"])
            if is_active:
                Environment.objects.select_for_update().filter(
                    workspace=env.workspace, is_active=True
                ).exclude(pk=env.pk).update(is_active=False)
            env.is_active = is_active
            update_fields.append("is_active")

        if update_fields:
            update_fields.append("updated_at")
            env.save(update_fields=update_fields)

        if "variables" in validated_data and validated_data["variables"] is not None:
            saved_vars = VariableService.sync_scope_variables(
                workspace=env.workspace,
                scope=VariableScope.ENVIRONMENT,
                environment=env,
                items=validated_data["variables"],
            )
            env.prefetched_env_variables = sorted(saved_vars, key=lambda v: (v.key, v.created_at))

        return env

    @staticmethod
    @transaction.atomic
    def duplicate_environment(env: Environment) -> Environment:
        Workspace.objects.select_for_update().filter(pk=env.workspace_id).first()
        try:
            env.refresh_from_db()
        except Environment.DoesNotExist as exc:
            raise DomainError(
                "Environment not found.",
                code="environment_not_found",
                status_code=status.HTTP_404_NOT_FOUND,
            ) from exc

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
                allowed_hosts=list(var.allowed_hosts or []) if var.is_secret else [],
            )
        return cloned

    @staticmethod
    @transaction.atomic
    def activate_environment(
        workspace: Workspace, environment_id: str | None
    ) -> Environment | None:
        Workspace.objects.select_for_update().filter(pk=workspace.pk).first()
        Environment.objects.select_for_update().filter(workspace=workspace, is_active=True).update(
            is_active=False
        )
        if not environment_id:
            return None
        try:
            env = Environment.objects.select_for_update().get(
                id=environment_id, workspace=workspace
            )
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

        qs = list(
            Variable.objects.select_for_update().filter(
                workspace=workspace,
                scope=scope,
                collection=collection if scope == VariableScope.COLLECTION else None,
                environment=environment if scope == VariableScope.ENVIRONMENT else None,
            )
        )
        existing_by_id = {str(v.id): v for v in qs}
        existing_by_key = {v.key: v for v in qs}

        # Pre-scan explicit item IDs so keyless rows cannot steal a row claimed by a later item
        explicit_ids: set[str] = set()
        for item in items:
            if not str(item.get("key") or "").strip():
                continue
            raw_id = str(item["id"]) if item.get("id") else None
            if raw_id:
                if raw_id in explicit_ids:
                    raise DomainError(
                        f"Duplicate variable id '{raw_id}' in sync payload.",
                        code="duplicate_variable_id",
                    )
                explicit_ids.add(raw_id)

        crypto = EncryptionService()
        kept_ids: set[str] = set()
        seen_keys: set[str] = set()
        # Planned operations: (existing_or_None, target_key, value_plain, value_encrypted,
        #                      is_secret, enabled, keep_allowed_hosts)
        planned: list[tuple[Variable | None, str, str, str, bool, bool, bool]] = []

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

            if item_id:
                existing = existing_by_id.get(item_id)
                if existing is not None and str(existing.id) in kept_ids:
                    existing = None
            else:
                candidate = existing_by_key.get(key)
                if (
                    candidate is not None
                    and str(candidate.id) not in explicit_ids
                    and str(candidate.id) not in kept_ids
                ):
                    existing = candidate
                else:
                    existing = None

            # Determine stored plaintext/ciphertext and whether host approvals remain valid (MED-02)
            keep_allowed_hosts = False
            if is_secret:
                if raw_value == MASKED_PLACEHOLDER and existing is not None:
                    value_encrypted = (
                        existing.value_encrypted
                        if existing.is_secret
                        else (crypto.encrypt(existing.value_plain) if existing.value_plain else "")
                    )
                    keep_allowed_hosts = bool(existing.is_secret and existing.value_encrypted)
                else:
                    value_encrypted = crypto.encrypt(raw_value) if raw_value else ""
                    keep_allowed_hosts = False
                value_plain = ""
            else:
                if raw_value == MASKED_PLACEHOLDER and existing is not None and existing.is_secret:
                    # Converting secret -> plain without supplying a new value clears it safely
                    value_plain = ""
                else:
                    value_plain = raw_value
                value_encrypted = ""
                keep_allowed_hosts = False

            if existing is not None:
                kept_ids.add(str(existing.id))
            planned.append(
                (
                    existing,
                    key,
                    value_plain,
                    value_encrypted,
                    is_secret,
                    enabled,
                    keep_allowed_hosts,
                )
            )

        # Delete removed variables FIRST so renamed/created rows never collide with them (MED-07)
        delete_ids = [vid for vid in existing_by_id if vid not in kept_ids]
        if delete_ids:
            Variable.objects.filter(id__in=delete_ids).delete()

        # Two-pass rename for retained rows whose keys are changing (handles A <-> B swaps cleanly)
        renaming: list[Variable] = [
            existing
            for existing, key, *_ in planned
            if existing is not None and existing.key != key
        ]
        for var in renaming:
            var.key = f"__koda_rename_{var.id}"
            var.save(update_fields=["key"])

        saved: list[Variable] = []
        for (
            existing,
            key,
            value_plain,
            value_encrypted,
            is_secret,
            enabled,
            keep_allowed_hosts,
        ) in planned:
            if existing is not None:
                existing.key = key
                existing.value_plain = value_plain
                existing.value_encrypted = value_encrypted
                existing.is_secret = is_secret
                existing.enabled = enabled
                if not keep_allowed_hosts:
                    existing.allowed_hosts = []
                existing.save()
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
                    allowed_hosts=[],
                )
                saved.append(created)

        return saved
