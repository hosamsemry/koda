import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "../lib/api";
import type { Environment, ScopedVariable, VariableScope } from "../types/collections";

export const ENVIRONMENTS_KEY = ["environments"] as const;
export const VARIABLES_KEY = ["scoped-variables"] as const;

export function useEnvironments(workspaceId: string | null) {
  return useQuery({
    queryKey: [...ENVIRONMENTS_KEY, workspaceId],
    enabled: Boolean(workspaceId),
    queryFn: async () => {
      const { data } = await apiClient.get<Environment[]>("/environments/", {
        params: { workspace: workspaceId },
      });
      return data;
    },
  });
}

export function useCreateEnvironment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: {
      workspace: string;
      name: string;
      description?: string;
      is_active?: boolean;
      variables?: ScopedVariable[];
    }) => {
      const { data } = await apiClient.post<Environment>("/environments/", payload);
      return data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ENVIRONMENTS_KEY }),
  });
}

export function useUpdateEnvironment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      payload,
    }: {
      id: string;
      payload: {
        name?: string;
        description?: string;
        is_active?: boolean;
        variables?: ScopedVariable[];
      };
    }) => {
      const { data } = await apiClient.patch<Environment>(`/environments/${id}/`, payload);
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ENVIRONMENTS_KEY });
      qc.invalidateQueries({ queryKey: VARIABLES_KEY });
      qc.invalidateQueries({ queryKey: ["monitors"] });
      qc.invalidateQueries({ queryKey: ["test-suites"] });
      qc.invalidateQueries({ queryKey: ["test-runs"] });
    },
  });
}

export function useDeleteEnvironment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/environments/${id}/`);
      return id;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ENVIRONMENTS_KEY });
      qc.invalidateQueries({ queryKey: VARIABLES_KEY });
      qc.invalidateQueries({ queryKey: ["test-suites"] });
      qc.invalidateQueries({ queryKey: ["monitors"] });
    },
  });
}

export function useDuplicateEnvironment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data } = await apiClient.post<Environment>(`/environments/${id}/duplicate/`);
      return data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ENVIRONMENTS_KEY }),
  });
}

export function useActivateEnvironment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: { workspace_id: string; environment_id: string | null }) => {
      const { data } = await apiClient.post("/environments/activate/", payload);
      return data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ENVIRONMENTS_KEY }),
  });
}

export function useScopedVariables(params: {
  workspaceId: string | null;
  scope: VariableScope;
  collectionId?: string | null;
  environmentId?: string | null;
  enabled?: boolean;
}) {
  const ready =
    Boolean(params.workspaceId) &&
    (params.enabled ?? true) &&
    (params.scope === "global" ||
      (params.scope === "collection" && Boolean(params.collectionId)) ||
      (params.scope === "environment" && Boolean(params.environmentId)));

  return useQuery({
    queryKey: [
      ...VARIABLES_KEY,
      params.workspaceId,
      params.scope,
      params.collectionId ?? null,
      params.environmentId ?? null,
    ],
    enabled: ready,
    queryFn: async () => {
      const query: Record<string, string> = {
        workspace: params.workspaceId!,
        scope: params.scope,
      };
      if (params.collectionId) query.collection = params.collectionId;
      if (params.environmentId) query.environment = params.environmentId;
      const { data } = await apiClient.get<ScopedVariable[]>("/environments/variables/", {
        params: query,
      });
      return data;
    },
  });
}

export function useSyncScopedVariables() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: {
      workspace_id: string;
      scope: VariableScope;
      collection_id?: string | null;
      environment_id?: string | null;
      variables: ScopedVariable[];
    }) => {
      const { data } = await apiClient.put<ScopedVariable[]>("/environments/variables/", payload);
      return data;
    },
    onSuccess: (data, vars) => {
      qc.setQueryData(
        [
          ...VARIABLES_KEY,
          vars.workspace_id,
          vars.scope,
          vars.collection_id ?? null,
          vars.environment_id ?? null,
        ],
        data
      );
      qc.invalidateQueries({ queryKey: VARIABLES_KEY });
      qc.invalidateQueries({ queryKey: ENVIRONMENTS_KEY });
      qc.invalidateQueries({ queryKey: ["collection-docs"] });
    },
  });
}
