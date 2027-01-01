import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "../lib/api";
import { postWithSecretHostConfirmation } from "../lib/secretHosts";
import type {
  AuthConfig,
  AuthType,
  BodyType,
  ExecutionResponse,
  HistoryDetailItem,
  HistoryFilters,
  HistoryListItem,
  HttpMethod,
  PaginatedResponse,
} from "../types/execution";
import { ANALYTICS_KEY } from "./useMonitoring";

export const HISTORY_KEY = ["request-history"] as const;

export interface ExecuteRequestPayload {
  workspace_id: string;
  request_id?: string | null;
  collection_id?: string | null;
  environment_id?: string | null;
  method: HttpMethod;
  url: string;
  query_params: { key: string; value: string; enabled: boolean }[];
  headers: { key: string; value: string; enabled: boolean }[];
  body_type: BodyType;
  body_raw: string;
  body_form: {
    key: string;
    value: string;
    enabled: boolean;
    field_type?: "text" | "file";
    filename?: string;
    content_type?: string;
    content_base64?: string;
  }[];
  body_binary?: {
    filename: string;
    content_type: string;
    content_base64: string;
  } | null;
  body_raw_content_type: string;
  auth_type: AuthType;
  auth_config: AuthConfig;
  timeout_ms: number | null;
  follow_redirects: boolean;
  verify_ssl: boolean;
  save_history?: boolean;
  assertions?: {
    target: string;
    property: string;
    operator: string;
    expected_value: string;
    enabled: boolean;
  }[];
}

export function useExecuteRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: ExecuteRequestPayload) => {
      const { data } = await postWithSecretHostConfirmation<ExecutionResponse>(
        "/execution/send/",
        { ...payload },
        { timeout: 130_000 }
      );
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: HISTORY_KEY });
      queryClient.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export interface OAuth2TokenPayload {
  token_url: string;
  client_id: string;
  client_secret: string;
  scope?: string;
  workspace_id?: string | null;
  request_id?: string | null;
  collection_id?: string | null;
  environment_id?: string | null;
}

export function useFetchOAuth2Token() {
  return useMutation({
    mutationFn: async (payload: OAuth2TokenPayload) => {
      const { data } = await postWithSecretHostConfirmation<{
        access_token: string;
        token_type: string;
        expires_in?: number;
        scope?: string;
      }>("/execution/oauth2/token/", { ...payload });
      return data;
    },
  });
}

export function useRequestHistory(filters: HistoryFilters) {
  return useQuery({
    queryKey: [...HISTORY_KEY, filters],
    enabled: Boolean(filters.workspace),
    queryFn: async () => {
      const params: Record<string, string | number> = {};
      if (filters.workspace) params.workspace = filters.workspace;
      if (filters.method) params.method = filters.method;
      if (filters.status_class) params.status_class = filters.status_class;
      if (filters.search?.trim()) params.search = filters.search.trim();
      if (filters.page && filters.page > 1) params.page = filters.page;

      const { data } = await apiClient.get<PaginatedResponse<HistoryListItem>>(
        "/execution/history/",
        { params }
      );
      return data;
    },
  });
}

export async function fetchHistoryDetail(id: string): Promise<HistoryDetailItem> {
  const { data } = await apiClient.get<HistoryDetailItem>(`/execution/history/${id}/`);
  return data;
}

export function useDeleteHistoryItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/execution/history/${id}/`);
      return id;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: HISTORY_KEY });
      queryClient.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useClearHistory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (workspaceId: string) => {
      const { data } = await apiClient.post<{ deleted_count: number }>(
        "/execution/history/clear/",
        { workspace_id: workspaceId }
      );
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: HISTORY_KEY });
      queryClient.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}
