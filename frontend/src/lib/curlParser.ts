import { createEmptyRow } from "../store/useRequestStore";
import {
  HTTP_METHODS,
  type AuthConfig,
  type AuthType,
  type BodyType,
  type HttpMethod,
  type KeyValueRow,
} from "../types/execution";
import { parseQueryString, splitUrlQuery } from "./urlParams";

export interface ParsedCurlRequest {
  method: HttpMethod;
  url: string;
  queryParams: KeyValueRow[];
  headers: KeyValueRow[];
  bodyType: BodyType;
  bodyRaw: string;
  bodyForm: KeyValueRow[];
  bodyRawContentType: string;
  authType: AuthType;
  authConfig: AuthConfig;
  verifySsl?: boolean;
  followRedirects?: boolean;
  timeoutMs?: number | null;
  summary: string;
}

const VALID_METHODS = new Set<string>(HTTP_METHODS);

/**
 * Quick check to decide whether pasted clipboard text looks like a cURL command.
 */
export function looksLikeCurl(raw: string): boolean {
  const cleaned = raw.trim().replace(/^\$\s+/, "");
  return /^curl(?:\.exe)?(?:\s|$)/i.test(cleaned);
}

/**
 * Tokenizes a POSIX or Windows-CMD cURL command string into shell arguments.
 * Supports single quotes, double quotes, ANSI-C `$'...'` strings, backslash escapes,
 * and `\` or `^` line continuations.
 */
export function tokenizeCurlCommand(raw: string): string[] {
  // Normalize line continuations (Unix `\<newline>` and Windows CMD `^<newline>`)
  const normalized = raw
    .trim()
    .replace(/^\$\s+/, "")
    .replace(/\\\r?\n/g, " ")
    .replace(/\^\r?\n/g, " ");

  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let inAnsiSingle = false;
  let hasToken = false;

  const pushCurrent = () => {
    if (hasToken || current.length > 0) {
      tokens.push(current);
      current = "";
      hasToken = false;
    }
  };

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    const next = normalized[i + 1];

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      continue;
    }

    if (inAnsiSingle) {
      if (ch === "'") {
        inAnsiSingle = false;
      } else if (ch === "\\" && next !== undefined) {
        i += 1;
        switch (next) {
          case "n":
            current += "\n";
            break;
          case "r":
            current += "\r";
            break;
          case "t":
            current += "\t";
            break;
          case "\\":
            current += "\\";
            break;
          case "'":
            current += "'";
            break;
          case '"':
            current += '"';
            break;
          default:
            current += next;
            break;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (inDouble) {
      if (ch === '"') {
        inDouble = false;
      } else if (ch === "\\" && next !== undefined && (next === '"' || next === "\\" || next === "$" || next === "`")) {
        i += 1;
        current += next;
      } else {
        current += ch;
      }
      continue;
    }

    // Outside quotes
    if (/\s/.test(ch)) {
      pushCurrent();
      continue;
    }

    if (ch === "$" && next === "'") {
      inAnsiSingle = true;
      hasToken = true;
      i += 1;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }

    if (ch === "\\" && next !== undefined) {
      i += 1;
      current += next;
      hasToken = true;
      continue;
    }

    // Windows CMD caret escape outside quotes (e.g. ^" or ^&)
    if (ch === "^" && next !== undefined && !/\s/.test(next)) {
      i += 1;
      current += next;
      hasToken = true;
      continue;
    }

    current += ch;
    hasToken = true;
  }

  pushCurrent();
  return tokens;
}

function makeRow(key: string, value: string): KeyValueRow {
  return { ...createEmptyRow(), key, value, enabled: true };
}

function parseKeyValuePair(entry: string, sep: ":" | "="): [string, string] | null {
  const idx = entry.indexOf(sep);
  if (idx < 0) return null;
  return [entry.slice(0, idx).trim(), entry.slice(idx + 1).trim()];
}

function parseFormEntry(entry: string): [string, string] {
  const idx = entry.indexOf("=");
  if (idx < 0) return [entry.trim(), ""];
  return [entry.slice(0, idx).trim(), entry.slice(idx + 1)];
}

/**
 * Parses a cURL command into structured Koda RequestTab fields.
 * Returns null if the input is not a valid cURL command with a target URL.
 */
export function parseCurlCommand(raw: string): ParsedCurlRequest | null {
  if (!looksLikeCurl(raw)) return null;
  const tokens = tokenizeCurlCommand(raw);
  if (tokens.length < 2) return null;

  // Drop leading `curl` / `curl.exe`
  let idx = 1;
  let explicitMethod: HttpMethod | null = null;
  let forceGet = false;
  let rawUrl = "";
  const rawHeaders: { key: string; value: string }[] = [];
  const dataParts: string[] = [];
  let hasBinaryFileUpload = false;
  const urlencodedParts: string[] = [];
  const formParts: { entry: string; literalString: boolean }[] = [];
  let basicUser: string | null = null;
  let verifySsl: boolean | undefined;
  let followRedirects: boolean | undefined;
  let timeoutMs: number | null | undefined;
  let endOfOptions = false;

  const takeValue = (flag: string, inlineVal: string | null): string | null => {
    if (inlineVal !== null) return inlineVal;
    if (idx + 1 < tokens.length) {
      idx += 1;
      return tokens[idx];
    }
    return flag ? null : null;
  };

  for (; idx < tokens.length; idx += 1) {
    const token = tokens[idx];

    if (endOfOptions) {
      if (!rawUrl) rawUrl = token;
      continue;
    }

    if (token === "--") {
      endOfOptions = true;
      continue;
    }

    if (!token.startsWith("-") || token === "-") {
      if (!rawUrl) rawUrl = token;
      continue;
    }

    // Handle `--flag=value` syntax
    let flag = token;
    let inlineVal: string | null = null;
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx > 2) {
        flag = token.slice(0, eqIdx);
        inlineVal = token.slice(eqIdx + 1);
      }
    } else if (token.length > 2 && /^-[XHduFAebm]/.test(token)) {
      // Short option attached to value, e.g. `-XPOST`
      flag = token.slice(0, 2);
      inlineVal = token.slice(2);
    }

    switch (flag) {
      case "-X":
      case "--request": {
        const val = takeValue(flag, inlineVal)?.toUpperCase();
        if (val && VALID_METHODS.has(val)) {
          explicitMethod = val as HttpMethod;
        }
        break;
      }
      case "--url": {
        const val = takeValue(flag, inlineVal);
        if (val) rawUrl = val;
        break;
      }
      case "-H":
      case "--header": {
        const val = takeValue(flag, inlineVal);
        if (val) {
          const kv = parseKeyValuePair(val, ":");
          if (kv && kv[0]) rawHeaders.push({ key: kv[0], value: kv[1] });
        }
        break;
      }
      case "-b":
      case "--cookie": {
        const val = takeValue(flag, inlineVal);
        if (val) rawHeaders.push({ key: "Cookie", value: val });
        break;
      }
      case "-A":
      case "--user-agent": {
        const val = takeValue(flag, inlineVal);
        if (val) rawHeaders.push({ key: "User-Agent", value: val });
        break;
      }
      case "-e":
      case "--referer": {
        const val = takeValue(flag, inlineVal);
        if (val) rawHeaders.push({ key: "Referer", value: val });
        break;
      }
      case "-u":
      case "--user": {
        const val = takeValue(flag, inlineVal);
        if (val !== null) basicUser = val;
        break;
      }
      case "-d":
      case "--data":
      case "--data-raw":
      case "--data-ascii": {
        const val = takeValue(flag, inlineVal);
        if (val !== null) dataParts.push(val);
        break;
      }
      case "--data-binary": {
        const val = takeValue(flag, inlineVal);
        if (val !== null) {
          if (val.startsWith("@") && val.length > 1) {
            hasBinaryFileUpload = true;
          } else {
            dataParts.push(val);
          }
        }
        break;
      }
      case "--data-urlencode": {
        const val = takeValue(flag, inlineVal);
        if (val !== null) urlencodedParts.push(val);
        break;
      }
      case "-F":
      case "--form": {
        const val = takeValue(flag, inlineVal);
        if (val !== null) formParts.push({ entry: val, literalString: false });
        break;
      }
      case "--form-string": {
        const val = takeValue(flag, inlineVal);
        if (val !== null) formParts.push({ entry: val, literalString: true });
        break;
      }
      case "-G":
      case "--get":
        forceGet = true;
        break;
      case "-I":
      case "--head":
        explicitMethod = "HEAD";
        break;
      case "-k":
      case "--insecure":
        verifySsl = false;
        break;
      case "-L":
      case "--location":
        followRedirects = true;
        break;
      case "-m":
      case "--max-time": {
        const val = takeValue(flag, inlineVal);
        const seconds = val ? Number(val) : NaN;
        if (Number.isFinite(seconds) && seconds > 0) {
          timeoutMs = Math.min(120_000, Math.max(1000, Math.round(seconds * 1000)));
        }
        break;
      }
      // Common flags that take a value we safely ignore
      case "-o":
      case "--output":
      case "--connect-timeout":
      case "--proxy":
      case "-x":
      case "--cacert":
      case "--cert":
      case "--key":
      case "--resolve":
      case "--interface":
        takeValue(flag, inlineVal);
        break;
      default:
        // Ignore boolean flags like --compressed, -s, -v, -i, --http2, etc.
        break;
    }
  }

  if (!rawUrl.trim()) return null;

  // Split URL and query params
  const { baseUrl, queryString, fragment } = splitUrlQuery(rawUrl.trim());
  const finalUrl = fragment ? `${baseUrl}${fragment}` : baseUrl;
  const queryRows: KeyValueRow[] = parseQueryString(queryString).map((p) => makeRow(p.key, p.value));

  // Extract Auth & Content-Type from headers
  let authType: AuthType = "none";
  let authConfig: AuthConfig = {};
  let detectedContentType = "";
  const headers: KeyValueRow[] = [];

  if (basicUser !== null) {
    const colonIdx = basicUser.indexOf(":");
    authType = "basic";
    authConfig =
      colonIdx >= 0
        ? { username: basicUser.slice(0, colonIdx), password: basicUser.slice(colonIdx + 1) }
        : { username: basicUser, password: "" };
  }

  for (const h of rawHeaders) {
    const lower = h.key.toLowerCase();
    if (lower === "authorization" && authType === "none") {
      const bearerMatch = /^(Bearer|Token|JWT)\s+(.+)$/i.exec(h.value);
      if (bearerMatch) {
        authType = "bearer";
        authConfig = { prefix: bearerMatch[1], token: bearerMatch[2].trim() };
        continue;
      }
      const basicMatch = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(h.value);
      if (basicMatch && typeof atob === "function") {
        try {
          const decoded = atob(basicMatch[1]);
          const colonIdx = decoded.indexOf(":");
          authType = "basic";
          authConfig =
            colonIdx >= 0
              ? { username: decoded.slice(0, colonIdx), password: decoded.slice(colonIdx + 1) }
              : { username: decoded, password: "" };
          continue;
        } catch {
          // Keep as raw header if base64 decoding fails
        }
      }
    }
    if (lower === "content-type") {
      detectedContentType = h.value;
    }
    headers.push(makeRow(h.key, h.value));
  }

  // Determine Body
  let bodyType: BodyType = "none";
  let bodyRaw = "";
  let bodyForm: KeyValueRow[] = [];
  let bodyRawContentType = "text/plain";

  if (forceGet && (dataParts.length > 0 || urlencodedParts.length > 0)) {
    const allQueryData = [...dataParts, ...urlencodedParts].join("&");
    for (const pair of parseQueryString(allQueryData)) {
      queryRows.push(makeRow(pair.key, pair.value));
    }
  } else if (formParts.length > 0) {
    bodyType = "form_data";
    bodyForm = formParts.map(({ entry, literalString }) => {
      const [k, v] = parseFormEntry(entry);
      if (!literalString && v.startsWith("@") && v.length > 1) {
        return { ...makeRow(k, ""), fieldType: "file" as const, file: null };
      }
      return makeRow(k, v);
    });
  } else if (hasBinaryFileUpload && dataParts.length === 0) {
    bodyType = "binary";
  } else if (urlencodedParts.length > 0 && dataParts.length === 0) {
    bodyType = "urlencoded";
    bodyForm = urlencodedParts.map((entry) => {
      const [k, v] = parseFormEntry(entry);
      return makeRow(k, v);
    });
  } else if (dataParts.length > 0) {
    const joined = dataParts.join("&");
    const ctLower = detectedContentType.toLowerCase();
    const looksJson =
      ctLower.includes("application/json") ||
      ctLower.includes("+json") ||
      ((joined.trim().startsWith("{") || joined.trim().startsWith("[")) &&
        (() => {
          try {
            JSON.parse(joined);
            return true;
          } catch {
            return false;
          }
        })());

    if (looksJson) {
      bodyType = "json";
      try {
        bodyRaw = JSON.stringify(JSON.parse(joined), null, 2);
      } catch {
        bodyRaw = joined;
      }
    } else if (ctLower.includes("application/x-www-form-urlencoded")) {
      bodyType = "urlencoded";
      bodyForm = parseQueryString(joined).map((p) => makeRow(p.key, p.value));
    } else {
      bodyType = "raw";
      bodyRaw = joined;
      if (detectedContentType) {
        bodyRawContentType = detectedContentType.split(";")[0].trim() || "text/plain";
      }
    }
  }

  // Remove redundant Content-Type header when bodyType sets it automatically
  const filteredHeaders = headers.filter((h) => {
    if (h.key.toLowerCase() !== "content-type") return true;
    if (bodyType === "json" && h.value.toLowerCase().includes("application/json")) return false;
    if (bodyType === "urlencoded" && h.value.toLowerCase().includes("application/x-www-form-urlencoded")) {
      return false;
    }
    if (bodyType === "form_data" && h.value.toLowerCase().includes("multipart/form-data")) return false;
    return true;
  });

  const hasBody = bodyType !== "none";
  const method: HttpMethod = forceGet
    ? "GET"
    : explicitMethod ?? (hasBody ? "POST" : "GET");

  const summaryParts: string[] = [method];
  if (queryRows.length > 0) {
    summaryParts.push(`${queryRows.length} ${queryRows.length === 1 ? "param" : "params"}`);
  }
  if (filteredHeaders.length > 0) {
    summaryParts.push(`${filteredHeaders.length} ${filteredHeaders.length === 1 ? "header" : "headers"}`);
  }
  if (authType !== "none") {
    summaryParts.push(`${authType} auth`);
  }
  if (bodyType !== "none") {
    summaryParts.push(`${bodyType === "json" ? "JSON" : bodyType} body`);
  }

  return {
    method,
    url: finalUrl,
    queryParams: [...queryRows, createEmptyRow()],
    headers: [...filteredHeaders, createEmptyRow()],
    bodyType,
    bodyRaw,
    bodyForm: [...bodyForm, createEmptyRow()],
    bodyRawContentType,
    authType,
    authConfig,
    verifySsl,
    followRedirects,
    timeoutMs,
    summary: summaryParts.join(" · "),
  };
}
