from django.db import models

from apps.core.models import TimeStampedModel
from apps.execution.models import AuthType, BodyType, HttpMethod
from apps.workspaces.models import Workspace


class Collection(TimeStampedModel):
    """Logical group of folders and saved API requests within a workspace."""

    workspace = models.ForeignKey(
        Workspace,
        on_delete=models.CASCADE,
        related_name="collections",
    )
    name = models.CharField(max_length=160)
    description = models.TextField(blank=True, default="")
    default_auth_type = models.CharField(
        max_length=20,
        choices=AuthType.choices,
        default=AuthType.NONE,
    )
    default_auth_config_encrypted = models.TextField(blank=True, default="")
    # Hosts (host[:port]) the stored default credentials may be sent to.
    default_auth_allowed_hosts = models.JSONField(default=list, blank=True)
    position = models.PositiveIntegerField(default=0, db_index=True)

    class Meta:
        ordering = ["position", "created_at"]
        indexes = [
            models.Index(fields=["workspace", "position"], name="col_ws_pos_idx"),
        ]

    def __str__(self) -> str:
        return self.name


class Folder(TimeStampedModel):
    """Nested folder inside a Collection for organizing API requests."""

    collection = models.ForeignKey(
        Collection,
        on_delete=models.CASCADE,
        related_name="folders",
    )
    parent = models.ForeignKey(
        "self",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="subfolders",
    )
    name = models.CharField(max_length=160)
    description = models.TextField(blank=True, default="")
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["position", "created_at"]
        indexes = [
            models.Index(fields=["collection", "parent", "position"], name="fld_col_par_pos_idx"),
        ]

    def __str__(self) -> str:
        return self.name


class ApiRequest(TimeStampedModel):
    """Saved API request definition with encrypted authentication credentials."""

    collection = models.ForeignKey(
        Collection,
        on_delete=models.CASCADE,
        related_name="requests",
    )
    folder = models.ForeignKey(
        Folder,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="requests",
    )
    name = models.CharField(max_length=200)
    description = models.TextField(blank=True, default="")
    method = models.CharField(max_length=10, choices=HttpMethod.choices, default=HttpMethod.GET)
    url = models.TextField(blank=True, default="")
    query_params = models.JSONField(default=list, blank=True)
    headers = models.JSONField(default=list, blank=True)
    body_type = models.CharField(max_length=20, choices=BodyType.choices, default=BodyType.NONE)
    body_raw = models.TextField(blank=True, default="")
    body_form = models.JSONField(default=list, blank=True)
    body_raw_content_type = models.CharField(max_length=120, blank=True, default="text/plain")
    auth_type = models.CharField(max_length=20, choices=AuthType.choices, default=AuthType.NONE)
    auth_config_encrypted = models.TextField(blank=True, default="")
    # Hosts (host[:port]) the stored credentials may be sent to.
    auth_allowed_hosts = models.JSONField(default=list, blank=True)
    timeout_ms = models.PositiveIntegerField(null=True, blank=True)
    follow_redirects = models.BooleanField(default=True)
    verify_ssl = models.BooleanField(default=True)
    position = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["position", "created_at"]
        indexes = [
            models.Index(fields=["collection", "folder", "position"], name="req_col_fld_pos_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.method} {self.name}"


class RequestExample(TimeStampedModel):
    """Saved redacted request/response example used in auto-generated API documentation."""

    request = models.ForeignKey(
        ApiRequest,
        on_delete=models.CASCADE,
        related_name="examples",
    )
    name = models.CharField(max_length=160)
    request_method = models.CharField(
        max_length=10, choices=HttpMethod.choices, default=HttpMethod.GET
    )
    request_url = models.TextField(blank=True, default="")
    request_headers = models.JSONField(default=dict, blank=True)
    request_body = models.TextField(blank=True, default="")
    response_status = models.PositiveSmallIntegerField(default=200)
    response_headers = models.JSONField(default=dict, blank=True)
    response_body = models.TextField(blank=True, default="")

    class Meta:
        ordering = ["created_at"]
        indexes = [
            models.Index(fields=["request", "created_at"], name="rex_req_created_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.request.name}: {self.name} ({self.response_status})"
