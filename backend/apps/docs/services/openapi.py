"""OpenAPI 3.0.x / 3.1.x JSON & YAML import and OpenAPI 3.0.3 export service."""

from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import urlparse

import yaml
from django.db import transaction

from apps.collections.models import ApiRequest, Collection, Folder
from apps.collections.services.collections import CollectionService
from apps.core.exceptions import DomainError
from apps.core.services.crypto import (
    REDACTED_VALUE,
    is_sensitive_key,
)
from apps.docs.services.generator import (
    _redact_json_structure,
    _redact_text_body,
    create_redacted_example,
)
from apps.environments.models import Variable, VariableScope
from apps.execution.models import AuthType, BodyType
from apps.workspaces.models import Workspace

OPENAPI_HTTP_METHODS = ("get", "post", "put", "patch", "delete", "head", "options")
_VAR_PLACEHOLDER_RE = re.compile(r"\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}")
_PATH_PARAM_RE = re.compile(r"\{([A-Za-z0-9_.-]+)\}")

MAX_OPENAPI_BYTES = 5 * 1024 * 1024
MAX_OPENAPI_OPERATIONS = 1000
MAX_OPENAPI_EXAMPLES = 500
MAX_SCHEMA_DEPTH = 20
MAX_SCHEMA_SAMPLE_NODES = 2000


class _NoAliasSafeLoader(yaml.SafeLoader):
    """YAML SafeLoader that refuses anchor/alias expansion to prevent Billion Laughs DoS."""

    def compose_node(self, parent: Any, index: Any) -> Any:
        if self.check_event(yaml.AliasEvent):
            raise yaml.YAMLError("YAML aliases are not supported for security reasons.")
        return super().compose_node(parent, index)


def _safe_load_openapi_text(raw_spec: str) -> Any:
    if len(raw_spec.encode("utf-8")) > MAX_OPENAPI_BYTES:
        max_mb = MAX_OPENAPI_BYTES // (1024 * 1024)
        raise DomainError(
            f"OpenAPI specification exceeds maximum size ({max_mb} MB).",
            code="openapi_too_large",
        )
    return yaml.load(raw_spec, Loader=_NoAliasSafeLoader)  # noqa: S506


class OpenApiService:
    """Converts between Koda Collections and OpenAPI 3.0 specifications."""

    @staticmethod
    def export_openapi_30(collection: Collection) -> dict[str, Any]:
        folders = {str(f.id): f for f in Folder.objects.filter(collection=collection)}
        requests = list(
            ApiRequest.objects.filter(collection=collection)
            .prefetch_related("examples")
            .order_by("position", "created_at")
        )

        servers_seen: list[str] = []
        paths: dict[str, dict[str, Any]] = {}
        security_schemes: dict[str, dict[str, Any]] = {}
        tags_seen: dict[str, str] = {}

        for req in requests:
            server_url, path_key = _split_server_and_path(req.url)
            if server_url and server_url not in servers_seen:
                servers_seen.append(server_url)

            method_lower = req.method.lower()
            if method_lower not in OPENAPI_HTTP_METHODS:
                continue

            operation: dict[str, Any] = {
                "summary": req.name,
                "description": req.description or "",
                "responses": {},
            }

            if req.folder_id and str(req.folder_id) in folders:
                folder = folders[str(req.folder_id)]
                operation["tags"] = [folder.name]
                tags_seen.setdefault(folder.name, folder.description or "")

            # Parameters (path + query + non-sensitive headers)
            parameters: list[dict[str, Any]] = []
            seen_path_params: set[str] = set()
            for pname in _PATH_PARAM_RE.findall(path_key):
                if pname not in seen_path_params:
                    seen_path_params.add(pname)
                    parameters.append(
                        {
                            "name": pname,
                            "in": "path",
                            "required": True,
                            "schema": {"type": "string"},
                        }
                    )
            for p in req.query_params or []:
                if isinstance(p, dict) and p.get("key") and p.get("enabled", True):
                    pkey = str(p["key"])
                    pval = REDACTED_VALUE if is_sensitive_key(pkey) else str(p.get("value", ""))
                    parameters.append(
                        {
                            "name": pkey,
                            "in": "query",
                            "required": False,
                            "schema": {"type": "string", "example": pval},
                        }
                    )
            for h in req.headers or []:
                if (
                    isinstance(h, dict)
                    and h.get("key")
                    and h.get("enabled", True)
                    and not is_sensitive_key(str(h["key"]))
                ):
                    parameters.append(
                        {
                            "name": str(h["key"]),
                            "in": "header",
                            "required": False,
                            "schema": {"type": "string", "example": str(h.get("value", ""))},
                        }
                    )
            if parameters:
                operation["parameters"] = parameters

            # Security scheme (metadata only — never secrets; inherit collection default auth)
            effective_auth_type = (
                collection.default_auth_type
                if req.auth_type == AuthType.NONE
                and collection.default_auth_type != AuthType.NONE
                else req.auth_type
            )
            sec_name = _register_security_scheme(effective_auth_type, security_schemes)
            if sec_name:
                operation["security"] = [{sec_name: []}]

            # Request body
            req_body = _build_openapi_request_body(req)
            if req_body is not None:
                operation["requestBody"] = req_body

            # Responses from saved RequestExamples (preserve multiple same-status examples)
            examples = list(req.examples.all())
            if examples:
                for ex in examples:
                    _attach_response_example(operation["responses"], ex)
            else:
                operation["responses"]["200"] = {"description": "Successful response"}

            path_item = paths.setdefault(path_key, {})
            if method_lower not in path_item:
                path_item[method_lower] = operation
            else:
                _merge_duplicate_operation(path_item[method_lower], operation)

        spec: dict[str, Any] = {
            "openapi": "3.0.3",
            "info": {
                "title": collection.name,
                "version": "1.0.0",
                "description": collection.description or "",
            },
            "servers": [{"url": s} for s in servers_seen]
            if servers_seen
            else [{"url": "http://localhost:8000"}],
            "paths": paths,
        }
        if tags_seen:
            spec["tags"] = [{"name": k, "description": v} for k, v in tags_seen.items()]
        if security_schemes:
            spec["components"] = {"securitySchemes": security_schemes}
        return spec

    @classmethod
    @transaction.atomic
    def import_openapi(cls, workspace: Workspace, raw_spec: dict[str, Any] | str) -> Collection:
        try:
            return cls._import_openapi_inner(workspace, raw_spec)
        except RecursionError as exc:
            raise DomainError(
                "OpenAPI document exceeds maximum nesting depth.",
                code="invalid_openapi_spec",
            ) from exc

    @classmethod
    def _import_openapi_inner(
        cls, workspace: Workspace, raw_spec: dict[str, Any] | str
    ) -> Collection:
        if isinstance(raw_spec, str):
            try:
                spec = _safe_load_openapi_text(raw_spec)
            except yaml.YAMLError as exc:
                raise DomainError(
                    f"Failed to parse OpenAPI JSON/YAML: {exc}",
                    code="invalid_openapi_spec",
                ) from exc
        else:
            if len(json.dumps(raw_spec, default=str).encode("utf-8")) > MAX_OPENAPI_BYTES:
                raise DomainError(
                    "OpenAPI specification exceeds maximum size "
                    f"({MAX_OPENAPI_BYTES // (1024 * 1024)} MB).",
                    code="openapi_too_large",
                )
            spec = raw_spec

        if not isinstance(spec, dict) or not (
            str(spec.get("openapi", "")).startswith("3.") and isinstance(spec.get("paths"), dict)
        ):
            raise DomainError(
                "Invalid OpenAPI 3.x document. Expected an object with 'openapi' (3.x) "
                "and 'paths'.",
                code="invalid_openapi_spec",
            )

        info = spec.get("info") if isinstance(spec.get("info"), dict) else {}
        title = (str(info.get("title") or "").strip() or "Imported OpenAPI Collection")[:160]
        description = str(info.get("description") or "")

        components = spec.get("components") if isinstance(spec.get("components"), dict) else {}
        sec_schemes = (
            components.get("securitySchemes")
            if isinstance(components.get("securitySchemes"), dict)
            else {}
        )
        default_auth_type = _infer_auth_type(spec.get("security"), sec_schemes)

        collection = CollectionService.create_collection(
            workspace,
            {
                "name": title,
                "description": description,
                "default_auth_type": default_auth_type,
            },
        )

        # Configure {{base_url}} from servers[0]
        base_url_prefix = ""
        servers = spec.get("servers")
        if isinstance(servers, list) and servers and isinstance(servers[0], dict):
            server_url = str(servers[0].get("url") or "").rstrip("/")
            if server_url:
                Variable.objects.create(
                    workspace=workspace,
                    scope=VariableScope.COLLECTION,
                    collection=collection,
                    key="base_url",
                    value_plain=server_url,
                    is_secret=False,
                    enabled=True,
                )
                base_url_prefix = "{{base_url}}"

        folders_by_tag: dict[str, Folder] = {}
        req_positions: dict[str | None, int] = {}
        op_count = 0
        example_count = 0

        paths = spec["paths"]
        for path_str, path_item in paths.items():
            if not isinstance(path_item, dict):
                continue
            path_params = (
                path_item.get("parameters") if isinstance(path_item.get("parameters"), list) else []
            )

            for method_lower in OPENAPI_HTTP_METHODS:
                operation = path_item.get(method_lower)
                if not isinstance(operation, dict):
                    continue
                op_count += 1
                if op_count > MAX_OPENAPI_OPERATIONS:
                    raise DomainError(
                        "OpenAPI specification exceeds maximum operations "
                        f"({MAX_OPENAPI_OPERATIONS}).",
                        code="openapi_limit_exceeded",
                    )

                # Determine folder from first tag
                folder: Folder | None = None
                tags = operation.get("tags")
                if isinstance(tags, list) and tags:
                    tag_name = str(tags[0]).strip()[:160]
                    if tag_name:
                        if tag_name not in folders_by_tag:
                            folders_by_tag[tag_name] = Folder.objects.create(
                                collection=collection,
                                name=tag_name,
                                position=len(folders_by_tag),
                            )
                        folder = folders_by_tag[tag_name]

                op_params = list(path_params)
                if isinstance(operation.get("parameters"), list):
                    op_params.extend(operation["parameters"])

                # Deduplicate by (name, in) after $ref resolution (OpenAPI 3.x §4.7.9)
                deduped_params: dict[tuple[str, str], dict[str, Any]] = {}
                for raw_p in op_params:
                    p = _resolve_ref(raw_p, components)
                    if not isinstance(p, dict) or not p.get("name"):
                        continue
                    loc = str(p.get("in") or "").lower()
                    deduped_params[(str(p["name"]), loc)] = p

                query_params: list[dict[str, Any]] = []
                headers: list[dict[str, Any]] = []
                for (param_name, loc), p in deduped_params.items():
                    sample = _extract_param_example(p)
                    if loc == "query":
                        query_params.append({"key": param_name, "value": sample, "enabled": True})
                    elif loc == "header":
                        headers.append({"key": param_name, "value": sample, "enabled": True})

                body_type, body_raw, body_form = _parse_openapi_request_body(
                    operation.get("requestBody"), components
                )
                auth_type = (
                    _infer_auth_type(operation.get("security"), sec_schemes)
                    if "security" in operation
                    else default_auth_type
                )

                # Convert OpenAPI {id} path params into Koda {{id}} templates
                normalized_path = str(path_str)
                if not normalized_path.startswith("/"):
                    normalized_path = f"/{normalized_path}"
                templated_path = re.sub(r"\{([A-Za-z0-9_.-]+)\}", r"{{\1}}", normalized_path)
                full_url = (
                    f"{base_url_prefix}{templated_path}" if base_url_prefix else templated_path
                )

                fkey = str(folder.id) if folder else None
                pos = req_positions.get(fkey, 0)
                req_positions[fkey] = pos + 1

                req_name = (
                    str(operation.get("summary") or "").strip()
                    or f"{method_lower.upper()} {path_str}"
                )[:200]
                api_req = ApiRequest.objects.create(
                    collection=collection,
                    folder=folder,
                    name=req_name,
                    description=str(operation.get("description") or ""),
                    method=method_lower.upper(),
                    url=full_url,
                    query_params=query_params,
                    headers=headers,
                    body_type=body_type,
                    body_raw=body_raw,
                    body_form=body_form,
                    auth_type=auth_type,
                    position=pos,
                )

                # Import response examples through redacted creator (HIGH-06, MED-12, H-5)
                responses = operation.get("responses")
                if isinstance(responses, dict):
                    for status_str, raw_resp_obj in responses.items():
                        if example_count >= MAX_OPENAPI_EXAMPLES:
                            break
                        if not str(status_str).isdigit():
                            continue
                        status_int = int(status_str)
                        if not (100 <= status_int <= 599):
                            continue
                        resp_obj = _resolve_ref(raw_resp_obj, components)
                        if not isinstance(resp_obj, dict):
                            continue
                        default_name = (
                            str(resp_obj.get("description") or "").strip() or f"HTTP {status_str}"
                        )
                        for ex_label, ex_body in _extract_response_examples(resp_obj, components):
                            if example_count >= MAX_OPENAPI_EXAMPLES:
                                break
                            example_count += 1
                            ex_name = (
                                f"{default_name} — {ex_label}" if ex_label else default_name
                            )[:160]
                            create_redacted_example(
                                request_obj=api_req,
                                name=ex_name,
                                request_method=api_req.method,
                                request_url=full_url,
                                request_headers={},
                                request_body="",
                                response_status=status_int,
                                response_headers={},
                                response_body=ex_body,
                            )

        return collection


def _attach_response_example(responses: dict[str, Any], ex: Any) -> None:
    """Attach a RequestExample under responses[status], preserving multiple same-status examples."""
    code_str = str(ex.response_status)
    media_type: str | None = None
    schema: dict[str, Any] | None = None
    example_val: Any = None

    if ex.response_body:
        try:
            parsed = _redact_json_structure(json.loads(ex.response_body))
            media_type = "application/json"
            schema = _infer_json_schema(parsed)
            example_val = parsed
        except ValueError:
            media_type = "text/plain"
            schema = {"type": "string"}
            example_val = _redact_text_body(ex.response_body)[:2000]

    existing = responses.get(code_str)
    if existing is None:
        resp_entry: dict[str, Any] = {"description": ex.name}
        if media_type is not None:
            resp_entry["content"] = {
                media_type: {
                    "schema": schema,
                    "example": example_val,
                }
            }
        responses[code_str] = resp_entry
        return

    if media_type is None:
        return

    content = existing.setdefault("content", {})
    media = content.get(media_type)
    if media is None:
        content[media_type] = {"schema": schema, "example": example_val}
        return

    # Upgrade single `example` to OpenAPI `examples` map so multiple same-status examples survive
    if "examples" not in media:
        first_ex = media.pop("example", None)
        first_key = _example_key(existing.get("description") or "example_1", set())
        media["examples"] = {}
        if first_ex is not None:
            media["examples"][first_key] = {
                "summary": existing.get("description") or first_key,
                "value": first_ex,
            }
    new_key = _example_key(ex.name or "example", set(media["examples"].keys()))
    media["examples"][new_key] = {"summary": ex.name, "value": example_val}


def _example_key(name: str, used: set[str]) -> str:
    base = re.sub(r"[^a-zA-Z0-9_.-]+", "_", name.strip()).strip("_") or "example"
    candidate = base
    idx = 2
    while candidate in used:
        candidate = f"{base}_{idx}"
        idx += 1
    return candidate


def _merge_duplicate_operation(existing: dict[str, Any], incoming: dict[str, Any]) -> None:
    """Merge duplicate (path, method) request metadata instead of silently overwriting."""
    existing_params = existing.setdefault("parameters", [])
    seen_params = {(p.get("name"), p.get("in")) for p in existing_params if isinstance(p, dict)}
    for param in incoming.get("parameters", []):
        key = (param.get("name"), param.get("in"))
        if key not in seen_params:
            existing_params.append(param)
            seen_params.add(key)
    existing_responses = existing.setdefault("responses", {})
    for code, resp in incoming.get("responses", {}).items():
        if code not in existing_responses or (
            isinstance(existing_responses[code], dict)
            and "content" not in existing_responses[code]
            and isinstance(resp, dict)
            and "content" in resp
        ):
            existing_responses[code] = resp
    variants = existing.setdefault("x-koda-variants", [existing.get("summary", "")])
    if incoming.get("summary") and incoming["summary"] not in variants:
        variants.append(incoming["summary"])


def _split_server_and_path(raw_url: str) -> tuple[str, str]:
    url = (raw_url or "").strip()
    if not url:
        return "", "/"
    if url.startswith("{{"):
        # e.g. {{base_url}}/api/v1/users -> path=/api/v1/users
        slash_idx = url.find("/")
        path = url[slash_idx:] if slash_idx != -1 else "/"
        path = path.split("?", 1)[0]
        return "", _VAR_PLACEHOLDER_RE.sub(r"{\1}", path) or "/"

    try:
        parsed = urlparse(url)
        hostname = parsed.hostname
    except ValueError:
        return "", "/"
    # Never include userinfo (username:password@) in exported OpenAPI server URLs (HIGH-06)
    server = ""
    if parsed.scheme and hostname:
        host = f"[{hostname}]" if ":" in hostname else hostname
        try:
            port = parsed.port
        except ValueError:
            port = None
        server = f"{parsed.scheme}://{host}:{port}" if port else f"{parsed.scheme}://{host}"
    path = parsed.path or "/"
    path = _VAR_PLACEHOLDER_RE.sub(r"{\1}", path)
    return server, path if path.startswith("/") else f"/{path}"


def _register_security_scheme(auth_type: str, schemes: dict[str, dict[str, Any]]) -> str | None:
    if auth_type == AuthType.BEARER:
        schemes.setdefault("bearerAuth", {"type": "http", "scheme": "bearer"})
        return "bearerAuth"
    if auth_type == AuthType.BASIC:
        schemes.setdefault("basicAuth", {"type": "http", "scheme": "basic"})
        return "basicAuth"
    if auth_type == AuthType.API_KEY:
        schemes.setdefault("apiKeyAuth", {"type": "apiKey", "in": "header", "name": "X-API-Key"})
        return "apiKeyAuth"
    if auth_type == AuthType.OAUTH2:
        schemes.setdefault(
            "oauth2Auth",
            {
                "type": "oauth2",
                "flows": {
                    "clientCredentials": {
                        "tokenUrl": "https://example.com/oauth/token",
                        "scopes": {},
                    }
                },
            },
        )
        return "oauth2Auth"
    return None


def _build_openapi_request_body(req: ApiRequest) -> dict[str, Any] | None:
    if req.body_type == BodyType.JSON and req.body_raw.strip():
        try:
            parsed = _redact_json_structure(json.loads(req.body_raw))
            return {
                "content": {
                    "application/json": {
                        "schema": _infer_json_schema(parsed),
                        "example": parsed,
                    }
                }
            }
        except ValueError:
            return {"content": {"application/json": {"schema": {"type": "object"}}}}
    if req.body_type == BodyType.URLENCODED and req.body_form:
        props = {
            str(r["key"]): {"type": "string"}
            for r in req.body_form
            if isinstance(r, dict) and r.get("key")
        }
        return {
            "content": {
                "application/x-www-form-urlencoded": {
                    "schema": {"type": "object", "properties": props}
                }
            }
        }
    if req.body_type == BodyType.FORM_DATA and req.body_form:
        props = {
            str(r["key"]): (
                {"type": "string", "format": "binary"}
                if str(r.get("field_type") or "").lower() == "file"
                else {"type": "string"}
            )
            for r in req.body_form
            if isinstance(r, dict) and r.get("key")
        }
        return {
            "content": {"multipart/form-data": {"schema": {"type": "object", "properties": props}}}
        }
    if req.body_type == BodyType.RAW and req.body_raw:
        ct = req.body_raw_content_type or "text/plain"
        safe_raw = _redact_text_body(req.body_raw)[:1000]
        return {"content": {ct: {"schema": {"type": "string"}, "example": safe_raw}}}
    if req.body_type == BodyType.BINARY:
        return {
            "content": {
                "application/octet-stream": {
                    "schema": {"type": "string", "format": "binary"}
                }
            }
        }
    return None


def _infer_json_schema(value: Any, depth: int = 0) -> dict[str, Any]:
    if depth > MAX_SCHEMA_DEPTH:
        return {"type": "object"}
    if isinstance(value, bool):
        return {"type": "boolean"}
    if isinstance(value, int):
        return {"type": "integer"}
    if isinstance(value, float):
        return {"type": "number"}
    if isinstance(value, str):
        return {"type": "string"}
    if isinstance(value, list):
        item_schema = _infer_json_schema(value[0], depth + 1) if value else {"type": "string"}
        return {"type": "array", "items": item_schema}
    if isinstance(value, dict):
        return {
            "type": "object",
            "properties": {str(k): _infer_json_schema(v, depth + 1) for k, v in value.items()},
        }
    return {"type": "string", "nullable": True}


def _resolve_ref(obj: Any, components: dict[str, Any], depth: int = 0) -> Any:
    if depth > 6 or not isinstance(obj, dict) or "$ref" not in obj:
        return obj
    ref = str(obj["$ref"])
    if not ref.startswith("#/components/"):
        return obj
    parts = ref[len("#/components/") :].split("/")
    cur: Any = components
    for part in parts:
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            return obj
    return _resolve_ref(cur, components, depth + 1)


def _sample_from_schema(
    schema: Any,
    components: dict[str, Any],
    depth: int = 0,
    budget: list[int] | None = None,
) -> Any:
    if budget is None:
        budget = [MAX_SCHEMA_SAMPLE_NODES]
    if depth > 5 or budget[0] <= 0:
        return None
    budget[0] -= 1
    s = _resolve_ref(schema, components)
    if not isinstance(s, dict):
        return ""
    if "example" in s:
        return s["example"]
    if "default" in s:
        return s["default"]
    if "enum" in s and isinstance(s["enum"], list) and s["enum"]:
        return s["enum"][0]
    t = s.get("type")
    if t == "object" or "properties" in s:
        props = s.get("properties") if isinstance(s.get("properties"), dict) else {}
        out: dict[str, Any] = {}
        for k, v in props.items():
            if budget[0] <= 0:
                break
            out[k] = _sample_from_schema(v, components, depth + 1, budget)
        return out
    if t == "array":
        if budget[0] <= 0:
            return []
        return [_sample_from_schema(s.get("items", {}), components, depth + 1, budget)]
    if t == "integer":
        return 0
    if t == "number":
        return 0.0
    if t == "boolean":
        return True
    return "string"


def _extract_param_example(param: dict[str, Any]) -> str:
    if "example" in param:
        return str(param["example"])
    schema = param.get("schema")
    if isinstance(schema, dict):
        if "example" in schema:
            return str(schema["example"])
        if "default" in schema:
            return str(schema["default"])
    return ""


def _parse_openapi_request_body(
    req_body: Any, components: dict[str, Any]
) -> tuple[str, str, list[dict[str, Any]]]:
    body = _resolve_ref(req_body, components)
    if not isinstance(body, dict):
        return BodyType.NONE, "", []
    content = body.get("content")
    if not isinstance(content, dict):
        return BodyType.NONE, "", []

    if "application/json" in content and isinstance(content["application/json"], dict):
        media = content["application/json"]
        if "example" in media:
            sample = media["example"]
        else:
            sample = _sample_from_schema(media.get("schema", {}), components)
        return BodyType.JSON, json.dumps(sample, indent=2, default=str), []

    if "application/x-www-form-urlencoded" in content:
        media = content["application/x-www-form-urlencoded"]
        schema = (
            _resolve_ref(media.get("schema", {}), components) if isinstance(media, dict) else {}
        )
        raw_props = schema.get("properties") if isinstance(schema, dict) else None
        props = raw_props if isinstance(raw_props, dict) else {}
        rows = [{"key": str(k), "value": "", "enabled": True} for k in props]
        return BodyType.URLENCODED, "", rows

    if "multipart/form-data" in content:
        media = content["multipart/form-data"]
        schema = (
            _resolve_ref(media.get("schema", {}), components) if isinstance(media, dict) else {}
        )
        raw_props = schema.get("properties") if isinstance(schema, dict) else None
        props = raw_props if isinstance(raw_props, dict) else {}
        rows = [{"key": str(k), "value": "", "enabled": True} for k in props]
        return BodyType.FORM_DATA, "", rows

    return BodyType.NONE, "", []


def _extract_response_examples(
    resp_obj: dict[str, Any], components: dict[str, Any]
) -> list[tuple[str | None, str]]:
    content = resp_obj.get("content")
    if not isinstance(content, dict):
        return []
    media = content.get("application/json")
    if not isinstance(media, dict):
        return []

    raw_examples = media.get("examples")
    if isinstance(raw_examples, dict) and raw_examples:
        extracted: list[tuple[str | None, str]] = []
        for ex_key, raw_ex in raw_examples.items():
            resolved_ex = _resolve_ref(raw_ex, components)
            if not isinstance(resolved_ex, dict) or "value" not in resolved_ex:
                continue
            label = str(resolved_ex.get("summary") or ex_key).strip() or None
            body = json.dumps(resolved_ex["value"], indent=2, default=str)
            extracted.append((label, body))
        if extracted:
            return extracted

    if "example" in media:
        return [(None, json.dumps(media["example"], indent=2, default=str))]
    if "schema" in media:
        sample = _sample_from_schema(media["schema"], components)
        return [(None, json.dumps(sample, indent=2, default=str))]
    return []


def _infer_auth_type(security: Any, schemes: dict[str, Any]) -> str:
    if not isinstance(security, list) or not security:
        return AuthType.NONE
    first = security[0]
    if not isinstance(first, dict) or not first:
        return AuthType.NONE
    scheme_name = next(iter(first.keys()))
    scheme = schemes.get(scheme_name)
    if not isinstance(scheme, dict):
        return AuthType.NONE
    stype = str(scheme.get("type") or "").lower()
    if stype == "http":
        http_scheme = str(scheme.get("scheme") or "").lower()
        if http_scheme == "bearer":
            return AuthType.BEARER
        if http_scheme == "basic":
            return AuthType.BASIC
    if stype == "apikey":
        return AuthType.API_KEY
    if stype == "oauth2":
        return AuthType.OAUTH2
    return AuthType.NONE
