import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "../lib/api";
import type { PaginatedResponse } from "../types/execution";
import type {
  AssertionRule,
  TestRunDetail,
  TestRunSummary,
  TestSuite,
  VariableExtractorRule,
} from "../types/testing";
import { COLLECTIONS_TREE_KEY } from "./useCollections";
import { HISTORY_KEY } from "./useExecution";
import { ANALYTICS_KEY } from "./useMonitoring";

export const TEST_SUITES_KEY = ["test-suites"] as const;
export const TEST_RUNS_KEY = ["test-runs"] as const;

export function useSyncRequestRules() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      requestId,
      assertions,
      extractors,
    }: {
      requestId: string;
      assertions: Omit<AssertionRule, "id">[];
      extractors: Omit<VariableExtractorRule, "id">[];
    }) => {
      const { data } = await apiClient.put(`/testing/requests/${requestId}/rules/`, {
        assertions,
        extractors,
      });
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: TEST_SUITES_KEY });
      qc.invalidateQueries({ queryKey: COLLECTIONS_TREE_KEY });
    },
  });
}

export function useTestSuites(workspaceId: string | null) {
  return useQuery({
    queryKey: [...TEST_SUITES_KEY, workspaceId],
    enabled: Boolean(workspaceId),
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data } = await apiClient.get<TestSuite[]>("/testing/suites/", {
        params: { workspace: workspaceId },
      });
      return data;
    },
  });
}

export interface TestSuitePayload {
  workspace?: string;
  environment?: string | null;
  name: string;
  description?: string;
  stop_on_failure?: boolean;
  schedule_enabled?: boolean;
  cron_expression?: string;
  steps?: {
    id?: string;
    request: string;
    enabled: boolean;
    continue_on_failure: boolean;
  }[];
}

export function useCreateTestSuite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: TestSuitePayload & { workspace: string }) => {
      const { data } = await apiClient.post<TestSuite>("/testing/suites/", payload);
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: TEST_SUITES_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useUpdateTestSuite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, payload }: { id: string; payload: Partial<TestSuitePayload> }) => {
      const { data } = await apiClient.patch<TestSuite>(`/testing/suites/${id}/`, payload);
      return data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: TEST_SUITES_KEY }),
  });
}

export function useDeleteTestSuite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/testing/suites/${id}/`);
      return id;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: TEST_SUITES_KEY });
      qc.invalidateQueries({ queryKey: TEST_RUNS_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useDuplicateTestSuite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data } = await apiClient.post<TestSuite>(`/testing/suites/${id}/duplicate/`);
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: TEST_SUITES_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useRunTestSuite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      suiteId,
      environmentId,
    }: {
      suiteId: string;
      environmentId?: string | null;
    }) => {
      const { data } = await apiClient.post<TestRunDetail>(
        `/testing/suites/${suiteId}/run/`,
        {
          ...(environmentId !== undefined ? { environment_id: environmentId } : {}),
        },
        { timeout: 180_000 }
      );
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: TEST_SUITES_KEY });
      qc.invalidateQueries({ queryKey: TEST_RUNS_KEY });
      qc.invalidateQueries({ queryKey: HISTORY_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useDeleteTestRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (runId: string) => {
      await apiClient.delete(`/testing/runs/${runId}/`);
      return runId;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: TEST_RUNS_KEY });
      qc.invalidateQueries({ queryKey: TEST_SUITES_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useTestRuns(suiteId: string | null) {
  return useQuery({
    queryKey: [...TEST_RUNS_KEY, suiteId],
    enabled: Boolean(suiteId),
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data } = await apiClient.get<PaginatedResponse<TestRunSummary>>("/testing/runs/", {
        params: { test_suite: suiteId },
      });
      return data.results;
    },
  });
}

export function useTestRunDetail(runId: string | null) {
  return useQuery({
    queryKey: [...TEST_RUNS_KEY, "detail", runId],
    enabled: Boolean(runId),
    queryFn: async () => {
      const { data } = await apiClient.get<TestRunDetail>(`/testing/runs/${runId}/`);
      return data;
    },
  });
}
