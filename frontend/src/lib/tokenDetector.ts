import type { ExecutionResponse } from "../types/execution";

export interface DetectedToken {
  id: string;
  source: "json" | "header";
  path: string;
  label: string;
  token: string;
  prefix: string;
  isJwt: boolean;
  priority: number;
}

const MAX_SCAN_BODY_LENGTH = 512 * 1024;
const MAX_JSON_DEPTH = 4;
const MAX_OBJECT_KEYS = 100;

const PRIMARY_ACCESS_KEYS = new Set([
  "accesstoken",
  "idtoken",
  "jwt",
  "jwttoken",
  "bearertoken",
]);

const GENERAL_TOKEN_KEYS = new Set([
  "token",
  "authtoken",
  "apitoken",
  "sessiontoken",
  "securitytoken",
  "oauthtoken",
  "oauth2token",
]);

const REFRESH_TOKEN_KEYS = new Set(["refreshtoken"]);

const TOKEN_HEADERS = new Set([
  "authorization",
  "x-auth-token",
  "x-access-token",
  "x-jwt-token",
  "x-session-token",
  "x-token",
  "access-token",
  "auth-token",
]);

const NON_TOKEN_WORDS = new Set([
  "true",
  "false",
  "null",
  "none",
  "undefined",
  "enabled",
  "disabled",
  "readonly",
  "read-only",
  "read_only",
  "readwrite",
  "read-write",
  "read_write",
  "public",
  "private",
  "granted",
  "denied",
  "allowed",
  "expired",
  "invalid",
  "pending",
  "active",
  "inactive",
]);

const JWT_REGEX = /^eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*$/;
const AUTH_SCHEME_REGEX = /^(Bearer|JWT|Token)\s+(\S+)$/i;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_\s]/g, "");
}

function normalizePrefix(raw: string | undefined): string {
  const cleaned = (raw ?? "").trim();
  if (!cleaned) return "Bearer";
  if (cleaned.toLowerCase() === "bearer") return "Bearer";
  if (cleaned.toLowerCase() === "jwt") return "JWT";
  if (cleaned.toLowerCase() === "token") return "Token";
  return cleaned;
}

export function isJwtString(value: string): boolean {
  return JWT_REGEX.test(value.trim());
}

function stripTokenPrefix(
  rawValue: string,
  fallbackPrefix: string
): { token: string; prefix: string } {
  const trimmed = rawValue.trim();
  const match = AUTH_SCHEME_REGEX.exec(trimmed);
  if (match) {
    return {
      prefix: normalizePrefix(match[1]),
      token: match[2],
    };
  }
  return { token: trimmed, prefix: normalizePrefix(fallbackPrefix) };
}

function isLikelyTokenValue(token: string, minLength = 8): boolean {
  if (!token || token.length < minLength || token.length > 16384) return false;
  if (/\s/.test(token)) return false;
  if (token === "[REDACTED]" || /^•+$/.test(token)) return false;
  if (/^https?:\/\//i.test(token)) return false;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(token)) return false;
  if (/^\d{4}-\d{2}-\d{2}T/.test(token)) return false;
  if (/^\d+$/.test(token)) return false;
  if (NON_TOKEN_WORDS.has(token.toLowerCase())) return false;
  return true;
}

function formatJsonPath(segments: string[]): string {
  let path = "$";
  for (const seg of segments) {
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(seg)) {
      path += `.${seg}`;
    } else {
      path += `[${JSON.stringify(seg)}]`;
    }
  }
  return path;
}

function findPrefixHint(obj: Record<string, unknown>, root: Record<string, unknown>): string {
  for (const source of [obj, root]) {
    for (const [k, v] of Object.entries(source)) {
      if (typeof v !== "string") continue;
      const norm = normalizeKey(k);
      if (norm === "tokentype" || norm === "authscheme" || norm === "scheme") {
        const trimmed = v.trim();
        if (trimmed && trimmed.length <= 24 && !/\s/.test(trimmed)) {
          return normalizePrefix(trimmed);
        }
      }
    }
  }
  return "Bearer";
}

function classifyJsonKey(
  rawKey: string,
  token: string,
  isJwt: boolean
): number | null {
  const norm = normalizeKey(rawKey);

  if (PRIMARY_ACCESS_KEYS.has(norm)) {
    return isLikelyTokenValue(token, 8) ? 1 : null;
  }

  // Common frameworks like Django SimpleJWT use `{ "access": "<jwt>", "refresh": "<jwt>" }`
  if (norm === "access") {
    return isJwt || isLikelyTokenValue(token, 16) ? 1 : null;
  }

  if (GENERAL_TOKEN_KEYS.has(norm)) {
    return isLikelyTokenValue(token, 8) ? 2 : null;
  }

  if (REFRESH_TOKEN_KEYS.has(norm)) {
    return isLikelyTokenValue(token, 8) ? 5 : null;
  }

  if (norm === "refresh") {
    return isJwt || isLikelyTokenValue(token, 16) ? 5 : null;
  }

  if (isJwt) {
    return 4;
  }

  return null;
}

function scanJsonObject(
  obj: Record<string, unknown>,
  root: Record<string, unknown>,
  segments: string[],
  depth: number,
  results: DetectedToken[]
) {
  if (depth > MAX_JSON_DEPTH) return;
  const entries = Object.entries(obj);
  if (entries.length > MAX_OBJECT_KEYS) return;

  const prefixHint = findPrefixHint(obj, root);

  for (const [key, value] of entries) {
    if (typeof value === "string") {
      const { token, prefix } = stripTokenPrefix(value, prefixHint);
      const isJwt = isJwtString(token);
      const priority = classifyJsonKey(key, token, isJwt);
      if (priority !== null) {
        const nextSegments = [...segments, key];
        const path = formatJsonPath(nextSegments);
        results.push({
          id: `json:${path}`,
          source: "json",
          path,
          label: nextSegments.join("."),
          token,
          prefix,
          isJwt,
          priority,
        });
      }
    } else if (
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      depth < MAX_JSON_DEPTH
    ) {
      scanJsonObject(
        value as Record<string, unknown>,
        root,
        [...segments, key],
        depth + 1,
        results
      );
    }
  }
}

export function detectResponseTokens(response: ExecutionResponse | null): DetectedToken[] {
  if (!response || response.is_error) return [];
  if (
    response.status_code === null ||
    response.status_code < 200 ||
    response.status_code >= 300
  ) {
    return [];
  }

  const found: DetectedToken[] = [];

  // 1. Scan JSON body when present and reasonably sized
  const body = response.response_body ?? "";
  if (body.length > 0 && body.length <= MAX_SCAN_BODY_LENGTH) {
    const trimmedBody = body.trim();
    const looksLikeJsonObject =
      trimmedBody.startsWith("{") && trimmedBody.endsWith("}");
    if (response.is_json || looksLikeJsonObject) {
      try {
        const parsed: unknown = JSON.parse(trimmedBody);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          const root = parsed as Record<string, unknown>;
          scanJsonObject(root, root, [], 0, found);
        }
      } catch {
        // Ignore non-JSON or truncated JSON bodies
      }
    }
  }

  // 2. Scan token-bearing response headers
  for (const [headerName, headerValue] of Object.entries(response.response_headers ?? {})) {
    const lower = headerName.toLowerCase().trim();
    if (!TOKEN_HEADERS.has(lower) || typeof headerValue !== "string") continue;

    // Skip Basic credentials in Authorization headers
    if (lower === "authorization" && /^basic\s+/i.test(headerValue.trim())) {
      continue;
    }

    const { token, prefix } = stripTokenPrefix(headerValue, "Bearer");
    const isJwt = isJwtString(token);
    if (!isLikelyTokenValue(token, 8)) continue;

    found.push({
      id: `header:${lower}`,
      source: "header",
      path: `Header: ${headerName}`,
      label: headerName,
      token,
      prefix,
      isJwt,
      priority: 3,
    });
  }

  // Sort by priority (lower number first), prefer shallower JSON paths, then deduplicate by token value
  found.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const depthDiff = a.path.split(".").length - b.path.split(".").length;
    if (depthDiff !== 0) return depthDiff;
    return a.path.localeCompare(b.path);
  });

  const seenTokens = new Set<string>();
  const deduped: DetectedToken[] = [];
  for (const item of found) {
    if (seenTokens.has(item.token)) continue;
    seenTokens.add(item.token);
    deduped.push(item);
  }

  return deduped;
}

export function maskTokenPreview(token: string): string {
  const clean = token.trim();
  if (!clean) return "";
  if (clean.length <= 12) {
    return `${clean.slice(0, 3)}•••${clean.slice(-2)}`;
  }
  return `${clean.slice(0, 8)}•••${clean.slice(-4)}`;
}
