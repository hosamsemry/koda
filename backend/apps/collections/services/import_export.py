"""Native Koda JSON and Postman Collection v2.1 import/export services."""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import parse_qsl, urlparse

from django.db import transaction

from apps.collections.models import ApiRequest, Collection, Folder
from apps.collections.services.auth_crypto import (
    AUTH_SECRET_FIELDS,
    decrypt_auth_config,
    merge_and_encrypt_auth_config,
)
from apps.collections.services.collections import CollectionService
from apps.core.exceptions import DomainError
from apps.environments.models import Variable, VariableScope
from apps.execution.models import AuthType, BodyType, HttpMethod
from apps.workspaces.models import Workspace

POSTMAN_V21_SCHEMA = "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
KODA_EXPORT_VERSION = "1.0"
GETMAN_EXPORT_VERSION = KODA_EXPORT_VERSION
_PURE_VAR_TEMPLATE = re.compile(r"^\{\{\s*[A-Za-z0-9_.-]+\s*\}\}$")


def _sanitized_auth_for_export(encrypted: str) -> dict[str, Any]:
    """Export non-secret auth settings & pure {{var}} templates; never leak literal secrets."""
    raw = decrypt_auth_config(encrypted)
    sanitized: dict[str, Any] = {}
    for k, v in raw.items():
        if k in AUTH_SECRET_FIELDS:
            sanitized[k] = v if (isinstance(v, str) and _PURE_VAR_TEMPLATE.match(v.strip())) else ""
        else:
            sanitized[k] = v
    return sanitized


class CollectionTransferService:
    """Handles Native JSON and Postman Collection v2.1 export and import."""

    @staticmethod
    def export_native(collection: Collection) -> dict[str, Any]:
        folders = list(
            Folder.objects.filter(collection=collection).order_by("position", "created_at")
        )
        requests = list(
            ApiRequest.objects.filter(collection=collection).order_by("position", "created_at")
        )
        variables = list(
            Variable.objects.filter(collection=collection, scope=VariableScope.COLLECTION).order_by(
                "key"
            )
        )

        reqs_by_folder: dict[str | None, list[dict[str, Any]]] = {}
        for req in requests:
            key = str(req.folder_id) if req.folder_id else None
            reqs_by_folder.setdefault(key, []).append(
                {
                    "name": req.name,
                    "description": req.description,
                    "method": req.method,
                    "url": req.url,
                    "query_params": req.query_params,
                    "headers": req.headers,
                    "body_type": req.body_type,
                    "body_raw": req.body_raw,
                    "body_form": req.body_form,
                    "body_raw_content_type": req.body_raw_content_type,
                    "auth_type": req.auth_type,
                    "auth_config": _sanitized_auth_for_export(req.auth_config_encrypted),
                    "timeout_ms": req.timeout_ms,
                    "follow_redirects": req.follow_redirects,
                    "verify_ssl": req.verify_ssl,
                }
            )

        folders_by_parent: dict[str | None, list[Folder]] = {}
        for fld in folders:
            pkey = str(fld.parent_id) if fld.parent_id else None
            folders_by_parent.setdefault(pkey, []).append(fld)

        def serialize_folder(fld: Folder) -> dict[str, Any]:
            fid = str(fld.id)
            return {
                "name": fld.name,
                "description": fld.description,
                "folders": [serialize_folder(child) for child in folders_by_parent.get(fid, [])],
                "requests": reqs_by_folder.get(fid, []),
            }

        return {
            "koda_version": KODA_EXPORT_VERSION,
            "collection": {
                "name": collection.name,
                "description": collection.description,
                "default_auth_type": collection.default_auth_type,
                "default_auth_config": _sanitized_auth_for_export(
                    collection.default_auth_config_encrypted
                ),
                "variables": [
                    {
                        "key": v.key,
                        "value": "" if v.is_secret else v.value_plain,
                        "is_secret": v.is_secret,
                        "enabled": v.enabled,
                    }
                    for v in variables
                ],
                "folders": [serialize_folder(f) for f in folders_by_parent.get(None, [])],
                "requests": reqs_by_folder.get(None, []),
            },
        }

    @staticmethod
    def export_postman_v21(collection: Collection) -> dict[str, Any]:
        folders = list(
            Folder.objects.filter(collection=collection).order_by("position", "created_at")
        )
        requests = list(
            ApiRequest.objects.filter(collection=collection).order_by("position", "created_at")
        )
        variables = list(
            Variable.objects.filter(collection=collection, scope=VariableScope.COLLECTION).order_by(
                "key"
            )
        )

        reqs_by_folder: dict[str | None, list[ApiRequest]] = {}
        for req in requests:
            key = str(req.folder_id) if req.folder_id else None
            reqs_by_folder.setdefault(key, []).append(req)

        folders_by_parent: dict[str | None, list[Folder]] = {}
        for fld in folders:
            pkey = str(fld.parent_id) if fld.parent_id else None
            folders_by_parent.setdefault(pkey, []).append(fld)

        def build_items(parent_id: str | None) -> list[dict[str, Any]]:
            items: list[dict[str, Any]] = []
            for fld in folders_by_parent.get(parent_id, []):
                items.append(
                    {
                        "name": fld.name,
                        "description": fld.description,
                        "item": build_items(str(fld.id)),
                    }
                )
            for req in reqs_by_folder.get(parent_id, []):
                items.append(_to_postman_request_item(req))
            return items

        exported: dict[str, Any] = {
            "info": {
                "_postman_id": str(collection.id),
                "name": collection.name,
                "description": collection.description,
                "schema": POSTMAN_V21_SCHEMA,
            },
            "item": build_items(None),
            "variable": [
                {
                    "key": v.key,
                    "value": "" if v.is_secret else v.value_plain,
                    "type": "secret" if v.is_secret else "string",
                    "disabled": not v.enabled,
                }
                for v in variables
            ],
        }
        col_auth = _to_postman_auth(
            collection.default_auth_type,
            _sanitized_auth_for_export(collection.default_auth_config_encrypted),
        )
        if col_auth:
            exported["auth"] = col_auth
        return exported

    @classmethod
    @transaction.atomic
    def import_payload(cls, workspace: Workspace, payload: dict[str, Any]) -> Collection:
        """Auto-detect Native Koda/Getman JSON or Postman Collection v2.0/v2.1 and import."""
        if not isinstance(payload, dict):
            raise DomainError("Import payload must be a JSON object.", code="invalid_import")

        if (
            ("koda_version" in payload or "getman_version" in payload)
            and isinstance(payload.get("collection"), dict)
        ):
            return cls._import_native(workspace, payload["collection"])

        if "info" in payload and "item" in payload:
            return cls._import_postman(workspace, payload)

        raise DomainError(
            "Unrecognized collection format. "
            "Provide a Koda JSON or Postman Collection v2.1 file.",
            code="unsupported_import_format",
        )

    @classmethod
    def _import_native(cls, workspace: Workspace, data: dict[str, Any]) -> Collection:
        name = (str(data.get("name") or "").strip() or "Imported Collection")[:160]
        raw_col_auth = data.get("default_auth_config")
        collection = CollectionService.create_collection(
            workspace,
            {
                "name": name,
                "description": str(data.get("description") or ""),
                "default_auth_type": _safe_auth_type(data.get("default_auth_type")),
                "default_auth_config": raw_col_auth if isinstance(raw_col_auth, dict) else {},
            },
        )

        raw_vars = data.get("variables")
        cls._import_variables(workspace, collection, raw_vars if isinstance(raw_vars, list) else [])

        def _safe_timeout(val: Any) -> int | None:
            if val is None or isinstance(val, bool):
                return None
            try:
                num = int(val)
            except (TypeError, ValueError):
                return None
            if 1_000 <= num <= 120_000:
                return num
            return None

        def walk_folders(folder_list: Any, parent: Folder | None) -> None:
            if not isinstance(folder_list, list):
                return
            for idx, entry in enumerate(folder_list):
                if not isinstance(entry, dict):
                    continue
                fld = Folder.objects.create(
                    collection=collection,
                    parent=parent,
                    name=(str(entry.get("name") or "").strip() or "Folder")[:160],
                    description=str(entry.get("description") or ""),
                    position=idx,
                )
                walk_folders(entry.get("folders"), fld)
                walk_requests(entry.get("requests"), fld)

        def walk_requests(req_list: Any, folder: Folder | None) -> None:
            if not isinstance(req_list, list):
                return
            for idx, entry in enumerate(req_list):
                if not isinstance(entry, dict):
                    continue
                raw_auth = entry.get("auth_config")
                ApiRequest.objects.create(
                    collection=collection,
                    folder=folder,
                    name=(str(entry.get("name") or "").strip() or "Request")[:200],
                    description=str(entry.get("description") or ""),
                    method=_safe_method(entry.get("method")),
                    url=str(entry.get("url") or ""),
                    query_params=_clean_kv_list(entry.get("query_params")),
                    headers=_clean_kv_list(entry.get("headers")),
                    body_type=_safe_body_type(entry.get("body_type")),
                    body_raw=str(entry.get("body_raw") or ""),
                    body_form=_clean_kv_list(entry.get("body_form")),
                    body_raw_content_type=str(
                        entry.get("body_raw_content_type") or "text/plain"
                    )[:120],
                    auth_type=_safe_auth_type(entry.get("auth_type")),
                    auth_config_encrypted=merge_and_encrypt_auth_config(
                        raw_auth if isinstance(raw_auth, dict) else {}
                    ),
                    timeout_ms=_safe_timeout(entry.get("timeout_ms")),
                    follow_redirects=bool(entry.get("follow_redirects", True)),
                    verify_ssl=bool(entry.get("verify_ssl", True)),
                    position=idx,
                )

        walk_folders(data.get("folders"), None)
        walk_requests(data.get("requests"), None)
        return collection

    @classmethod
    def _import_postman(cls, workspace: Workspace, data: dict[str, Any]) -> Collection:
        info = data.get("info") if isinstance(data.get("info"), dict) else {}
        name = str(info.get("name") or "Imported Postman Collection").strip()[:160]
        raw_desc = info.get("description", "")
        description = (
            raw_desc.get("content", "") if isinstance(raw_desc, dict) else str(raw_desc or "")
        )

        auth_type, auth_cfg = _from_postman_auth(data.get("auth"))
        collection = CollectionService.create_collection(
            workspace,
            {
                "name": name,
                "description": description,
                "default_auth_type": auth_type,
                "default_auth_config": auth_cfg,
            },
        )

        raw_vars = data.get("variable") or []
        if isinstance(raw_vars, list):
            normalized_vars = [
                {
                    "key": str(v.get("key") or ""),
                    "value": str(v.get("value") or ""),
                    "is_secret": str(v.get("type") or "").lower() == "secret",
                    "enabled": not bool(v.get("disabled", False)),
                }
                for v in raw_vars
                if isinstance(v, dict) and v.get("key")
            ]
            cls._import_variables(workspace, collection, normalized_vars)

        def walk_items(items: list[Any], parent_folder: Folder | None) -> None:
            folder_pos = 0
            req_pos = 0
            for entry in items:
                if not isinstance(entry, dict):
                    continue
                if "item" in entry and isinstance(entry["item"], list) and "request" not in entry:
                    f_desc = entry.get("description", "")
                    fld = Folder.objects.create(
                        collection=collection,
                        parent=parent_folder,
                        name=str(entry.get("name") or "Folder").strip()[:160],
                        description=(
                            f_desc.get("content", "")
                            if isinstance(f_desc, dict)
                            else str(f_desc or "")
                        ),
                        position=folder_pos,
                    )
                    folder_pos += 1
                    walk_items(entry["item"], fld)
                elif "request" in entry:
                    _create_request_from_postman(collection, parent_folder, entry, req_pos)
                    req_pos += 1

        if isinstance(data.get("item"), list):
            walk_items(data["item"], None)

        return collection

    @staticmethod
    def _import_variables(
        workspace: Workspace,
        collection: Collection,
        variables: list[Any],
    ) -> None:
        from apps.core.services.crypto import EncryptionService

        crypto = EncryptionService()
        deduped: dict[str, tuple[str, bool, bool]] = {}
        for entry in variables:
            if not isinstance(entry, dict):
                continue
            key = str(entry.get("key") or "").strip()[:160]
            if not key:
                continue
            deduped[key] = (
                str(entry.get("value") or ""),
                bool(entry.get("is_secret", False)),
                bool(entry.get("enabled", True)),
            )

        for key, (raw_val, is_secret, enabled) in deduped.items():
            Variable.objects.create(
                workspace=workspace,
                scope=VariableScope.COLLECTION,
                collection=collection,
                key=key,
                value_plain="" if is_secret else raw_val,
                value_encrypted=crypto.encrypt(raw_val) if is_secret and raw_val else "",
                is_secret=is_secret,
                enabled=enabled,
            )


def _safe_method(val: Any) -> str:
    m = str(val or "GET").upper()
    return m if m in HttpMethod.values else HttpMethod.GET


def _safe_body_type(val: Any) -> str:
    b = str(val or BodyType.NONE).lower()
    return b if b in BodyType.values else BodyType.NONE


def _safe_auth_type(val: Any) -> str:
    a = str(val or AuthType.NONE).lower()
    return a if a in AuthType.values else AuthType.NONE


def _clean_kv_list(items: Any) -> list[dict[str, Any]]:
    if not isinstance(items, list):
        return []
    result: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        key = str(item.get("key") or "")
        val = str(item.get("value") or "")
        enabled = bool(item.get("enabled", not bool(item.get("disabled", False))))
        if key or val:
            result.append({"key": key, "value": val, "enabled": enabled})
    return result


def _to_postman_request_item(req: ApiRequest) -> dict[str, Any]:
    parsed = urlparse(req.url)
    host_parts = parsed.hostname.split(".") if parsed.hostname else []
    path_parts = [p for p in parsed.path.split("/") if p]
    query_items = [
        {
            "key": p.get("key", ""),
            "value": p.get("value", ""),
            "disabled": not bool(p.get("enabled", True)),
        }
        for p in (req.query_params or [])
        if isinstance(p, dict) and p.get("key")
    ]

    url_obj: dict[str, Any] = {"raw": req.url}
    if parsed.scheme:
        url_obj["protocol"] = parsed.scheme
    if host_parts:
        url_obj["host"] = host_parts
    try:
        parsed_port = parsed.port
    except ValueError:
        parsed_port = None
    if parsed_port:
        url_obj["port"] = str(parsed_port)
    if path_parts:
        url_obj["path"] = path_parts
    if query_items:
        url_obj["query"] = query_items

    headers = [
        {
            "key": h.get("key", ""),
            "value": h.get("value", ""),
            "disabled": not bool(h.get("enabled", True)),
        }
        for h in (req.headers or [])
        if isinstance(h, dict) and h.get("key")
    ]

    pm_request: dict[str, Any] = {
        "method": req.method,
        "header": headers,
        "url": url_obj,
        "description": req.description,
    }

    body_obj = _to_postman_body(req)
    if body_obj is not None:
        pm_request["body"] = body_obj

    auth_obj = _to_postman_auth(
        req.auth_type, _sanitized_auth_for_export(req.auth_config_encrypted)
    )
    if auth_obj is not None:
        pm_request["auth"] = auth_obj

    return {"name": req.name, "request": pm_request, "response": []}


def _to_postman_body(req: ApiRequest) -> dict[str, Any] | None:
    if req.body_type == BodyType.NONE:
        return None
    if req.body_type == BodyType.JSON:
        return {
            "mode": "raw",
            "raw": req.body_raw,
            "options": {"raw": {"language": "json"}},
        }
    if req.body_type == BodyType.RAW:
        return {"mode": "raw", "raw": req.body_raw}
    if req.body_type == BodyType.URLENCODED:
        return {
            "mode": "urlencoded",
            "urlencoded": [
                {
                    "key": r.get("key", ""),
                    "value": r.get("value", ""),
                    "disabled": not bool(r.get("enabled", True)),
                }
                for r in (req.body_form or [])
                if isinstance(r, dict) and r.get("key")
            ],
        }
    if req.body_type == BodyType.FORM_DATA:
        return {
            "mode": "formdata",
            "formdata": [
                {
                    "key": r.get("key", ""),
                    "value": r.get("value", ""),
                    "type": "text",
                    "disabled": not bool(r.get("enabled", True)),
                }
                for r in (req.body_form or [])
                if isinstance(r, dict) and r.get("key")
            ],
        }
    return None


def _to_postman_auth(auth_type: str, cfg: dict[str, Any]) -> dict[str, Any] | None:
    if auth_type == AuthType.NONE:
        return None
    if auth_type == AuthType.BEARER:
        return {
            "type": "bearer",
            "bearer": [{"key": "token", "value": cfg.get("token", ""), "type": "string"}],
        }
    if auth_type == AuthType.BASIC:
        return {
            "type": "basic",
            "basic": [
                {"key": "username", "value": cfg.get("username", ""), "type": "string"},
                {"key": "password", "value": cfg.get("password", ""), "type": "string"},
            ],
        }
    if auth_type == AuthType.API_KEY:
        return {
            "type": "apikey",
            "apikey": [
                {"key": "key", "value": cfg.get("key", ""), "type": "string"},
                {"key": "value", "value": cfg.get("value", ""), "type": "string"},
                {"key": "in", "value": cfg.get("add_to", "header"), "type": "string"},
            ],
        }
    if auth_type == AuthType.OAUTH2:
        return {
            "type": "oauth2",
            "oauth2": [
                {"key": "accessToken", "value": cfg.get("access_token", ""), "type": "string"},
                {
                    "key": "headerPrefix",
                    "value": cfg.get("header_prefix", "Bearer"),
                    "type": "string",
                },
            ],
        }
    return None


def _from_postman_auth(auth_obj: Any) -> tuple[str, dict[str, Any]]:
    if not isinstance(auth_obj, dict):
        return AuthType.NONE, {}
    kind = str(auth_obj.get("type") or "noauth").lower()

    def kv_to_dict(items: Any) -> dict[str, str]:
        if isinstance(items, dict):
            return {str(k): str(v) for k, v in items.items()}
        if not isinstance(items, list):
            return {}
        return {
            str(i.get("key")): str(i.get("value", ""))
            for i in items
            if isinstance(i, dict) and i.get("key")
        }

    if kind == "bearer":
        kv = kv_to_dict(auth_obj.get("bearer"))
        return AuthType.BEARER, {"token": kv.get("token", ""), "prefix": "Bearer"}
    if kind == "basic":
        kv = kv_to_dict(auth_obj.get("basic"))
        return AuthType.BASIC, {
            "username": kv.get("username", ""),
            "password": kv.get("password", ""),
        }
    if kind == "apikey":
        kv = kv_to_dict(auth_obj.get("apikey"))
        return AuthType.API_KEY, {
            "key": kv.get("key", ""),
            "value": kv.get("value", ""),
            "add_to": kv.get("in", "header"),
        }
    if kind == "oauth2":
        kv = kv_to_dict(auth_obj.get("oauth2"))
        return AuthType.OAUTH2, {
            "access_token": kv.get("accessToken", ""),
            "header_prefix": kv.get("headerPrefix", "Bearer"),
        }
    return AuthType.NONE, {}


def _reconstruct_postman_url(pm_url: dict[str, Any]) -> str:
    """Reconstruct URL string from structured Postman v2.1 url object when `raw` is omitted."""
    host = pm_url.get("host")
    host_str = ".".join(str(p) for p in host) if isinstance(host, list) else str(host or "")
    if not host_str:
        return ""
    protocol = str(pm_url.get("protocol") or "https")
    port = str(pm_url.get("port") or "")
    path = pm_url.get("path")
    path_str = (
        "/".join(str(p).lstrip("/") for p in path)
        if isinstance(path, list)
        else str(path or "").lstrip("/")
    )
    authority = f"{host_str}:{port}" if port else host_str
    return f"{protocol}://{authority}/{path_str}" if path_str else f"{protocol}://{authority}"


def _create_request_from_postman(
    collection: Collection,
    folder: Folder | None,
    entry: dict[str, Any],
    position: int,
) -> ApiRequest:
    pm_req = entry.get("request")
    if isinstance(pm_req, str):
        return ApiRequest.objects.create(
            collection=collection,
            folder=folder,
            name=str(entry.get("name") or "Request").strip()[:200],
            method=HttpMethod.GET,
            url=pm_req,
            position=position,
        )

    if not isinstance(pm_req, dict):
        pm_req = {}

    raw_url = ""
    query_params: list[dict[str, Any]] = []
    pm_url = pm_req.get("url")
    if isinstance(pm_url, str):
        raw_url = pm_url
    elif isinstance(pm_url, dict):
        raw_url = str(pm_url.get("raw") or "")
        if not raw_url:
            raw_url = _reconstruct_postman_url(pm_url)
        if isinstance(pm_url.get("query"), list):
            query_params = _clean_kv_list(pm_url["query"])
            # Strip query string from raw_url when Postman already lists query items separately
            if query_params and "?" in raw_url:
                raw_url = raw_url.split("?", 1)[0]
        elif "?" in raw_url:
            base, qs = raw_url.split("?", 1)
            raw_url = base
            query_params = [{"key": k, "value": v, "enabled": True} for k, v in parse_qsl(qs)]

    headers = _clean_kv_list(pm_req.get("header"))

    body_type = BodyType.NONE
    body_raw = ""
    body_form: list[dict[str, Any]] = []
    body_raw_content_type = "text/plain"

    pm_body = pm_req.get("body")
    if isinstance(pm_body, dict):
        mode = str(pm_body.get("mode") or "").lower()
        if mode == "raw":
            body_raw = str(pm_body.get("raw") or "")
            opts = pm_body.get("options")
            raw_opts = opts.get("raw") if isinstance(opts, dict) else None
            lang = raw_opts.get("language", "") if isinstance(raw_opts, dict) else ""
            if str(lang).lower() == "json":
                body_type = BodyType.JSON
            else:
                body_type = BodyType.RAW
                if str(lang).lower() == "xml":
                    body_raw_content_type = "application/xml"
                elif str(lang).lower() == "html":
                    body_raw_content_type = "text/html"
        elif mode == "urlencoded":
            body_type = BodyType.URLENCODED
            body_form = _clean_kv_list(pm_body.get("urlencoded"))
        elif mode == "formdata":
            body_type = BodyType.FORM_DATA
            body_form = _clean_kv_list(pm_body.get("formdata"))

    auth_type, auth_cfg = _from_postman_auth(pm_req.get("auth"))
    raw_desc = pm_req.get("description", "")
    description = raw_desc.get("content", "") if isinstance(raw_desc, dict) else str(raw_desc or "")

    return ApiRequest.objects.create(
        collection=collection,
        folder=folder,
        name=str(entry.get("name") or "Request").strip()[:200],
        description=description,
        method=_safe_method(pm_req.get("method")),
        url=raw_url,
        query_params=query_params,
        headers=headers,
        body_type=body_type,
        body_raw=body_raw,
        body_form=body_form,
        body_raw_content_type=body_raw_content_type,
        auth_type=auth_type,
        auth_config_encrypted=merge_and_encrypt_auth_config(auth_cfg),
        position=position,
    )
