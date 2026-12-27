from django.db import models

from apps.collections.models import Collection
from apps.core.models import TimeStampedModel
from apps.workspaces.models import Workspace


class Environment(TimeStampedModel):
    """Named variable set (Development, Staging, Production, etc.) inside a workspace."""

    workspace = models.ForeignKey(
        Workspace,
        on_delete=models.CASCADE,
        related_name="environments",
    )
    name = models.CharField(max_length=120)
    description = models.TextField(blank=True, default="")
    is_active = models.BooleanField(default=False, db_index=True)

    class Meta:
        ordering = ["name", "created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "name"],
                name="env_ws_name_uniq",
            ),
        ]
        indexes = [
            models.Index(fields=["workspace", "is_active"], name="env_ws_active_idx"),
        ]

    def __str__(self) -> str:
        return self.name


class VariableScope(models.TextChoices):
    GLOBAL = "global", "Global"
    COLLECTION = "collection", "Collection"
    ENVIRONMENT = "environment", "Environment"


class Variable(TimeStampedModel):
    """Scoped variable supporting Fernet encryption at rest for secrets."""

    workspace = models.ForeignKey(
        Workspace,
        on_delete=models.CASCADE,
        related_name="variables",
    )
    scope = models.CharField(max_length=20, choices=VariableScope.choices, db_index=True)
    collection = models.ForeignKey(
        Collection,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="variables",
    )
    environment = models.ForeignKey(
        Environment,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="variables",
    )
    key = models.CharField(max_length=160)
    value_plain = models.TextField(blank=True, default="")
    value_encrypted = models.TextField(blank=True, default="")
    is_secret = models.BooleanField(default=False)
    # Hosts (host[:port]) a secret value may be sent to. Unused for plain variables.
    allowed_hosts = models.JSONField(default=list, blank=True)
    enabled = models.BooleanField(default=True)

    class Meta:
        ordering = ["key", "created_at"]
        indexes = [
            models.Index(fields=["workspace", "scope"], name="var_ws_scope_idx"),
            models.Index(fields=["environment", "key"], name="var_env_key_idx"),
            models.Index(fields=["collection", "key"], name="var_col_key_idx"),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "key"],
                condition=models.Q(scope=VariableScope.GLOBAL),
                name="var_global_ws_key_uniq",
            ),
            models.UniqueConstraint(
                fields=["collection", "key"],
                condition=models.Q(scope=VariableScope.COLLECTION),
                name="var_col_key_uniq",
            ),
            models.UniqueConstraint(
                fields=["environment", "key"],
                condition=models.Q(scope=VariableScope.ENVIRONMENT),
                name="var_env_key_uniq",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.scope}:{self.key}"
