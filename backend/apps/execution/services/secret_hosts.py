"""Host approval for secrets that the server fills in on the caller's behalf.

Masking hides stored secrets when they are read back, but the server will still insert
the real value into an outgoing request. Without a check, anyone able to call the API
(or a request arriving in an imported collection) could point `{{db_password}}` or a
saved bearer token at a host of their choosing and read the secret from the other end.

Each stored secret therefore keeps a list of hosts it may be sent to. Sending it
anywhere else fails with `secret_host_confirmation_required` until the caller repeats
the request naming that host in `allow_secret_hosts`, which the UI does only after the
user confirms. Secrets typed into the request itself are the caller's own and are not
checked.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

from django.db import models
from rest_framework import status

from apps.core.exceptions import DomainError

MAX_ALLOWED_HOSTS = 50
_DEFAULT_PORTS = {"http": 80, "https": 443}

KIND_VARIABLE = "variable"
KIND_REQUEST_AUTH = "request_auth"
KIND_COLLECTION_AUTH = "collection_auth"


class SecretHostApprovalRequired(DomainError):
    status_code = status.HTTP_409_CONFLICT
    code = "secret_host_confirmation_required"


def host_key(url: str) -> str:
    """Normalise a URL (or bare host[:port]) to the `host[:port]` form approvals use."""
    raw = (url or "").strip()
    try:
        parts = urlsplit(raw if "://" in raw else f"//{raw}")
    except ValueError:
        return ""
    host = (parts.hostname or "").lower().rstrip(".")
    if not host:
        return ""
    try:
        port = parts.port
    except ValueError:
        port = None
    if ":" in host:
        host = f"[{host}]"
    if port is None or port == _DEFAULT_PORTS.get((parts.scheme or "").lower()):
        return host
    return f"{host}:{port}"


def literal_host_key(url: str) -> str:
    """`host_key` for URLs whose host part contains no {{variables}}, else ''."""
    raw = (url or "").strip()
    authority = raw.split("://", 1)[-1].split("/", 1)[0].split("?", 1)[0]
    if not authority or "{{" in authority or "}}" in authority:
        return ""
    return host_key(raw)


@dataclass
class GuardedSecret:
    """A stored secret taking part in an outgoing request."""

    kind: str
    name: str
    obj: models.Model
    field: str

    @property
    def allowed_hosts(self) -> list[str]:
        value = getattr(self.obj, self.field, None)
        return [str(h) for h in value] if isinstance(value, list) else []

    def describe(self) -> dict[str, Any]:
        return {"kind": self.kind, "name": self.name}

    def label(self) -> str:
        if self.kind == KIND_VARIABLE:
            return f"secret variable '{self.name}'"
        if self.kind == KIND_COLLECTION_AUTH:
            return f"default credentials of collection '{self.name}'"
        return f"saved credentials of request '{self.name}'"

    def approve(self, host: str) -> None:
        hosts = self.allowed_hosts
        if host in hosts:
            return
        hosts = [*hosts, host][-MAX_ALLOWED_HOSTS:]
        setattr(self.obj, self.field, hosts)
        # Queryset update: leaves updated_at and every other column untouched.
        type(self.obj).objects.filter(pk=self.obj.pk).update(**{self.field: hosts})


class SecretHostPolicy:
    @staticmethod
    def enforce(
        secrets: Iterable[GuardedSecret],
        url: str,
        approved_hosts: Iterable[str] = (),
    ) -> None:
        """Raise unless every secret may go to the URL's host; record fresh approvals."""
        host = host_key(url)
        pending = [s for s in secrets if host not in s.allowed_hosts]
        if not pending:
            return

        if host and host in {host_key(h) for h in approved_hosts}:
            for secret in pending:
                secret.approve(host)
            return

        names = ", ".join(s.label() for s in pending)
        raise SecretHostApprovalRequired(
            f"Not sent: {names} has not been approved for host '{host}'. "
            "Send the request from the request builder and confirm the host to allow it.",
            details={"host": host, "secrets": [s.describe() for s in pending]},
        )
