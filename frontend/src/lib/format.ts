import type { AuthConfig, AuthType, HttpMethod, RequestTab } from "../types/execution";

const AUTH_CONFIG_KEYS: Record<AuthType, readonly (keyof AuthConfig)[]> = {
  none: [],
  bearer: ["token", "prefix"],
  basic: ["username", "password"],
  api_key: ["key", "value", "add_to"],
  oauth2: [
    "access_token",
    "header_prefix",
    "token_url",
    "client_id",
    "client_secret",
    "scope",
  ],
};

export function sanitizeAuthConfig(
  authType: AuthType,
  authConfig: AuthConfig | undefined
): AuthConfig {
  if (authType === "none" || !authConfig) return {};
  const allowed = AUTH_CONFIG_KEYS[authType] ?? [];
  const cleaned: AuthConfig = {};
  for (const key of allowed) {
    if (authConfig[key] !== undefined) {
      (cleaned as Record<string, unknown>)[key] = authConfig[key];
    }
  }
  return cleaned;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function tryFormatJson(raw: string): { formatted: string; valid: boolean } {
  try {
    const parsed = JSON.parse(raw);
    return { formatted: JSON.stringify(parsed, null, 2), valid: true };
  } catch {
    return { formatted: raw, valid: false };
  }
}

export function methodBadgeClass(method: HttpMethod): string {
  switch (method) {
    case "GET":
      return "text-green-400 bg-green-500/10 border-green-500/30";
    case "POST":
      return "text-amber-400 bg-amber-500/10 border-amber-500/30";
    case "PUT":
      return "text-sky-400 bg-sky-500/10 border-sky-500/30";
    case "PATCH":
      return "text-violet-400 bg-violet-500/10 border-violet-500/30";
    case "DELETE":
      return "text-rose-400 bg-rose-500/10 border-rose-500/30";
    case "HEAD":
      return "text-teal-400 bg-teal-500/10 border-teal-500/30";
    case "OPTIONS":
      return "text-slate-300 bg-slate-500/10 border-slate-500/30";
  }
}

export function methodTextClass(method: HttpMethod): string {
  switch (method) {
    case "GET":
      return "text-green-400";
    case "POST":
      return "text-amber-400";
    case "PUT":
      return "text-sky-400";
    case "PATCH":
      return "text-violet-400";
    case "DELETE":
      return "text-rose-400";
    case "HEAD":
      return "text-teal-400";
    case "OPTIONS":
      return "text-slate-300";
  }
}

export function statusBadgeClass(statusCode: number | null, isError = false): string {
  if (isError || statusCode === null) {
    return "border-rose-500/30 bg-rose-500/15 text-rose-300";
  }
  if (statusCode >= 200 && statusCode < 300) {
    return "border-green-500/30 bg-green-500/15 text-green-300";
  }
  if (statusCode >= 300 && statusCode < 400) {
    return "border-sky-500/30 bg-sky-500/15 text-sky-300";
  }
  if (statusCode >= 400 && statusCode < 500) {
    return "border-amber-500/30 bg-amber-500/15 text-amber-300";
  }
  return "border-rose-500/30 bg-rose-500/15 text-rose-300";
}

function shellEscape(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function normalizeRequestUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{{")) {
    return trimmed;
  }
  if (
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ||
    (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^[a-zA-Z0-9.-]+:(?:\d+|\{\{)/.test(trimmed))
  ) {
    return trimmed;
  }
  return `http://${trimmed}`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea copy for non-HTTPS contexts
    }
  }
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

const MASKED_SECRET = "••••••••";

function appendQueryToUrl(url: string, queryString: string): string {
  if (!queryString) return url;
  const hashIdx = url.indexOf("#");
  const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const fragment = hashIdx >= 0 ? url.slice(hashIdx) : "";
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}${queryString}${fragment}`;
}

function safeCurlSecret(value: string | undefined, placeholder: string): string {
  if (!value) return "";
  return value === MASKED_SECRET ? placeholder : value;
}

export function buildCurlCommand(tab: RequestTab): string {
  const parts: string[] = ["curl", "-X", shellEscape(tab.method)];

  let targetUrl = tab.url.trim() || "http://localhost:8000";
  const enabledParams = tab.queryParams.filter((p) => p.enabled && p.key.trim());
  if (enabledParams.length > 0) {
    const qs = enabledParams
      .map((p) => `${encodeURIComponent(p.key.trim())}=${encodeURIComponent(p.value)}`)
      .join("&");
    targetUrl = appendQueryToUrl(targetUrl, qs);
  }

  const seenHeadersLower = new Set<string>();
  for (const h of tab.headers) {
    if (h.enabled && h.key.trim()) {
      seenHeadersLower.add(h.key.trim().toLowerCase());
      parts.push("-H", shellEscape(`${h.key.trim()}: ${h.value}`));
    }
  }

  if (tab.authType === "bearer" && tab.authConfig.token) {
    if (!seenHeadersLower.has("authorization")) {
      const prefix = tab.authConfig.prefix || "Bearer";
      const token = safeCurlSecret(tab.authConfig.token, "<TOKEN>");
      parts.push("-H", shellEscape(`Authorization: ${prefix} ${token}`));
    }
  } else if (tab.authType === "oauth2" && tab.authConfig.access_token) {
    if (!seenHeadersLower.has("authorization")) {
      const prefix = tab.authConfig.header_prefix || "Bearer";
      const token = safeCurlSecret(tab.authConfig.access_token, "<ACCESS_TOKEN>");
      parts.push("-H", shellEscape(`Authorization: ${prefix} ${token}`));
    }
  } else if (tab.authType === "basic" && (tab.authConfig.username || tab.authConfig.password)) {
    if (!seenHeadersLower.has("authorization")) {
      const pw = safeCurlSecret(tab.authConfig.password, "<PASSWORD>");
      parts.push("-u", shellEscape(`${tab.authConfig.username ?? ""}:${pw}`));
    }
  } else if (tab.authType === "api_key") {
    const apiKeyName = tab.authConfig.key?.trim();
    if (apiKeyName && tab.authConfig.value) {
      const val = safeCurlSecret(tab.authConfig.value, "<API_KEY>");
      if ((tab.authConfig.add_to || "header") === "header") {
        if (!seenHeadersLower.has(apiKeyName.toLowerCase())) {
          parts.push("-H", shellEscape(`${apiKeyName}: ${val}`));
        }
      } else {
        targetUrl = appendQueryToUrl(
          targetUrl,
          `${encodeURIComponent(apiKeyName)}=${encodeURIComponent(val)}`
        );
      }
    }
  }

  if (tab.bodyType === "json" && tab.bodyRaw.trim()) {
    if (!seenHeadersLower.has("content-type")) {
      parts.push("-H", shellEscape("Content-Type: application/json"));
    }
    parts.push("--data-raw", shellEscape(tab.bodyRaw));
  } else if (tab.bodyType === "raw" && tab.bodyRaw) {
    if (!seenHeadersLower.has("content-type")) {
      parts.push("-H", shellEscape(`Content-Type: ${tab.bodyRawContentType || "text/plain"}`));
    }
    parts.push("--data-raw", shellEscape(tab.bodyRaw));
  } else if (tab.bodyType === "urlencoded") {
    for (const f of tab.bodyForm.filter((r) => r.enabled && r.key.trim())) {
      parts.push("--data-urlencode", shellEscape(`${f.key.trim()}=${f.value}`));
    }
  } else if (tab.bodyType === "form_data") {
    for (const f of tab.bodyForm.filter((r) => r.enabled && r.key.trim())) {
      if (f.fieldType === "file") {
        const safeName = (f.file?.name || "file").split(/[\\/]/).pop() || "file";
        parts.push("-F", shellEscape(`${f.key.trim()}=@/path/to/${safeName}`));
      } else {
        parts.push("--form-string", shellEscape(`${f.key.trim()}=${f.value}`));
      }
    }
  } else if (tab.bodyType === "binary") {
    const safeName = (tab.bodyBinary?.name || "file").split(/[\\/]/).pop() || "file";
    if (!seenHeadersLower.has("content-type")) {
      parts.push(
        "-H",
        shellEscape(`Content-Type: ${tab.bodyBinary?.type || "application/octet-stream"}`)
      );
    }
    parts.push("--data-binary", shellEscape(`@/path/to/${safeName}`));
  }

  parts.push("--", shellEscape(targetUrl));
  return parts.join(" ");
}
