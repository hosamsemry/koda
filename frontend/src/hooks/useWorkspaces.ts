import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "../lib/api";
import type { HealthStatus, Workspace, WorkspacePayload } from "../types/workspace";

export const WORKSPACES_KEY = ["workspaces"] as const;
export const HEALTH_KEY = ["health"] as const;

export function useHealth() {
  return useQuery({
    queryKey: HEALTH_KEY,
    queryFn: async () => {
      const { data } = await apiClient.get<HealthStatus>("/health/");
      return data;
    },
    refetchInterval: 30_000,
    retry: 1,
  });
}

export function useWorkspaces() {
  return useQuery({
    queryKey: WORKSPACES_KEY,
    queryFn: async () => {
      const { data } = await apiClient.get<Workspace[]>("/workspaces/");
      return data;
    },
  });
}

export function useCreateWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: WorkspacePayload) => {
      const { data } = await apiClient.post<Workspace>("/workspaces/", payload);
      return data;
    },
    onSuccess: (created) => {
      queryClient.setQueryData<Workspace[]>(WORKSPACES_KEY, (prev = []) => {
        const updated = created.is_default
          ? prev.map((w) => ({ ...w, is_default: false }))
          : prev;
        return [...updated.filter((w) => w.id !== created.id), created];
      });
      queryClient.invalidateQueries({ queryKey: WORKSPACES_KEY });
    },
  });
}

export function useUpdateWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, payload }: { id: string; payload: Partial<WorkspacePayload> }) => {
      const { data } = await apiClient.patch<Workspace>(`/workspaces/${id}/`, payload);
      return data;
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<Workspace[]>(WORKSPACES_KEY, (prev = []) =>
        prev.map((w) => {
          if (w.id === updated.id) return updated;
          return updated.is_default ? { ...w, is_default: false } : w;
        })
      );
      queryClient.invalidateQueries({ queryKey: WORKSPACES_KEY });
    },
  });
}

export function useDeleteWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/workspaces/${id}/`);
      return id;
    },
    onSuccess: (deletedId) => {
      queryClient.setQueryData<Workspace[]>(WORKSPACES_KEY, (prev = []) =>
        prev.filter((w) => w.id !== deletedId)
      );
      queryClient.invalidateQueries({ queryKey: WORKSPACES_KEY });
    },
  });
}
