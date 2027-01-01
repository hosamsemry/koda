from django.db import models

from apps.core.models import TimeStampedModel
from apps.workspaces.models import Workspace


class HttpMethod(models.TextChoices):
    GET = "GET", "GET"
    POST = "POST", "POST"
    PUT = "PUT", "PUT"
    PATCH = "PATCH", "PATCH"
    DELETE = "DELETE", "DELETE"
    HEAD = "HEAD", "HEAD"
    OPTIONS = "OPTIONS", "OPTIONS"


class BodyType(models.TextChoices):
    NONE = "none", "None"
    JSON = "json", "JSON"
    FORM_DATA = "form_data", "Form Data"
    URLENCODED = "urlencoded", "URL Encoded"
    RAW = "raw", "Raw"
    BINARY = "binary", "Binary"


class AuthType(models.TextChoices):
    NONE = "none", "No Auth"
    BASIC = "basic", "Basic Auth"
    BEARER = "bearer", "Bearer Token"
    API_KEY = "api_key", "API Key"
    OAUTH2 = "oauth2", "OAuth 2.0"


class RequestHistory(TimeStampedModel):
    """Redacted execution snapshot and response metadata for auditing and rerunning requests."""

    workspace = models.ForeignKey(
        Workspace,
        on_delete=models.CASCADE,
        related_name="request_history",
    )
    api_request = models.ForeignKey(
        "collections.ApiRequest",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="history_entries",
    )
    environment = models.ForeignKey(
        "environments.Environment",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="history_entries",
    )
    method = models.CharField(max_length=10, choices=HttpMethod.choices, db_index=True)
    url = models.TextField()
    query_params = models.JSONField(default=list, blank=True)
    request_headers = models.JSONField(default=dict, blank=True)
    body_type = models.CharField(max_length=20, choices=BodyType.choices, default=BodyType.NONE)
    request_body = models.TextField(blank=True, default="")
    auth_type = models.CharField(max_length=20, choices=AuthType.choices, default=AuthType.NONE)

    status_code = models.PositiveSmallIntegerField(null=True, blank=True, db_index=True)
    status_text = models.CharField(max_length=120, blank=True, default="")
    response_headers = models.JSONField(default=dict, blank=True)
    response_body = models.TextField(blank=True, default="")
    response_body_truncated = models.BooleanField(default=False)
    response_content_type = models.CharField(max_length=255, blank=True, default="")
    response_size_bytes = models.PositiveIntegerField(default=0)
    response_time_ms = models.PositiveIntegerField(default=0)

    is_error = models.BooleanField(default=False, db_index=True)
    error_message = models.TextField(blank=True, default="")
    executed_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-executed_at"]
        indexes = [
            models.Index(fields=["workspace", "-executed_at"], name="hist_ws_exec_idx"),
            models.Index(fields=["workspace", "method", "-executed_at"], name="hist_ws_method_idx"),
            models.Index(
                fields=["workspace", "status_code", "-executed_at"], name="hist_ws_status_idx"
            ),
        ]

    def __str__(self) -> str:
        return f"{self.method} {self.url} ({self.status_code or 'ERR'})"
