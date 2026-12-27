import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "../lib/api";
import type {
  CollectionTreeNode,
  SavedApiRequest,
  SavedKeyValue,
} from "../types/collections";
import type { AuthConfig, AuthType, BodyType, HttpMethod } from "../types/execution";
import { VARIABLES_KEY } from "./useEnvironments";
import { ANALYTICS_KEY, MONITOR_ALERTS_KEY, MONITOR_CHECKS_KEY, MONITORS_KEY } from "./useMonitoring";

export const COLLECTIONS_TREE_KEY = ["collections-tree"] as const;
const COLLECTION_DOCS_KEY = ["collection-docs"] as const;

function invalidateCollectionGraph(
  qc: ReturnType<typeof useQueryClient>,
  opts?: { cascades?: boolean }
) {
  qc.invalidateQueries({ queryKey: COLLECTIONS_TREE_KEY });
  qc.invalidateQueries({ queryKey: COLLECTION_DOCS_KEY });
  if (opts?.cascades) {
    qc.invalidateQueries({ queryKey: ["test-suites"] });
    qc.invalidateQueries({ queryKey: MONITORS_KEY });
    qc.invalidateQueries({ queryKey: MONITOR_ALERTS_KEY });
    qc.invalidateQueries({ queryKey: MONITOR_CHECKS_KEY });
    qc.invalidateQueries({ queryKey: VARIABLES_KEY });
    qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
  }
}

export function useCollectionsTree(workspaceId: string | null) {
  return useQuery({
    queryKey: [...COLLECTIONS_TREE_KEY, workspaceId],
    enabled: Boolean(workspaceId),
    queryFn: async () => {
      const { data } = await apiClient.get<CollectionTreeNode[]>("/collections/tree/", {
        params: { workspace: workspaceId },
      });
      return data;
    },
  });
}

export async function fetchSavedRequest(id: string): Promise<SavedApiRequest> {
  const { data } = await apiClient.get<SavedApiRequest>(`/collections/requests/${id}/`);
  return data;
}

export async function exportCollectionJson(
  collectionId: string,
  exportFormat: "native" | "postman"
): Promise<Record<string, unknown>> {
  const { data } = await apiClient.get<Record<string, unknown>>(
    `/collections/${collectionId}/export/`,
    { params: { export_format: exportFormat } }
  );
  return data;
}

export function useCreateCollection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: {
      workspace: string;
      name: string;
      description?: string;
    }) => {
      const { data } = await apiClient.post("/collections/", payload);
      return data;
    },
    onSuccess: () => invalidateCollectionGraph(qc),
  });
}

export function useUpdateCollection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      payload,
    }: {
      id: string;
      payload: { name?: string; description?: string };
    }) => {
      const { data } = await apiClient.patch(`/collections/${id}/`, payload);
      return data;
    },
    onSuccess: () => invalidateCollectionGraph(qc),
  });
}

export function useDeleteCollection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/collections/${id}/`);
      return id;
    },
    onSuccess: () => invalidateCollectionGraph(qc, { cascades: true }),
  });
}

export function useCreateFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: {
      collection: string;
      parent?: string | null;
      name: string;
      description?: string;
    }) => {
      const { data } = await apiClient.post("/collections/folders/", payload);
      return data;
    },
    onSuccess: () => invalidateCollectionGraph(qc),
  });
}

export function useUpdateFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      payload,
    }: {
      id: string;
      payload: { name?: string; description?: string; parent?: string | null };
    }) => {
      const { data } = await apiClient.patch(`/collections/folders/${id}/`, payload);
      return data;
    },
    onSuccess: () => invalidateCollectionGraph(qc),
  });
}

export function useDeleteFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/collections/folders/${id}/`);
      return id;
    },
    onSuccess: () => invalidateCollectionGraph(qc, { cascades: true }),
  });
}

export interface SaveApiRequestPayload {
  collection: string;
  folder?: string | null;
  name: string;
  description?: string;
  method: HttpMethod;
  url: string;
  query_params: SavedKeyValue[];
  headers: SavedKeyValue[];
  body_type: BodyType;
  body_raw: string;
  body_form: SavedKeyValue[];
  body_raw_content_type: string;
  auth_type: AuthType;
  auth_config: AuthConfig;
  timeout_ms: number | null;
  follow_redirects: boolean;
  verify_ssl: boolean;
}

export function useCreateSavedRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: SaveApiRequestPayload) => {
      const { data } = await apiClient.post<SavedApiRequest>("/collections/requests/", payload);
      return data;
    },
    onSuccess: () => invalidateCollectionGraph(qc),
  });
}

export function useUpdateSavedRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      payload,
    }: {
      id: string;
      payload: Partial<SaveApiRequestPayload>;
    }) => {
      const { data } = await apiClient.patch<SavedApiRequest>(
        `/collections/requests/${id}/`,
        payload
      );
      return data;
    },
    onSuccess: () => invalidateCollectionGraph(qc, { cascades: true }),
  });
}

export function useDeleteSavedRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/collections/requests/${id}/`);
      return id;
    },
    onSuccess: () => invalidateCollectionGraph(qc, { cascades: true }),
  });
}

export function useDuplicateSavedRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data } = await apiClient.post<SavedApiRequest>(
        `/collections/requests/${id}/duplicate/`
      );
      return data;
    },
    onSuccess: () => invalidateCollectionGraph(qc),
  });
}

export function useReorderCollection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      collectionId,
      folders = [],
      requests = [],
    }: {
      collectionId: string;
      folders?: { id: string; parent_id?: string | null; position: number }[];
      requests?: { id: string; folder_id?: string | null; position: number }[];
    }) => {
      const { data } = await apiClient.post(`/collections/${collectionId}/reorder/`, {
        folders,
        requests,
      });
      return data;
    },
    onSuccess: () => invalidateCollectionGraph(qc),
  });
}

export function useImportCollection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { workspace_id: string; payload: Record<string, unknown> }) => {
      const { data } = await apiClient.post("/collections/import/", body);
      return data;
    },
    onSuccess: () => invalidateCollectionGraph(qc),
  });
}
