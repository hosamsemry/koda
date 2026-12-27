import { createEmptyRow } from "../store/useRequestStore";
import type { KeyValueRow } from "../types/execution";

export interface SplitUrlResult {
  baseUrl: string;
  queryString: string;
  fragment: string;
  hasQueryDelimiter: boolean;
}

/**
 * Splits a URL into base URL, query string (without '?'), and fragment (with '#'),
 * without using `new URL()` so `{{variable}}` templates are preserved verbatim.
 */
export function splitUrlQuery(rawUrl: string): SplitUrlResult {
  const hashIdx = rawUrl.indexOf("#");
  const withoutHash = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const fragment = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";
  const queryIdx = withoutHash.indexOf("?");
  if (queryIdx < 0) {
    return {
      baseUrl: withoutHash,
      queryString: "",
      fragment,
      hasQueryDelimiter: false,
    };
  }
  return {
    baseUrl: withoutHash.slice(0, queryIdx),
    queryString: withoutHash.slice(queryIdx + 1),
    fragment,
    hasQueryDelimiter: true,
  };
}

function safeDecodeURIComponent(value: string): string {
  // Replace '+' with space only if it looks like standard query encoding
  const normalized = value.replace(/\+/g, " ");
  try {
    return decodeURIComponent(normalized);
  } catch {
    return value;
  }
}

/**
 * Encodes a query param key or value while keeping `{{variable}}` segments readable
 * and avoiding double-encoding common safe characters.
 */
function encodeQueryPart(value: string): string {
  if (!value) return "";
  // Split around {{...}} tokens so variable placeholders stay human-readable in the URL bar
  const parts = value.split(/(\{\{[^}]+\}\})/g);
  return parts
    .map((part) => {
      if (part.startsWith("{{") && part.endsWith("}}")) return part;
      return encodeURIComponent(part)
        .replace(/%20/g, "%20")
        .replace(/%2F/gi, "/")
        .replace(/%3A/gi, ":");
    })
    .join("");
}

export interface ParsedQueryParam {
  key: string;
  value: string;
}

/**
 * Parses a raw query string (without leading '?') into key-value pairs,
 * preserving `{{variable}}` placeholders and keys without `=`.
 */
export function parseQueryString(queryString: string): ParsedQueryParam[] {
  if (!queryString) return [];
  const pairs: ParsedQueryParam[] = [];
  for (const segment of queryString.split("&")) {
    if (segment === "") continue;
    const eqIdx = segment.indexOf("=");
    if (eqIdx < 0) {
      const key = safeDecodeURIComponent(segment);
      if (key) pairs.push({ key, value: "" });
    } else {
      const key = safeDecodeURIComponent(segment.slice(0, eqIdx));
      const value = safeDecodeURIComponent(segment.slice(eqIdx + 1));
      if (key || value) pairs.push({ key, value });
    }
  }
  return pairs;
}

/**
 * Composes a display URL combining `baseUrl` with enabled `queryParams`
 * while preserving any `#fragment` and avoiding duplicate `?`.
 */
export function composeDisplayUrl(baseUrl: string, queryParams: KeyValueRow[]): string {
  const enabled = queryParams.filter((p) => p.enabled && p.key.trim() !== "");
  if (enabled.length === 0) return baseUrl;

  const { baseUrl: cleanBase, queryString: existingQs, fragment } = splitUrlQuery(baseUrl);
  const qs = enabled
    .map((p) => {
      const k = encodeQueryPart(p.key.trim());
      const v = encodeQueryPart(p.value);
      return v !== "" ? `${k}=${v}` : k;
    })
    .join("&");

  if (!qs) return baseUrl;
  const combinedQs = existingQs ? `${existingQs}&${qs}` : qs;
  return `${cleanBase}?${combinedQs}${fragment}`;
}

/**
 * Extracts query params from a typed/pasted URL string and merges them with existing
 * disabled rows in `existingRows`, reusing row IDs where possible so table inputs stay stable.
 */
export function syncUrlToQueryParams(
  rawUrl: string,
  existingRows: KeyValueRow[]
): { baseUrl: string; queryParams: KeyValueRow[] } {
  const { baseUrl, queryString, fragment, hasQueryDelimiter } = splitUrlQuery(rawUrl);
  const finalBase = fragment ? `${baseUrl}${fragment}` : baseUrl;

  const disabledRows = existingRows.filter((r) => !r.enabled && (r.key.trim() || r.value.trim()));
  const existingEnabled = existingRows.filter((r) => r.enabled && (r.key.trim() || r.value.trim()));

  if (!hasQueryDelimiter) {
    // User removed `?` and all query params from the URL bar -> keep disabled rows + trailing blank
    const nextRows = [...disabledRows, createEmptyRow()];
    return { baseUrl: finalBase, queryParams: nextRows };
  }

  const parsed = parseQueryString(queryString);
  const nextEnabled: KeyValueRow[] = parsed.map((pair, idx) => {
    const reused = existingEnabled[idx];
    return {
      id: reused ? reused.id : createEmptyRow().id,
      key: pair.key,
      value: pair.value,
      enabled: true,
    };
  });

  const nextRows = [...nextEnabled, ...disabledRows, createEmptyRow()];
  return { baseUrl: finalBase, queryParams: nextRows };
}
