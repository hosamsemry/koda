"""Scoped variable resolution engine (Global < Collection < Environment < Runtime)."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from apps.core.services.crypto import EncryptionService
from apps.environments.models import Variable, VariableScope

VAR_PATTERN = re.compile(r"\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}")


@dataclass
class VariableContext:
    values: dict[str, str] = field(default_factory=dict)
    secret_values: list[str] = field(default_factory=list)
    secret_keys: set[str] = field(default_factory=set)
    unresolved: set[str] = field(default_factory=set)
    resolved_count: int = 0
    # Stored secret variables by key (the winning scope), and the subset that has
    # actually been substituted into some text through this context.
    secret_sources: dict[str, Variable] = field(default_factory=dict)
    used_secret_variables: dict[str, Variable] = field(default_factory=dict)


class VariableResolverService:
    """Resolves {{variable}} templates across request parts without mutating saved models."""

    @staticmethod
    def build_context(
        *,
        workspace_id: str,
        collection_id: str | None = None,
        environment_id: str | None = None,
        runtime_overrides: dict[str, tuple[str, bool]] | None = None,
    ) -> VariableContext:
        """
        Load enabled variables in strict precedence order:
        1. Global (workspace)
        2. Collection
        3. Environment
        4. Runtime overrides (chained extractors in Phase 4)
        """
        ctx = VariableContext()
        crypto = EncryptionService()
        secret_keys: set[str] = set()

        def apply_vars(queryset) -> None:
            for var in queryset:
                val = (
                    crypto.decrypt(var.value_encrypted)
                    if var.is_secret and var.value_encrypted
                    else ("" if var.is_secret else var.value_plain)
                )
                ctx.values[var.key] = val
                if var.is_secret:
                    secret_keys.add(var.key)
                    if val:
                        ctx.secret_sources[var.key] = var
                    else:
                        ctx.secret_sources.pop(var.key, None)
                else:
                    secret_keys.discard(var.key)
                    ctx.secret_sources.pop(var.key, None)

        apply_vars(
            Variable.objects.filter(
                workspace_id=workspace_id,
                scope=VariableScope.GLOBAL,
                enabled=True,
            )
        )

        if collection_id:
            apply_vars(
                Variable.objects.filter(
                    workspace_id=workspace_id,
                    scope=VariableScope.COLLECTION,
                    collection_id=collection_id,
                    enabled=True,
                )
            )

        if environment_id:
            apply_vars(
                Variable.objects.filter(
                    workspace_id=workspace_id,
                    scope=VariableScope.ENVIRONMENT,
                    environment_id=environment_id,
                    enabled=True,
                )
            )

        if runtime_overrides:
            for key, (val, is_secret) in runtime_overrides.items():
                ctx.values[key] = val
                # Runtime values come from this run's own responses, not from storage.
                ctx.secret_sources.pop(key, None)
                if is_secret:
                    secret_keys.add(key)
                else:
                    secret_keys.discard(key)

        ctx.secret_keys = set(secret_keys)
        ctx.secret_values = [ctx.values[k] for k in secret_keys if ctx.values.get(k)]
        return ctx

    @staticmethod
    def resolve_text(text: str, ctx: VariableContext) -> str:
        """Single-pass template substitution (non-recursive to prevent expansion loops)."""
        if not text or "{{" not in text:
            return text

        def replacer(match: re.Match[str]) -> str:
            key = match.group(1)
            if key in ctx.values:
                ctx.resolved_count += 1
                source = ctx.secret_sources.get(key)
                if source is not None:
                    ctx.used_secret_variables[key] = source
                return ctx.values[key]
            ctx.unresolved.add(key)
            return match.group(0)

        return VAR_PATTERN.sub(replacer, text)

    @classmethod
    def resolve_value(cls, value: Any, ctx: VariableContext) -> Any:
        if isinstance(value, str):
            return cls.resolve_text(value, ctx)
        if isinstance(value, dict):
            return cls.resolve_dict(value, ctx)
        if isinstance(value, list):
            return [cls.resolve_value(item, ctx) for item in value]
        return value

    @classmethod
    def resolve_dict(cls, data: dict[str, Any], ctx: VariableContext) -> dict[str, Any]:
        return {k: cls.resolve_value(v, ctx) for k, v in data.items()}
