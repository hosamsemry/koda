"""Auto-generated API documentation builder (JSON tree, Markdown, and standalone HTML)."""

from __future__ import annotations

import html
import json
import shlex
from typing import Any

from apps.collections.models import ApiRequest, Collection, Folder, RequestExample
from apps.core.services.crypto import (
    MASKED_PLACEHOLDER,
    REDACTED_VALUE,
    is_sensitive_key,
    redact_json_body,
    redact_mapping,
    redact_url_query,
)
from apps.environments.models import Variable, VariableScope
from apps.execution.models import AuthType, BodyType


def _escape_md_cell(value: Any) -> str:
    return str(value).replace("|", "\\|").replace("\r", " ").replace("\n", " ")


def _redact_kv_rows(rows: Any) -> list[dict[str, Any]]:
    if not isinstance(rows, list):
        return []
    out: list[dict[str, Any]] = []
    for item in rows:
        if not isinstance(item, dict):
            continue
        key = str(item.get("key") or "")
        if not key.strip():
            continue
        val = str(item.get("value") or "")
        out.append(
            {
                "key": key,
                "value": REDACTED_VALUE if is_sensitive_key(key) else val,
                "enabled": bool(item.get("enabled", True)),
            }
        )
    return out


def _build_safe_curl(req: ApiRequest) -> str:
    """Build a shareable cURL snippet with auth placeholders instead of literal secrets."""
    parts = ["curl", "-X", req.method]
    for h in _redact_kv_rows(req.headers):
        if h["enabled"]:
            parts.extend(["-H", shlex.quote(f"{h['key']}: {h['value']}")])

    if req.auth_type == AuthType.BEARER:
        parts.extend(["-H", shlex.quote("Authorization: Bearer <TOKEN>")])
    elif req.auth_type == AuthType.OAUTH2:
        parts.extend(["-H", shlex.quote("Authorization: Bearer <ACCESS_TOKEN>")])
    elif req.auth_type == AuthType.BASIC:
        parts.extend(["-u", shlex.quote("<USERNAME>:<PASSWORD>")])
    elif req.auth_type == AuthType.API_KEY:
        parts.extend(["-H", shlex.quote("X-API-Key: <API_KEY>")])

    if req.body_type == BodyType.JSON and req.body_raw.strip():
        parts.extend(["-H", shlex.quote("Content-Type: application/json")])
        parts.extend(["--data-raw", shlex.quote(redact_json_body(req.body_raw))])
    elif req.body_type == BodyType.RAW and req.body_raw:
        parts.extend(
            ["-H", shlex.quote(f"Content-Type: {req.body_raw_content_type or 'text/plain'}")]
        )
        parts.extend(["--data-raw", shlex.quote(req.body_raw)])
    elif req.body_type == BodyType.URLENCODED:
        for row in _redact_kv_rows(req.body_form):
            if row["enabled"]:
                parts.extend(["--data-urlencode", shlex.quote(f"{row['key']}={row['value']}")])
    elif req.body_type == BodyType.FORM_DATA:
        for row in _redact_kv_rows(req.body_form):
            if row["enabled"]:
                parts.extend(["-F", shlex.quote(f"{row['key']}={row['value']}")])

    safe_url = redact_url_query(req.url or "http://localhost:8000")
    enabled_params = [p for p in _redact_kv_rows(req.query_params) if p["enabled"]]
    if enabled_params:
        from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

        sp = urlsplit(safe_url)
        existing_pairs = parse_qsl(sp.query, keep_blank_values=True)
        existing_keys = {k for k, _ in existing_pairs}
        for p in enabled_params:
            if p["key"] not in existing_keys:
                existing_pairs.append((p["key"], p["value"]))
        safe_url = urlunsplit(
            (sp.scheme, sp.netloc, sp.path, urlencode(existing_pairs, doseq=True), sp.fragment)
        )
    parts.append(shlex.quote(safe_url))
    return " ".join(parts)


class DocsGeneratorService:
    """Generates structured JSON, Markdown, and standalone HTML docs from a Collection."""

    @classmethod
    def build_collection_doc(cls, collection: Collection) -> dict[str, Any]:
        folders = list(
            Folder.objects.filter(collection=collection).order_by("position", "created_at")
        )
        requests = list(
            ApiRequest.objects.filter(collection=collection)
            .prefetch_related("examples")
            .order_by("position", "created_at")
        )
        variables = list(
            Variable.objects.filter(collection=collection, scope=VariableScope.COLLECTION).order_by(
                "key"
            )
        )

        reqs_by_folder: dict[str | None, list[dict[str, Any]]] = {}
        for req in requests:
            fkey = str(req.folder_id) if req.folder_id else None
            reqs_by_folder.setdefault(fkey, []).append(cls._serialize_request_doc(req))

        folders_by_parent: dict[str | None, list[Folder]] = {}
        for fld in folders:
            pkey = str(fld.parent_id) if fld.parent_id else None
            folders_by_parent.setdefault(pkey, []).append(fld)

        def build_folder(fld: Folder) -> dict[str, Any]:
            fid = str(fld.id)
            return {
                "id": fid,
                "name": fld.name,
                "description": fld.description,
                "folders": [build_folder(sub) for sub in folders_by_parent.get(fid, [])],
                "requests": reqs_by_folder.get(fid, []),
            }

        return {
            "id": str(collection.id),
            "name": collection.name,
            "description": collection.description,
            "default_auth_type": collection.default_auth_type,
            "variables": [
                {
                    "key": v.key,
                    "value": MASKED_PLACEHOLDER if v.is_secret else v.value_plain,
                    "is_secret": v.is_secret,
                    "enabled": v.enabled,
                }
                for v in variables
            ],
            "folders": [build_folder(f) for f in folders_by_parent.get(None, [])],
            "requests": reqs_by_folder.get(None, []),
            "total_requests": len(requests),
        }

    @staticmethod
    def _serialize_request_doc(req: ApiRequest) -> dict[str, Any]:
        examples = [
            {
                "id": str(ex.id),
                "name": ex.name,
                "request_method": ex.request_method,
                "request_url": ex.request_url,
                "request_headers": ex.request_headers,
                "request_body": ex.request_body,
                "response_status": ex.response_status,
                "response_headers": ex.response_headers,
                "response_body": ex.response_body,
                "created_at": ex.created_at.isoformat(),
            }
            for ex in req.examples.all()
        ]
        safe_body_raw = (
            redact_json_body(req.body_raw) if req.body_type == BodyType.JSON else req.body_raw
        )
        return {
            "id": str(req.id),
            "name": req.name,
            "description": req.description,
            "method": req.method,
            "url": redact_url_query(req.url),
            "auth_type": req.auth_type,
            "query_params": _redact_kv_rows(req.query_params),
            "headers": _redact_kv_rows(req.headers),
            "body_type": req.body_type,
            "body_raw": safe_body_raw,
            "body_form": _redact_kv_rows(req.body_form),
            "body_raw_content_type": req.body_raw_content_type,
            "curl": _build_safe_curl(req),
            "examples": examples,
        }

    @classmethod
    def render_markdown(cls, collection: Collection) -> str:
        doc = cls.build_collection_doc(collection)
        lines: list[str] = [f"# {doc['name']}", ""]
        if doc["description"]:
            lines.extend([doc["description"], ""])

        if doc["variables"]:
            lines.extend(
                ["## Collection Variables", "", "| Key | Value | Secret |", "|---|---|---|"]
            )
            for v in doc["variables"]:
                k = _escape_md_cell(v["key"])
                val = _escape_md_cell(v["value"])
                lines.append(f"| `{k}` | `{val}` | {'Yes' if v['is_secret'] else 'No'} |")
            lines.append("")

        def render_request(req: dict[str, Any], heading_level: int) -> None:
            hashes = "#" * min(6, heading_level)
            lines.append(f"{hashes} `{req['method']}` {req['name']}")
            lines.append("")
            lines.append(f"**URL:** `{req['url'] or '(unset)'}`")
            if req["auth_type"] != AuthType.NONE:
                lines.append(f"  \n**Authorization:** `{req['auth_type']}`")
            lines.append("")
            if req["description"]:
                lines.extend([req["description"], ""])

            if req["query_params"]:
                lines.extend(
                    ["**Query Parameters**", "", "| Parameter | Value | Enabled |", "|---|---|---|"]
                )
                for p in req["query_params"]:
                    pk = _escape_md_cell(p["key"])
                    pv = _escape_md_cell(p["value"])
                    lines.append(f"| `{pk}` | `{pv}` | {'Yes' if p['enabled'] else 'No'} |")
                lines.append("")

            if req["headers"]:
                lines.extend(["**Headers**", "", "| Header | Value |", "|---|---|"])
                for h in req["headers"]:
                    if h["enabled"]:
                        hk = _escape_md_cell(h["key"])
                        hv = _escape_md_cell(h["value"])
                        lines.append(f"| `{hk}` | `{hv}` |")
                lines.append("")

            if req["body_type"] in {BodyType.JSON, BodyType.RAW} and req["body_raw"]:
                lang = "json" if req["body_type"] == BodyType.JSON else ""
                lines.extend(["**Request Body**", "", f"```{lang}", req["body_raw"], "```", ""])
            elif req["body_type"] in {BodyType.FORM_DATA, BodyType.URLENCODED} and req["body_form"]:
                lines.extend(
                    [
                        f"**Request Body (`{req['body_type']}`)**",
                        "",
                        "| Field | Value |",
                        "|---|---|",
                    ]
                )
                for f in req["body_form"]:
                    if f["enabled"]:
                        fk = _escape_md_cell(f["key"])
                        fv = _escape_md_cell(f["value"])
                        lines.append(f"| `{fk}` | `{fv}` |")
                lines.append("")

            lines.extend(["**cURL Example**", "", "```bash", req["curl"], "```", ""])

            for ex in req["examples"]:
                lines.append(f"**Example: {ex['name']}** (`HTTP {ex['response_status']}`)")
                lines.append("")
                if ex["response_body"]:
                    body_text = _pretty_if_json(ex["response_body"])
                    lines.extend(["```json", body_text, "```", ""])

        def render_folder(folder: dict[str, Any], level: int) -> None:
            hashes = "#" * min(5, level)
            lines.append(f"{hashes} {folder['name']}")
            lines.append("")
            if folder["description"]:
                lines.extend([folder["description"], ""])
            for req in folder["requests"]:
                render_request(req, level + 1)
            for sub in folder["folders"]:
                render_folder(sub, level + 1)

        for req in doc["requests"]:
            render_request(req, 2)
        for folder in doc["folders"]:
            render_folder(folder, 2)

        return "\n".join(lines).strip() + "\n"

    @classmethod
    def render_html(cls, collection: Collection) -> str:
        """Render a self-contained, XSS-safe shareable HTML API documentation page."""
        doc = cls.build_collection_doc(collection)
        esc = html.escape

        toc_items: list[str] = []
        body_sections: list[str] = []

        def render_req_html(req: dict[str, Any]) -> str:
            anchor = f"req-{req['id']}"
            toc_items.append(
                f'<li><a href="#{esc(anchor)}">'
                f'<span class="m m-{esc(req["method"])}">{esc(req["method"])}</span> '
                f"{esc(req['name'])}</a></li>"
            )
            parts = [
                f'<section class="card" id="{esc(anchor)}">',
                f'<h3><span class="m m-{esc(req["method"])}">{esc(req["method"])}</span> '
                f"{esc(req['name'])}</h3>",
                f'<div class="url">{esc(req["url"] or "(unset)")}</div>',
            ]
            if req["description"]:
                parts.append(f'<p class="desc">{esc(req["description"])}</p>')
            if req["query_params"]:
                rows = "".join(
                    f"<tr><td><code>{esc(p['key'])}</code></td>"
                    f"<td><code>{esc(p['value'])}</code></td></tr>"
                    for p in req["query_params"]
                    if p["enabled"]
                )
                if rows:
                    parts.append(
                        "<h4>Query Parameters</h4>"
                        "<table><thead><tr><th>Key</th><th>Value</th></tr></thead>"
                        f"<tbody>{rows}</tbody></table>"
                    )
            if req["headers"]:
                rows = "".join(
                    f"<tr><td><code>{esc(h['key'])}</code></td>"
                    f"<td><code>{esc(h['value'])}</code></td></tr>"
                    for h in req["headers"]
                    if h["enabled"]
                )
                if rows:
                    parts.append(
                        "<h4>Headers</h4>"
                        "<table><thead><tr><th>Header</th><th>Value</th></tr></thead>"
                        f"<tbody>{rows}</tbody></table>"
                    )
            if req["body_type"] in {BodyType.JSON, BodyType.RAW} and req["body_raw"]:
                pretty_body = _pretty_if_json(req["body_raw"])
                parts.append(
                    f"<h4>Request Body ({esc(req['body_type'])})</h4>"
                    f"<pre>{esc(pretty_body)}</pre>"
                )
            elif req["body_type"] in {BodyType.FORM_DATA, BodyType.URLENCODED} and req["body_form"]:
                rows = "".join(
                    f"<tr><td><code>{esc(f['key'])}</code></td>"
                    f"<td><code>{esc(f['value'])}</code></td></tr>"
                    for f in req["body_form"]
                    if f["enabled"]
                )
                if rows:
                    parts.append(
                        f"<h4>Request Body ({esc(req['body_type'])})</h4>"
                        "<table><thead><tr><th>Field</th><th>Value</th></tr></thead>"
                        f"<tbody>{rows}</tbody></table>"
                    )
            parts.append(f"<h4>cURL</h4><pre>{esc(req['curl'])}</pre>")
            for ex in req["examples"]:
                pretty_resp = _pretty_if_json(ex["response_body"] or "(empty response)")
                parts.append(
                    f'<div class="example"><h4>Example: {esc(ex["name"])} '
                    f'<span class="status">HTTP {int(ex["response_status"])}</span></h4>'
                    f"<pre>{esc(pretty_resp)}</pre></div>"
                )
            parts.append("</section>")
            return "\n".join(parts)

        def render_folder_html(folder: dict[str, Any]) -> str:
            inner = [f'<div class="folder"><h2>{esc(folder["name"])}</h2>']
            if folder["description"]:
                inner.append(f'<p class="desc">{esc(folder["description"])}</p>')
            for r in folder["requests"]:
                inner.append(render_req_html(r))
            for sub in folder["folders"]:
                inner.append(render_folder_html(sub))
            inner.append("</div>")
            return "\n".join(inner)

        for r in doc["requests"]:
            body_sections.append(render_req_html(r))
        for f in doc["folders"]:
            body_sections.append(render_folder_html(f))

        css = "\n".join(
            [
                "  * { box-sizing: border-box; }",
                "  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont,",
                '    "Segoe UI", Roboto, sans-serif; background: #0b1120;',
                "    color: #e2e8f0; display: flex; min-height: 100vh; }",
                "  nav { width: 280px; border-right: 1px solid #1e293b; padding: 20px;",
                "    background: #0f172a; position: sticky; top: 0; height: 100vh;",
                "    overflow-y: auto; flex-shrink: 0; }",
                "  nav h1 { font-size: 16px; margin: 0 0 8px; color: #f8fafc; }",
                "  nav ul { list-style: none; padding: 0; margin: 16px 0 0; }",
                "  nav li { margin: 6px 0; font-size: 13px; }",
                "  nav a { color: #cbd5e1; text-decoration: none; display: flex;",
                "    align-items: center; gap: 6px; }",
                "  nav a:hover { color: #fbbf24; }",
                "  main { flex: 1; padding: 32px; max-width: 960px; }",
                "  .card { background: #0f172a; border: 1px solid #1e293b;",
                "    border-radius: 10px; padding: 20px; margin-bottom: 20px; }",
                "  h2 { color: #fbbf24; font-size: 18px;",
                "    border-bottom: 1px solid #1e293b; padding-bottom: 6px;",
                "    margin-top: 28px; }",
                "  h3 { margin: 0 0 8px; font-size: 16px; display: flex;",
                "    align-items: center; gap: 8px; }",
                "  h4 { font-size: 12px; text-transform: uppercase;",
                "    letter-spacing: 0.05em; color: #94a3b8; margin: 14px 0 6px; }",
                "  .url { font-family: ui-monospace, monospace; font-size: 13px;",
                "    background: #020617; padding: 8px 12px; border-radius: 6px;",
                "    border: 1px solid #1e293b; color: #38bdf8;",
                "    word-break: break-all; }",
                "  .desc { color: #94a3b8; font-size: 14px; line-height: 1.5; }",
                "  pre { background: #020617; border: 1px solid #1e293b;",
                "    border-radius: 6px; padding: 12px; overflow-x: auto;",
                "    font-size: 12px; color: #e2e8f0; }",
                "  table { width: 100%; border-collapse: collapse; font-size: 13px; }",
                "  th, td { text-align: left; padding: 6px 10px;",
                "    border-bottom: 1px solid #1e293b; }",
                "  th { color: #94a3b8; font-size: 11px; text-transform: uppercase; }",
                "  .m { font-family: ui-monospace, monospace; font-size: 10px;",
                "    font-weight: 700; padding: 2px 6px; border-radius: 4px; }",
                "  .m-GET { background: #064e3b; color: #34d399; }",
                "  .m-POST { background: #78350f; color: #fbbf24; }",
                "  .m-PUT { background: #0c4a6e; color: #38bdf8; }",
                "  .m-PATCH { background: #4c1d95; color: #c4b5fd; }",
                "  .m-DELETE { background: #881337; color: #fda4af; }",
                "  .m-HEAD, .m-OPTIONS { background: #1e293b; color: #cbd5e1; }",
                "  .status { font-family: ui-monospace, monospace;",
                "    background: #1e293b; color: #34d399; padding: 2px 6px;",
                "    border-radius: 4px; font-size: 11px; margin-left: 6px; }",
            ]
        )

        return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{esc(doc["name"])} — API Documentation</title>
<style>
{css}
</style>
</head>
<body>
  <nav>
    <h1>{esc(doc["name"])}</h1>
    <p class="desc">{esc(doc["description"] or "Generated by Getman")}</p>
    <ul>{"".join(toc_items)}</ul>
  </nav>
  <main>
    <h1>{esc(doc["name"])}</h1>
    <p class="desc">{esc(doc["description"])}</p>
    {"".join(body_sections)}
  </main>
</body>
</html>
"""


def _pretty_if_json(raw: str) -> str:
    try:
        return json.dumps(json.loads(raw), indent=2)
    except ValueError:
        return raw


def create_redacted_example(
    *,
    request_obj: ApiRequest,
    name: str,
    request_method: str,
    request_url: str,
    request_headers: dict[str, Any],
    request_body: str,
    response_status: int,
    response_headers: dict[str, Any],
    response_body: str,
) -> RequestExample:
    """Persist a RequestExample with sensitive headers, query params, and JSON body scrubbed."""
    safe_req_body = redact_json_body(request_body or "")
    safe_resp_body = redact_json_body(response_body or "")
    return RequestExample.objects.create(
        request=request_obj,
        name=name.strip()[:160],
        request_method=request_method.upper(),
        request_url=redact_url_query(request_url or ""),
        request_headers=redact_mapping(request_headers or {}),
        request_body=safe_req_body[:262_144],
        response_status=response_status,
        response_headers=redact_mapping(response_headers or {}),
        response_body=safe_resp_body[:262_144],
    )
