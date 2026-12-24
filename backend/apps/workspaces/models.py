from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models

from apps.core.models import TimeStampedModel


class Workspace(TimeStampedModel):
    """Local switchable workspace scoping collections, environments, tests, and monitors."""

    name = models.CharField(max_length=120, unique=True)
    description = models.TextField(blank=True, default="")
    history_retention_days = models.PositiveIntegerField(
        default=30,
        validators=[MinValueValidator(1), MaxValueValidator(365)],
    )
    default_timeout_ms = models.PositiveIntegerField(
        default=30_000,
        validators=[MinValueValidator(1_000), MaxValueValidator(120_000)],
    )
    is_default = models.BooleanField(default=False, db_index=True)

    class Meta:
        ordering = ["-is_default", "created_at"]
        indexes = [
            models.Index(fields=["-is_default", "created_at"], name="ws_default_created_idx"),
        ]

    def __str__(self) -> str:
        return self.name
