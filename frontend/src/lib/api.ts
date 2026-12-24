import axios from "axios";

const baseURL = import.meta.env.VITE_API_BASE_URL || "/api/v1";

export const apiClient = axios.create({
  baseURL,
  headers: {
    "Content-Type": "application/json",
  },
  timeout: 15000,
});

export function extractApiError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const payload = error.response?.data as
      | { error?: { message?: string; details?: Record<string, string[]> | string[] } }
      | undefined;
    if (payload?.error?.message) {
      return payload.error.message;
    }
    if (error.message) {
      return error.message;
    }
  }
  return "An unexpected error occurred.";
}
