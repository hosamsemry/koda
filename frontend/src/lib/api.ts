import axios from "axios";

const baseURL = import.meta.env.VITE_API_BASE_URL || "/api/v1";

export const API_TOKEN_HEADER = "X-Koda-Token";

/**
 * The desktop app requires a per-launch token on every API call. The server writes it
 * into the index.html it serves, which only pages from that origin can read.
 */
export function readApiToken(doc: Document | undefined = globalThis.document): string {
  return doc?.querySelector('meta[name="koda-api-token"]')?.getAttribute("content")?.trim() ?? "";
}

const apiToken = readApiToken();

export const apiClient = axios.create({
  baseURL,
  headers: {
    "Content-Type": "application/json",
    ...(apiToken ? { [API_TOKEN_HEADER]: apiToken } : {}),
  },
  timeout: 15000,
});

function formatErrorDetails(details: unknown): string | null {
  if (details === null || details === undefined) return null;
  if (typeof details === "string") return details.trim() || null;
  if (typeof details === "number" || typeof details === "boolean") return String(details);
  if (Array.isArray(details)) {
    const parts = details
      .map((item) => formatErrorDetails(item))
      .filter((s): s is string => Boolean(s));
    return parts.length > 0 ? parts.join("; ") : null;
  }
  if (typeof details === "object") {
    const entries = Object.entries(details as Record<string, unknown>)
      .map(([field, val]) => {
        const msg = formatErrorDetails(val);
        if (!msg) return null;
        return field === "non_field_errors" ? msg : `${field}: ${msg}`;
      })
      .filter((s): s is string => Boolean(s));
    return entries.length > 0 ? entries.join(" · ") : null;
  }
  return null;
}

export function extractApiError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    let rawData: unknown = error.response?.data;
    if (typeof rawData === "string" && rawData.trim().startsWith("{")) {
      try {
        rawData = JSON.parse(rawData);
      } catch {
        // Keep raw string fallback
      }
    }
    const payload = rawData as { error?: { message?: string; details?: unknown } } | undefined;
    const formattedDetails = formatErrorDetails(payload?.error?.details);
    if (formattedDetails) {
      return formattedDetails;
    }
    if (payload?.error?.message) {
      return payload.error.message;
    }
    if (error.message) {
      return error.message;
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return "An unexpected error occurred.";
}
