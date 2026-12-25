import axios from "axios";

const baseURL = import.meta.env.VITE_API_BASE_URL || "/api/v1";

export const apiClient = axios.create({
  baseURL,
  headers: {
    "Content-Type": "application/json",
  },
  timeout: 15000,
});

function formatErrorDetails(details: unknown): string | null {
  if (!details) return null;
  if (typeof details === "string") return details;
  if (Array.isArray(details)) {
    const joined = details.map((item) => String(item)).filter(Boolean).join("; ");
    return joined || null;
  }
  if (typeof details === "object") {
    const entries = Object.entries(details as Record<string, unknown>)
      .map(([field, val]) => {
        const msg = Array.isArray(val) ? val.join(", ") : String(val);
        return field === "non_field_errors" ? msg : `${field}: ${msg}`;
      })
      .filter(Boolean);
    return entries.length > 0 ? entries.join(" · ") : null;
  }
  return null;
}

export function extractApiError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const payload = error.response?.data as
      | { error?: { message?: string; details?: unknown } }
      | undefined;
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
  return "An unexpected error occurred.";
}
