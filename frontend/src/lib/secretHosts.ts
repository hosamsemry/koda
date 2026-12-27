import axios, { type AxiosRequestConfig, type AxiosResponse } from "axios";
import { create } from "zustand";

import { apiClient } from "./api";

/**
 * Stored secrets (saved credentials, secret variables) are only sent to hosts the user
 * has approved. When a request would send one somewhere new, the API answers 409 with
 * the host and the secrets involved; the UI asks, and repeats the request naming the
 * host in `allow_secret_hosts` if the user agrees.
 */
export const SECRET_HOST_CONFIRMATION_CODE = "secret_host_confirmation_required";

export interface SecretHostRequest {
  host: string;
  secrets: { kind: "variable" | "request_auth" | "collection_auth"; name: string }[];
}

export interface PendingSecretHostPrompt extends SecretHostRequest {
  id: number;
  resolve: (approved: boolean) => void;
}

interface PromptState {
  queue: PendingSecretHostPrompt[];
  pending: PendingSecretHostPrompt | null;
  ask: (request: SecretHostRequest) => Promise<boolean>;
  answer: (approved: boolean, promptId?: number) => void;
}

let nextPromptId = 1;

export const useSecretHostPrompt = create<PromptState>((set, get) => ({
  queue: [],
  pending: null,
  ask: (request) =>
    new Promise<boolean>((resolve) => {
      const entry: PendingSecretHostPrompt = { ...request, id: nextPromptId++, resolve };
      set((state) => {
        const queue = [...state.queue, entry];
        return { queue, pending: queue[0] ?? null };
      });
    }),
  answer: (approved, promptId) => {
    const state = get();
    const current = state.queue[0];
    if (!current) return;
    if (promptId !== undefined && current.id !== promptId) return;
    const rest = state.queue.slice(1);
    set({ queue: rest, pending: rest[0] ?? null });
    current.resolve(approved);
  },
}));

export function getSecretHostRequest(error: unknown): SecretHostRequest | null {
  if (!axios.isAxiosError(error) || error.response?.status !== 409) return null;
  const payload = error.response.data as
    | { error?: { code?: string; details?: Partial<SecretHostRequest> } }
    | undefined;
  if (payload?.error?.code !== SECRET_HOST_CONFIRMATION_CODE) return null;
  const host = payload.error.details?.host;
  if (!host) return null;
  return { host, secrets: payload.error.details?.secrets ?? [] };
}

export class SecretHostDeclinedError extends Error {
  constructor(host: string) {
    super(`Not sent: you declined to send stored secrets to ${host}.`);
    this.name = "SecretHostDeclinedError";
  }
}

// A request can need more than one answer (a redirect to a further host).
const MAX_CONFIRMATIONS = 4;

/** POST that pauses to ask the user whenever the server needs a host approved. */
export async function postWithSecretHostConfirmation<T>(
  url: string,
  payload: Record<string, unknown>,
  config?: AxiosRequestConfig
): Promise<AxiosResponse<T>> {
  const signal = config?.signal as AbortSignal | undefined;
  const allowed: string[] = [];
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) {
      throw new axios.CanceledError("Request canceled");
    }
    try {
      const body = allowed.length > 0 ? { ...payload, allow_secret_hosts: allowed } : payload;
      return await apiClient.post<T>(url, body, config);
    } catch (error) {
      if (signal?.aborted || axios.isCancel(error)) throw error;
      const request = getSecretHostRequest(error);
      if (!request || attempt >= MAX_CONFIRMATIONS || allowed.includes(request.host)) throw error;
      const approved = await useSecretHostPrompt.getState().ask(request);
      if (signal?.aborted) {
        throw new axios.CanceledError("Request canceled");
      }
      if (!approved) throw new SecretHostDeclinedError(request.host);
      allowed.push(request.host);
    }
  }
}
