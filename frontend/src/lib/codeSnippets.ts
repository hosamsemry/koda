import type { RequestTab } from "../types/execution";
import { buildCurlCommand } from "./format";

export type SnippetLanguage = "curl" | "fetch" | "axios" | "python";

export interface SnippetOption {
  id: SnippetLanguage;
  label: string;
  shortLabel: string;
}

export const SNIPPET_OPTIONS: SnippetOption[] = [
  { id: "curl", label: "cURL", shortLabel: "cURL" },
  { id: "fetch", label: "JavaScript (fetch)", shortLabel: "fetch" },
  { id: "axios", label: "JavaScript (axios)", shortLabel: "axios" },
  { id: "python", label: "Python (requests)", shortLabel: "Python" },
];

const MASKED_SECRET = "••••••••";

function safeSecret(value: string | undefined, placeholder: string): string {
  if (!value) return "";
  return value === MASKED_SECRET ? placeholder : value;
}

function appendQueryToUrl(url: string, queryString: string): string {
  if (!queryString) return url;
  const hashIdx = url.indexOf("#");
  const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const fragment = hashIdx >= 0 ? url.slice(hashIdx) : "";
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}${queryString}${fragment}`;
}

interface NormalizedRequestParts {
  method: string;
  url: string;
  headers: Record<string, string>;
  basicAuth: { username: string; password: string } | null;
  bodyType: RequestTab["bodyType"];
  bodyRaw: string;
  bodyForm: { key: string; value: string; fieldType: "text" | "file"; filename: string }[];
  bodyBinary: { filename: string; contentType: string } | null;
  bodyRawContentType: string;
}

function normalizeParts(tab: RequestTab): NormalizedRequestParts {
  let targetUrl = tab.url.trim() || "http://localhost:8000";
  const enabledParams = tab.queryParams.filter((p) => p.enabled && p.key.trim());
  if (enabledParams.length > 0) {
    const qs = enabledParams
      .map((p) => `${encodeURIComponent(p.key.trim())}=${encodeURIComponent(p.value)}`)
      .join("&");
    targetUrl = appendQueryToUrl(targetUrl, qs);
  }

  const headers: Record<string, string> = {};
  const seenLower = new Map<string, string>();
  for (const h of tab.headers) {
    if (h.enabled && h.key.trim()) {
      const k = h.key.trim();
      const lower = k.toLowerCase();
      if (seenLower.has(lower)) {
        delete headers[seenLower.get(lower)!];
      }
      seenLower.set(lower, k);
      headers[k] = h.value;
    }
  }

  let basicAuth: { username: string; password: string } | null = null;

  if (tab.authType === "bearer" && tab.authConfig.token) {
    if (!seenLower.has("authorization")) {
      const prefix = tab.authConfig.prefix || "Bearer";
      const token = safeSecret(tab.authConfig.token, "<TOKEN>");
      headers["Authorization"] = `${prefix} ${token}`;
      seenLower.set("authorization", "Authorization");
    }
  } else if (tab.authType === "oauth2" && tab.authConfig.access_token) {
    if (!seenLower.has("authorization")) {
      const prefix = tab.authConfig.header_prefix || "Bearer";
      const token = safeSecret(tab.authConfig.access_token, "<ACCESS_TOKEN>");
      headers["Authorization"] = `${prefix} ${token}`;
      seenLower.set("authorization", "Authorization");
    }
  } else if (tab.authType === "basic" && (tab.authConfig.username || tab.authConfig.password)) {
    if (!seenLower.has("authorization")) {
      basicAuth = {
        username: tab.authConfig.username ?? "",
        password: safeSecret(tab.authConfig.password, "<PASSWORD>"),
      };
    }
  } else if (tab.authType === "api_key") {
    const apiKeyName = tab.authConfig.key?.trim();
    if (apiKeyName && tab.authConfig.value) {
      const val = safeSecret(tab.authConfig.value, "<API_KEY>");
      if ((tab.authConfig.add_to || "header") === "header") {
        if (!seenLower.has(apiKeyName.toLowerCase())) {
          headers[apiKeyName] = val;
          seenLower.set(apiKeyName.toLowerCase(), apiKeyName);
        }
      } else {
        targetUrl = appendQueryToUrl(
          targetUrl,
          `${encodeURIComponent(apiKeyName)}=${encodeURIComponent(val)}`
        );
      }
    }
  }

  if (tab.bodyType === "json" && tab.bodyRaw.trim() && !seenLower.has("content-type")) {
    headers["Content-Type"] = "application/json";
  } else if (tab.bodyType === "raw" && tab.bodyRaw && !seenLower.has("content-type")) {
    headers["Content-Type"] = tab.bodyRawContentType || "text/plain";
  } else if (tab.bodyType === "binary" && !seenLower.has("content-type")) {
    headers["Content-Type"] = tab.bodyBinary?.type || "application/octet-stream";
  }

  return {
    method: tab.method,
    url: targetUrl,
    headers,
    basicAuth,
    bodyType: tab.bodyType,
    bodyRaw: tab.bodyRaw,
    bodyForm: tab.bodyForm
      .filter((r) => r.enabled && r.key.trim())
      .map((r) => ({
        key: r.key.trim(),
        value: r.value,
        fieldType: r.fieldType === "file" ? "file" : "text",
        filename: (r.file?.name || "file").split(/[\\/]/).pop() || "file",
      })),
    bodyBinary:
      tab.bodyType === "binary"
        ? {
            filename: (tab.bodyBinary?.name || "file").split(/[\\/]/).pop() || "file",
            contentType: tab.bodyBinary?.type || "application/octet-stream",
          }
        : null,
    bodyRawContentType: tab.bodyRawContentType || "text/plain",
  };
}

function tryParseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

function indentBlock(text: string, spaces: number): string {
  const pad = " ".repeat(spaces);
  return text
    .split("\n")
    .map((line, i) => (i === 0 ? line : `${pad}${line}`))
    .join("\n");
}

function toPythonLiteral(value: unknown, indent = 0): string {
  const pad = " ".repeat(indent);
  const childPad = " ".repeat(indent + 4);
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((v) => `${childPad}${toPythonLiteral(v, indent + 4)}`);
    return `[\n${items.join(",\n")},\n${pad}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "{}";
    const lines = entries.map(
      ([k, v]) => `${childPad}${JSON.stringify(k)}: ${toPythonLiteral(v, indent + 4)}`
    );
    return `{\n${lines.join(",\n")},\n${pad}}`;
  }
  return JSON.stringify(String(value));
}

function buildFetchSnippet(tab: RequestTab): string {
  const parts = normalizeParts(tab);
  const headers = { ...parts.headers };
  const preamble: string[] = [];

  if (parts.basicAuth) {
    preamble.push(
      `const basicAuth = btoa(${JSON.stringify(
        `${parts.basicAuth.username}:${parts.basicAuth.password}`
      )});`
    );
  }

  let bodyExpr: string | null = null;
  if (parts.bodyType === "json" && parts.bodyRaw.trim()) {
    const parsed = tryParseJson(parts.bodyRaw);
    bodyExpr = parsed.ok
      ? `JSON.stringify(${indentBlock(JSON.stringify(parsed.value, null, 2), 2)})`
      : JSON.stringify(parts.bodyRaw);
  } else if (parts.bodyType === "raw" && parts.bodyRaw) {
    bodyExpr = JSON.stringify(parts.bodyRaw);
  } else if (parts.bodyType === "urlencoded" && parts.bodyForm.length > 0) {
    const entries = parts.bodyForm.map((f) => [f.key, f.value]);
    bodyExpr = `new URLSearchParams(${indentBlock(JSON.stringify(entries, null, 2), 2)})`;
  } else if (parts.bodyType === "form_data" && parts.bodyForm.length > 0) {
    preamble.push("const formData = new FormData();");
    for (const f of parts.bodyForm) {
      if (f.fieldType === "file") {
        preamble.push(
          `formData.append(${JSON.stringify(f.key)}, fileInput.files[0], ${JSON.stringify(f.filename)});`
        );
      } else {
        preamble.push(`formData.append(${JSON.stringify(f.key)}, ${JSON.stringify(f.value)});`);
      }
    }
    bodyExpr = "formData";
  } else if (parts.bodyType === "binary" && parts.bodyBinary) {
    preamble.push(`const file = fileInput.files[0]; // ${parts.bodyBinary.filename}`);
    bodyExpr = "file";
  }

  const optionsLines: string[] = [`  method: ${JSON.stringify(parts.method)},`];

  const headerEntries = Object.entries(headers);
  if (headerEntries.length > 0 || parts.basicAuth) {
    const hLines = headerEntries.map(
      ([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)},`
    );
    if (parts.basicAuth) {
      hLines.push('    "Authorization": `Basic ${basicAuth}`,');
    }
    optionsLines.push("  headers: {", ...hLines, "  },");
  }

  if (bodyExpr) {
    optionsLines.push(`  body: ${bodyExpr},`);
  }

  const lines = [
    ...preamble,
    ...(preamble.length > 0 ? [""] : []),
    `const response = await fetch(${JSON.stringify(parts.url)}, {`,
    ...optionsLines,
    "});",
    "const data = await response.json();",
    "console.log(data);",
  ];
  return lines.join("\n");
}

function buildAxiosSnippet(tab: RequestTab): string {
  const parts = normalizeParts(tab);
  const preamble: string[] = ['import axios from "axios";'];
  const configLines: string[] = [
    `  method: ${JSON.stringify(parts.method)},`,
    `  url: ${JSON.stringify(parts.url)},`,
  ];

  const headerEntries = Object.entries(parts.headers);
  if (headerEntries.length > 0) {
    configLines.push(
      "  headers: {",
      ...headerEntries.map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)},`),
      "  },"
    );
  }

  if (parts.basicAuth) {
    configLines.push(
      "  auth: {",
      `    username: ${JSON.stringify(parts.basicAuth.username)},`,
      `    password: ${JSON.stringify(parts.basicAuth.password)},`,
      "  },"
    );
  }

  if (parts.bodyType === "json" && parts.bodyRaw.trim()) {
    const parsed = tryParseJson(parts.bodyRaw);
    const dataVal = parsed.ok
      ? indentBlock(JSON.stringify(parsed.value, null, 2), 2)
      : JSON.stringify(parts.bodyRaw);
    configLines.push(`  data: ${dataVal},`);
  } else if (parts.bodyType === "raw" && parts.bodyRaw) {
    configLines.push(`  data: ${JSON.stringify(parts.bodyRaw)},`);
  } else if (parts.bodyType === "urlencoded" && parts.bodyForm.length > 0) {
    const entries = parts.bodyForm.map((f) => [f.key, f.value]);
    configLines.push(
      `  data: new URLSearchParams(${indentBlock(JSON.stringify(entries, null, 2), 2)}),`
    );
  } else if (parts.bodyType === "form_data" && parts.bodyForm.length > 0) {
    preamble.push("", "const formData = new FormData();");
    for (const f of parts.bodyForm) {
      if (f.fieldType === "file") {
        preamble.push(
          `formData.append(${JSON.stringify(f.key)}, fileInput.files[0], ${JSON.stringify(f.filename)});`
        );
      } else {
        preamble.push(`formData.append(${JSON.stringify(f.key)}, ${JSON.stringify(f.value)});`);
      }
    }
    configLines.push("  data: formData,");
  } else if (parts.bodyType === "binary" && parts.bodyBinary) {
    preamble.push("", `const file = fileInput.files[0]; // ${parts.bodyBinary.filename}`);
    configLines.push("  data: file,");
  }

  return [
    ...preamble,
    "",
    "const { data } = await axios({",
    ...configLines,
    "});",
    "console.log(data);",
  ].join("\n");
}

function buildPythonRequestsSnippet(tab: RequestTab): string {
  const parts = normalizeParts(tab);
  const lines: string[] = ["import requests", ""];
  lines.push(`url = ${JSON.stringify(parts.url)}`);

  const callArgs: string[] = [JSON.stringify(parts.method), "url"];

  const headerEntries = Object.entries(parts.headers);
  if (headerEntries.length > 0) {
    lines.push("headers = {");
    for (const [k, v] of headerEntries) {
      lines.push(`    ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
    }
    lines.push("}");
    callArgs.push("headers=headers");
  }

  if (parts.basicAuth) {
    callArgs.push(
      `auth=(${JSON.stringify(parts.basicAuth.username)}, ${JSON.stringify(
        parts.basicAuth.password
      )})`
    );
  }

  if (parts.bodyType === "json" && parts.bodyRaw.trim()) {
    const parsed = tryParseJson(parts.bodyRaw);
    if (parsed.ok) {
      lines.push(`payload = ${toPythonLiteral(parsed.value)}`);
      callArgs.push("json=payload");
    } else {
      lines.push(`payload = ${JSON.stringify(parts.bodyRaw)}`);
      callArgs.push("data=payload");
    }
  } else if (parts.bodyType === "raw" && parts.bodyRaw) {
    lines.push(`payload = ${JSON.stringify(parts.bodyRaw)}`);
    callArgs.push("data=payload");
  } else if (parts.bodyType === "urlencoded" && parts.bodyForm.length > 0) {
    lines.push("payload = [");
    for (const f of parts.bodyForm) {
      lines.push(`    (${JSON.stringify(f.key)}, ${JSON.stringify(f.value)}),`);
    }
    lines.push("]");
    callArgs.push("data=payload");
  } else if (parts.bodyType === "form_data" && parts.bodyForm.length > 0) {
    lines.push("files = [");
    for (const f of parts.bodyForm) {
      if (f.fieldType === "file") {
        lines.push(
          `    (${JSON.stringify(f.key)}, (${JSON.stringify(f.filename)}, open(${JSON.stringify(`/path/to/${f.filename}`)}, "rb"))),`
        );
      } else {
        lines.push(`    (${JSON.stringify(f.key)}, (None, ${JSON.stringify(f.value)})),`);
      }
    }
    lines.push("]");
    callArgs.push("files=files");
  } else if (parts.bodyType === "binary" && parts.bodyBinary) {
    lines.push(
      `with open(${JSON.stringify(`/path/to/${parts.bodyBinary.filename}`)}, "rb") as f:`
    );
    lines.push("    payload = f.read()");
    callArgs.push("data=payload");
  }

  lines.push("");
  if (callArgs.length <= 3) {
    lines.push(`response = requests.request(${callArgs.join(", ")})`);
  } else {
    lines.push("response = requests.request(");
    for (const arg of callArgs) {
      lines.push(`    ${arg},`);
    }
    lines.push(")");
  }
  lines.push("print(response.status_code, response.text)");

  return lines.join("\n");
}

export function buildCodeSnippet(tab: RequestTab, language: SnippetLanguage): string {
  switch (language) {
    case "curl":
      return buildCurlCommand(tab);
    case "fetch":
      return buildFetchSnippet(tab);
    case "axios":
      return buildAxiosSnippet(tab);
    case "python":
      return buildPythonRequestsSnippet(tab);
  }
}
