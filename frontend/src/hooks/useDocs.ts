import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "../lib/api";
import type {
  CollectionDoc,
  CreateRequestExamplePayload,
  DocsExportFormat,
  RequestExampleItem,
} from "../types/docs";
import { COLLECTIONS_TREE_KEY } from "./useCollections";

export function useCollectionDocs(collectionId: string | null) {
  return useQuery<CollectionDoc>({
    queryKey: ["collection-docs", collectionId],
    enabled: Boolean(collectionId),
    queryFn: async () => {
      const { data } = await apiClient.get<CollectionDoc>(`/docs/collections/${collectionId}/`);
      return data;
    },
  });
}

export function useCreateRequestExample() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: CreateRequestExamplePayload) => {
      const { data } = await apiClient.post<RequestExampleItem>("/docs/examples/", payload);
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collection-docs"] });
    },
  });
}

export function useDeleteRequestExample() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (exampleId: string) => {
      await apiClient.delete(`/docs/examples/${exampleId}/`);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["collection-docs"] });
    },
  });
}

export function useImportOpenApi() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: {
      workspace_id: string;
      spec: string | Record<string, unknown>;
    }) => {
      const { data } = await apiClient.post<{ id: string; name: string }>(
        "/docs/openapi/import/",
        payload
      );
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: COLLECTIONS_TREE_KEY });
      qc.invalidateQueries({ queryKey: ["collection-docs"] });
      qc.invalidateQueries({ queryKey: ["workspaces"] });
    },
  });
}

export async function downloadCollectionDocs(
  collectionId: string,
  collectionName: string,
  format: DocsExportFormat
): Promise<void> {
  const slug =
    collectionName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "api";

  if (format === "openapi") {
    const { data } = await apiClient.get(`/docs/collections/${collectionId}/export/`, {
      params: { export_format: "openapi" },
    });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    triggerDownload(blob, `${slug}.openapi.json`);
    return;
  }

  const { data } = await apiClient.get<string>(`/docs/collections/${collectionId}/export/`, {
    params: { export_format: format },
    responseType: "text",
  });
  const mime = format === "html" ? "text/html;charset=utf-8" : "text/markdown;charset=utf-8";
  const ext = format === "html" ? "docs.html" : "docs.md";
  triggerDownload(new Blob([data], { type: mime }), `${slug}.${ext}`);
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
