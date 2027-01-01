"""Native Koda JSON and Postman Collection v2.1 import/export services."""

from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse

from django.db import transaction

from apps.collections.models import ApiRequest, Collection, Folder
from apps.collections.services.auth_crypto import (
    AUTH_SECRET_FIELDS,
    decrypt_auth_config,
    merge_and_encrypt_auth_config,
    normalize_auth_config_dict,
)
from apps.collections.services.collections import MAX_FOLDER_DEPTH, CollectionService
from apps.core.exceptions import DomainError
from apps.core.services.crypto import (
    REDACTED_VALUE,
    is_pure_template,
    is_sensitive_key,
    redact_url_query,
    scrub_urls_in_text,
)
from apps.environments.models import Variable, VariableScope
from apps.execution.models import AuthType, BodyType, HttpMethod
from apps.testing.models import (
    Assertion,
    AssertionOperator,
    AssertionTarget,
    ExtractorSource,
    VariableExtractor,
)
from apps.workspaces.models import Workspace

POSTMAN_V21_SCHEMA = "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
KODA_EXPORT_VERSION = "1.0"
GETMAN_EXPORT_VERSION = KODA_EXPORT_VERSION
_PURE_VAR_TEMPLATE = re.compile(r"^\{\{\s*[A-Za-z0-9_.-]+\s*\}\}$")
_BEARER_RE = re.compile(r"(Bearer\s+)[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE)
_BASIC_RE = re.compile(r"(Basic\s+)[A-Za-z0-9+/=]+", re.IGNORECASE)

MAX_IMPORT_BYTES = 5 * 1024 * 1024
MAX_IMPORT_DEPTH = MAX_FOLDER_DEPTH
MAX_IMPORT_FOLDERS = 500
MAX_IMPORT_REQUESTS = 2000
MAX_IMPORT_VARIABLES = 500


def _scrub_export_text(text: str) -> str:
    """Scrub Bearer/Basic tokens and URLs in text while preserving pure {{var}} templates."""
    if not text or is_pure_template(text):
        return text
    sanitized = _BEARER_RE.sub(rf"\1{REDACTED_VALUE}", text)
    sanitized = _BASIC_RE.sub(rf"\1{REDACTED_VALUE}", sanitized)
    return scrub_urls_in_text(sanitized)


def _safe_auth_config_dict(raw: Any) -> dict[str, str]:
    """Normalize imported auth_config dicts, converting validation errors to DomainError."""
    if not isinstance(raw, dict):
        return {}
    try:
        return normalize_auth_config_dict(raw)
    except ValueError as exc:
        raise DomainError(str(exc), code="invalid_import") from exc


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


def _redact_json_for_export(value: Any, depth: int = 0) -> Any:
    """Recursively redact sensitive keys and tokens/URLs while preserving {{var}} templates."""
    if depth > 40:
        return value
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for k, v in value.items():
            if is_sensitive_key(str(k)):
                if isinstance(v, str) and is_pure_template(v):
                    out[k] = v
                elif v in ("", None):
                    out[k] = v
                else:
                    out[k] = REDACTED_VALUE
            else:
                out[k] = _redact_json_for_export(v, depth + 1)
        return out
    if isinstance(value, list):
        return [_redact_json_for_export(item, depth + 1) for item in value]
    if isinstance(value, str):
        return _scrub_export_text(value)
    return value


def _redact_kv_list_for_export(items: Any) -> list[dict[str, Any]]:
    if not isinstance(items, list):
        return []
    out: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        key = str(item.get("key") or "")
        val = str(item.get("value") or "")
        enabled = bool(item.get("enabled", True))
        if is_sensitive_key(key) and val and not is_pure_template(val):
            val = REDACTED_VALUE
        entry: dict[str, Any] = {"key": key, "value": val, "enabled": enabled}
        if str(item.get("field_type") or "").lower() == "file":
            entry["field_type"] = "file"
        out.append(entry)
    return out


def _redact_body_raw_for_export(body_type: str, body_raw: str) -> str:
    if not body_raw or not body_raw.strip():
        return body_raw
    # 1. JSON body redaction (for both BodyType.JSON and parseable JSON in BodyType.RAW)
    try:
        parsed = json.loads(body_raw)
    except ValueError:
        parsed = None
    if isinstance(parsed, (dict, list)):
        return json.dumps(_redact_json_for_export(parsed), indent=2)
    # 2. Form-urlencoded key=value body redaction (preserving pure {{var}} templates)
    if "=" in body_raw and "\n" not in body_raw.strip():
        pairs = parse_qsl(body_raw, keep_blank_values=True)
        if pairs and any(is_sensitive_key(k) for k, _ in pairs):
            redacted_pairs = [
                (
                    k,
                    REDACTED_VALUE
                    if (is_sensitive_key(k) and v and not is_pure_template(v))
                    else _scrub_export_text(v),
                )
                for k, v in pairs
            ]
            return urlencode(redacted_pairs, doseq=True, safe="{}")
    # 3. Free-form raw or invalid/templated JSON text: scrub Bearer/Basic tokens and URLs
    return _scrub_export_text(body_raw)


class CollectionTransferService:
    """Handles Native JSON and Postman Collection v2.1 export and import."""

    @staticmethod
    def export_native(collection: Collection) -> dict[str, Any]:
        folders = list(
            Folder.objects.filter(collection=collection).order_by("position", "created_at")
        )
        requests = list(
            ApiRequest.objects.filter(collection=collection)
            .prefetch_related("assertions", "extractors")
            .order_by("position", "created_at")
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
                    "url": redact_url_query(req.url),
                    "query_params": _redact_kv_list_for_export(req.query_params),
                    "headers": _redact_kv_list_for_export(req.headers),
                    "body_type": req.body_type,
                    "body_raw": _redact_body_raw_for_export(req.body_type, req.body_raw),
                    "body_form": _redact_kv_list_for_export(req.body_form),
                    "body_raw_content_type": req.body_raw_content_type,
                    "auth_type": req.auth_type,
                    "auth_config": _sanitized_auth_for_export(req.auth_config_encrypted),
                    "timeout_ms": req.timeout_ms,
                    "follow_redirects": req.follow_redirects,
                    "verify_ssl": req.verify_ssl,
                    "assertions": [
                        {
                            "target": a.target,
                            "property": a.property,
                            "operator": a.operator,
                            "expected_value": a.expected_value,
                            "enabled": a.enabled,
                            "position": a.position,
                        }
                        for a in req.assertions.all()
                    ],
                    "extractors": [
                        {
                            "source": e.source,
                            "expression": e.expression,
                            "target_variable": e.target_variable,
                            "is_secret": e.is_secret,
                            "enabled": e.enabled,
                        }
                        for e in req.extractors.all()
                    ],
                }
            )

        folders_by_parent: dict[str | None, list[Folder]] = {}
        for fld in folders:
            pkey = str(fld.parent_id) if fld.parent_id else None
            folders_by_parent.setdefault(pkey, []).append(fld)

        visited_folders: set[str] = set()

        def serialize_folder(fld: Folder, depth: int = 1) -> dict[str, Any]:
            fid = str(fld.id)
            if depth > MAX_IMPORT_DEPTH or fid in visited_folders:
                return {
                    "name": fld.name,
                    "description": fld.description,
                    "folders": [],
                    "requests": reqs_by_folder.get(fid, []),
                }
            visited_folders.add(fid)
            return {
                "name": fld.name,
                "description": fld.description,
                "folders": [
                    serialize_folder(child, depth + 1) for child in folders_by_parent.get(fid, [])
                ],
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
                "folders": [serialize_folder(f, 1) for f in folders_by_parent.get(None, [])],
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

        visited_folders: set[str] = set()

        def build_items(parent_id: str | None, depth: int = 1) -> list[dict[str, Any]]:
            items: list[dict[str, Any]] = []
            if depth <= MAX_IMPORT_DEPTH:
                for fld in folders_by_parent.get(parent_id, []):
                    fid = str(fld.id)
                    if fid in visited_folders:
                        continue
                    visited_folders.add(fid)
                    items.append(
                        {
                            "name": fld.name,
                            "description": fld.description,
                            "item": build_items(fid, depth + 1),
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
            "item": build_items(None, 1),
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

        if len(json.dumps(payload, default=str).encode("utf-8")) > MAX_IMPORT_BYTES:
            max_mb = MAX_IMPORT_BYTES // (1024 * 1024)
            raise DomainError(
                f"Import payload exceeds maximum allowed size ({max_mb} MB).",
                code="import_too_large",
            )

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
        raw_col_auth = _safe_auth_config_dict(data.get("default_auth_config"))
        collection = CollectionService.create_collection(
            workspace,
            {
                "name": name,
                "description": str(data.get("description") or ""),
                "default_auth_type": _safe_auth_type(data.get("default_auth_type")),
                "default_auth_config": raw_col_auth,
            },
        )

        raw_vars = data.get("variables")
        cls._import_variables(workspace, collection, raw_vars if isinstance(raw_vars, list) else [])

        counts = {"folders": 0, "requests": 0}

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

        def walk_folders(folder_list: Any, parent: Folder | None, depth: int = 1) -> None:
            if not isinstance(folder_list, list):
                return
            if depth > MAX_IMPORT_DEPTH:
                raise DomainError(
                    f"Collection folder nesting exceeds maximum depth ({MAX_IMPORT_DEPTH}).",
                    code="import_depth_exceeded",
                )
            for idx, entry in enumerate(folder_list):
                if not isinstance(entry, dict):
                    continue
                counts["folders"] += 1
                if counts["folders"] > MAX_IMPORT_FOLDERS:
                    raise DomainError(
                        f"Import exceeds maximum allowed folders ({MAX_IMPORT_FOLDERS}).",
                        code="import_limit_exceeded",
                    )
                fld = Folder.objects.create(
                    collection=collection,
                    parent=parent,
                    name=(str(entry.get("name") or "").strip() or "Folder")[:160],
                    description=str(entry.get("description") or ""),
                    position=idx,
                )
                walk_folders(entry.get("folders"), fld, depth + 1)
                walk_requests(entry.get("requests"), fld)

        def walk_requests(req_list: Any, folder: Folder | None) -> None:
            if not isinstance(req_list, list):
                return
            for idx, entry in enumerate(req_list):
                if not isinstance(entry, dict):
                    continue
                counts["requests"] += 1
                if counts["requests"] > MAX_IMPORT_REQUESTS:
                    raise DomainError(
                        f"Import exceeds maximum allowed requests ({MAX_IMPORT_REQUESTS}).",
                        code="import_limit_exceeded",
                    )
                raw_auth = _safe_auth_config_dict(entry.get("auth_config"))
                api_req = ApiRequest.objects.create(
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
                    body_form=_clean_kv_list(entry.get("body_form"), preserve_field_type=True),
                    body_raw_content_type=str(
                        entry.get("body_raw_content_type") or "text/plain"
                    )[:120],
                    auth_type=_safe_auth_type(entry.get("auth_type")),
                    auth_config_encrypted=merge_and_encrypt_auth_config(raw_auth),
                    timeout_ms=_safe_timeout(entry.get("timeout_ms")),
                    follow_redirects=bool(entry.get("follow_redirects", True)),
                    verify_ssl=bool(entry.get("verify_ssl", True)),
                    position=idx,
                )
                _import_request_rules(api_req, entry.get("assertions"), entry.get("extractors"))

        walk_folders(data.get("folders"), None, 1)
        walk_requests(data.get("requests"), None)
        return collection

    @classmethod
    def _import_postman(cls, workspace: Workspace, data: dict[str, Any]) -> Collection:
        info = data.get("info") if isinstance(data.get("info"), dict) else {}
        name = (str(info.get("name") or "").strip() or "Imported Postman Collection")[:160]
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

        counts = {"folders": 0, "requests": 0}

        def walk_items(items: list[Any], parent_folder: Folder | None, depth: int = 1) -> None:
            if depth > MAX_IMPORT_DEPTH:
                raise DomainError(
                    f"Collection folder nesting exceeds maximum depth ({MAX_IMPORT_DEPTH}).",
                    code="import_depth_exceeded",
                )
            folder_pos = 0
            req_pos = 0
            for entry in items:
                if not isinstance(entry, dict):
                    continue
                if (
                    "item" in entry
                    and isinstance(entry["item"], list)
                    and entry.get("request") is None
                ):
                    counts["folders"] += 1
                    if counts["folders"] > MAX_IMPORT_FOLDERS:
                        raise DomainError(
                            f"Import exceeds maximum allowed folders ({MAX_IMPORT_FOLDERS}).",
                            code="import_limit_exceeded",
                        )
                    f_desc = entry.get("description", "")
                    fld = Folder.objects.create(
                        collection=collection,
                        parent=parent_folder,
                        name=(str(entry.get("name") or "").strip() or "Folder")[:160],
                        description=(
                            f_desc.get("content", "")
                            if isinstance(f_desc, dict)
                            else str(f_desc or "")
                        ),
                        position=folder_pos,
                    )
                    folder_pos += 1
                    walk_items(entry["item"], fld, depth + 1)
                elif entry.get("request") is not None:
                    counts["requests"] += 1
                    if counts["requests"] > MAX_IMPORT_REQUESTS:
                        raise DomainError(
                            f"Import exceeds maximum allowed requests ({MAX_IMPORT_REQUESTS}).",
                            code="import_limit_exceeded",
                        )
                    _create_request_from_postman(collection, parent_folder, entry, req_pos)
                    req_pos += 1

        if isinstance(data.get("item"), list):
            walk_items(data["item"], None, 1)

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
            if key not in deduped and len(deduped) >= MAX_IMPORT_VARIABLES:
                raise DomainError(
                    f"Import exceeds maximum allowed variables ({MAX_IMPORT_VARIABLES}).",
                    code="import_limit_exceeded",
                )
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


def _import_request_rules(
    api_req: ApiRequest,
    raw_assertions: Any,
    raw_extractors: Any,
) -> None:
    if isinstance(raw_assertions, list):
        for idx, item in enumerate(raw_assertions[:200]):
            if not isinstance(item, dict):
                continue
            target = str(item.get("target") or "")
            operator = str(item.get("operator") or "")
            if target not in AssertionTarget.values or operator not in AssertionOperator.values:
                continue
            raw_pos = item.get("position", idx)
            pos = (
                int(raw_pos)
                if isinstance(raw_pos, int)
                and not isinstance(raw_pos, bool)
                and 0 <= raw_pos <= 2_147_483_647
                else idx
            )
            Assertion.objects.create(
                request=api_req,
                target=target,
                property=str(item.get("property") or "")[:255],
                operator=operator,
                expected_value=str(item.get("expected_value") or ""),
                enabled=bool(item.get("enabled", True)),
                position=pos,
            )
    if isinstance(raw_extractors, list):
        for item in raw_extractors[:200]:
            if not isinstance(item, dict):
                continue
            source = str(item.get("source") or "")
            target_var = str(item.get("target_variable") or "").strip()[:160]
            if source not in ExtractorSource.values or not target_var:
                continue
            VariableExtractor.objects.create(
                request=api_req,
                source=source,
                expression=str(item.get("expression") or "")[:255],
                target_variable=target_var,
                is_secret=bool(item.get("is_secret", False)),
                enabled=bool(item.get("enabled", True)),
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


def _clean_kv_list(items: Any, *, preserve_field_type: bool = False) -> list[dict[str, Any]]:
    if not isinstance(items, list):
        return []
    result: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        key = str(item.get("key") or "")
        val = str(item.get("value") or "")
        enabled = bool(item.get("enabled", not bool(item.get("disabled", False))))
        raw_type = str(item.get("field_type") or item.get("type") or "").lower()
        is_file = preserve_field_type and raw_type == "file"
        if key or val or is_file:
            entry: dict[str, Any] = {"key": key, "value": "" if is_file else val, "enabled": enabled}
            if is_file:
                entry["field_type"] = "file"
            result.append(entry)
    return result


def _to_postman_request_item(req: ApiRequest) -> dict[str, Any]:
    safe_url = redact_url_query(req.url)
    try:
        parsed = urlparse(safe_url)
        parsed_hostname = parsed.hostname
    except ValueError:
        parsed = None
        parsed_hostname = None
    host_parts = parsed_hostname.split(".") if parsed_hostname else []
    path_parts = [p for p in parsed.path.split("/") if p] if parsed is not None else []
    query_items = [
        {
            "key": p["key"],
            "value": p["value"],
            "disabled": not p["enabled"],
        }
        for p in _redact_kv_list_for_export(req.query_params)
        if p["key"]
    ]

    url_obj: dict[str, Any] = {"raw": safe_url}
    if parsed is not None and parsed.scheme:
        url_obj["protocol"] = parsed.scheme
    if host_parts:
        url_obj["host"] = host_parts
    parsed_port = None
    if parsed is not None:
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
            "key": h["key"],
            "value": h["value"],
            "disabled": not h["enabled"],
        }
        for h in _redact_kv_list_for_export(req.headers)
        if h["key"]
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
            "raw": _redact_body_raw_for_export(req.body_type, req.body_raw),
            "options": {"raw": {"language": "json"}},
        }
    if req.body_type == BodyType.RAW:
        return {
            "mode": "raw",
            "raw": _redact_body_raw_for_export(req.body_type, req.body_raw),
        }
    if req.body_type == BodyType.URLENCODED:
        return {
            "mode": "urlencoded",
            "urlencoded": [
                {
                    "key": r["key"],
                    "value": r["value"],
                    "disabled": not r["enabled"],
                }
                for r in _redact_kv_list_for_export(req.body_form)
                if r["key"]
            ],
        }
    if req.body_type == BodyType.FORM_DATA:
        return {
            "mode": "formdata",
            "formdata": [
                (
                    {
                        "key": r["key"],
                        "type": "file",
                        "src": "",
                        "disabled": not r["enabled"],
                    }
                    if r.get("field_type") == "file"
                    else {
                        "key": r["key"],
                        "value": r["value"],
                        "type": "text",
                        "disabled": not r["enabled"],
                    }
                )
                for r in _redact_kv_list_for_export(req.body_form)
                if r["key"]
            ],
        }
    if req.body_type == BodyType.BINARY:
        return {"mode": "file", "file": {}}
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
            return {str(k): ("" if v is None else str(v)) for k, v in items.items()}
        if not isinstance(items, list):
            return {}
        return {
            str(i.get("key")): ("" if i.get("value") is None else str(i.get("value")))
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
            name=(str(entry.get("name") or "").strip() or "Request")[:200],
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
            body_form = _clean_kv_list(pm_body.get("formdata"), preserve_field_type=True)
        elif mode == "file":
            body_type = BodyType.BINARY

    auth_type, auth_cfg = _from_postman_auth(pm_req.get("auth"))
    raw_desc = pm_req.get("description", "")
    description = raw_desc.get("content", "") if isinstance(raw_desc, dict) else str(raw_desc or "")

    return ApiRequest.objects.create(
        collection=collection,
        folder=folder,
        name=(str(entry.get("name") or "").strip() or "Request")[:200],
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
