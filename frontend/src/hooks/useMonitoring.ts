import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "../lib/api";
import type {
  AnalyticsDashboardData,
  AnalyticsRange,
  Monitor,
  MonitorAlert,
  MonitorCheck,
  MonitorChecksPage,
  MonitorCheckStatusFilter,
  MonitorMetricsData,
  WebhookTestResult,
} from "../types/monitoring";

export const MONITORS_KEY = ["monitors"] as const;
export const MONITOR_CHECKS_KEY = ["monitor-checks"] as const;
export const MONITOR_METRICS_KEY = ["monitor-metrics"] as const;
export const MONITOR_ALERTS_KEY = ["monitor-alerts"] as const;
export const ANALYTICS_KEY = ["analytics-dashboard"] as const;

export function useMonitors(
  workspaceId: string | null,
  options?: { refetchInterval?: number | false }
) {
  return useQuery({
    queryKey: [...MONITORS_KEY, workspaceId],
    enabled: Boolean(workspaceId),
    refetchInterval: options?.refetchInterval ?? 30_000,
    queryFn: async () => {
      const { data } = await apiClient.get<Monitor[]>("/monitoring/monitors/", {
        params: { workspace: workspaceId },
      });
      return data;
    },
  });
}

export interface MonitorPayload {
  workspace?: string;
  request: string;
  environment?: string | null;
  name: string;
  interval_seconds: number;
  is_active: boolean;
  failure_threshold: number;
  latency_threshold_ms: number | null;
  webhook_url?: string;
}

export function useCreateMonitor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (payload: MonitorPayload & { workspace: string }) => {
      const { data } = await apiClient.post<Monitor>("/monitoring/monitors/", payload);
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: MONITORS_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useUpdateMonitor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, payload }: { id: string; payload: Partial<MonitorPayload> }) => {
      const { data } = await apiClient.patch<Monitor>(`/monitoring/monitors/${id}/`, payload);
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: MONITORS_KEY });
      qc.invalidateQueries({ queryKey: MONITOR_METRICS_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useDeleteMonitor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/monitoring/monitors/${id}/`);
      return id;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: MONITORS_KEY });
      qc.invalidateQueries({ queryKey: MONITOR_CHECKS_KEY });
      qc.invalidateQueries({ queryKey: MONITOR_METRICS_KEY });
      qc.invalidateQueries({ queryKey: MONITOR_ALERTS_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useDuplicateMonitor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data } = await apiClient.post<Monitor>(`/monitoring/monitors/${id}/duplicate/`);
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: MONITORS_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useTestMonitorWebhook() {
  return useMutation({
    mutationFn: async (monitorId: string) => {
      const { data } = await apiClient.post<WebhookTestResult>(
        `/monitoring/monitors/${monitorId}/test-webhook/`,
        {},
        { timeout: 15_000 }
      );
      return data;
    },
  });
}

export async function downloadMonitorChecks(
  monitorId: string,
  monitorName: string,
  hours: number,
  format: "csv" | "json"
): Promise<void> {
  const slug =
    monitorName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "monitor";

  const { data } = await apiClient.get<string>(`/monitoring/monitors/${monitorId}/export/`, {
    params: { hours, export_format: format },
    responseType: "text",
  });
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  const mime = format === "csv" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8";
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${slug}-checks-${hours}h.${format}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function useRunMonitorCheck() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (monitorId: string) => {
      const { data } = await apiClient.post<{ monitor: Monitor; check: MonitorCheck }>(
        `/monitoring/monitors/${monitorId}/check/`,
        {},
        { timeout: 130_000 }
      );
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: MONITORS_KEY });
      qc.invalidateQueries({ queryKey: MONITOR_CHECKS_KEY });
      qc.invalidateQueries({ queryKey: MONITOR_METRICS_KEY });
      qc.invalidateQueries({ queryKey: MONITOR_ALERTS_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useMonitorMetrics(
  monitorId: string | null,
  hours = 24,
  maxPoints = 120,
  options?: { refetchInterval?: number | false }
) {
  return useQuery({
    queryKey: [...MONITOR_METRICS_KEY, monitorId, hours, maxPoints],
    enabled: Boolean(monitorId),
    refetchInterval: options?.refetchInterval ?? 30_000,
    queryFn: async () => {
      const { data } = await apiClient.get<MonitorMetricsData>(
        `/monitoring/monitors/${monitorId}/metrics/`,
        { params: { hours, max_points: maxPoints } }
      );
      return data;
    },
  });
}

export function useMonitorChecks(
  monitorId: string | null,
  hours = 24,
  options?: {
    limit?: number;
    offset?: number;
    status?: MonitorCheckStatusFilter;
    refetchInterval?: number | false;
  }
) {
  const limit = options?.limit ?? 50;
  const offset = options?.offset ?? 0;
  const status = options?.status ?? "all";
  return useQuery({
    queryKey: [...MONITOR_CHECKS_KEY, monitorId, hours, limit, offset, status],
    enabled: Boolean(monitorId),
    refetchInterval: options?.refetchInterval ?? 30_000,
    queryFn: async (): Promise<MonitorChecksPage> => {
      const params: Record<string, string | number> = { hours, limit, offset };
      if (status !== "all") {
        params.status = status;
      }
      const res = await apiClient.get<MonitorCheck[]>(
        `/monitoring/monitors/${monitorId}/checks/`,
        { params }
      );
      const totalHeader = Number(res.headers?.["x-total-count"]);
      const total = Number.isFinite(totalHeader) && totalHeader >= 0 ? totalHeader : res.data.length;
      return { items: res.data, total };
    },
  });
}

export function useMonitorAlerts(params: {
  workspaceId: string | null;
  monitorId?: string | null;
  unacknowledgedOnly?: boolean;
  refetchInterval?: number | false;
}) {
  return useQuery({
    queryKey: [
      ...MONITOR_ALERTS_KEY,
      params.workspaceId,
      params.monitorId ?? null,
      Boolean(params.unacknowledgedOnly),
    ],
    enabled: Boolean(params.workspaceId),
    refetchInterval: params.refetchInterval ?? 30_000,
    queryFn: async () => {
      const query: Record<string, string> = { workspace: params.workspaceId! };
      if (params.monitorId) query.monitor = params.monitorId;
      if (params.unacknowledgedOnly) query.unacknowledged = "true";
      const { data } = await apiClient.get<MonitorAlert[]>("/monitoring/alerts/", {
        params: query,
      });
      return data;
    },
  });
}

export function useAcknowledgeAlert() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (alertId: string) => {
      const { data } = await apiClient.post<MonitorAlert>(
        `/monitoring/alerts/${alertId}/acknowledge/`
      );
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: MONITOR_ALERTS_KEY });
      qc.invalidateQueries({ queryKey: MONITORS_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useAcknowledgeAllAlerts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (params: string | { workspaceId: string; monitorId?: string | null }) => {
      const workspaceId = typeof params === "string" ? params : params.workspaceId;
      const monitorId = typeof params === "string" ? undefined : params.monitorId ?? undefined;
      const { data } = await apiClient.post<{ acknowledged_count: number }>(
        "/monitoring/alerts/acknowledge-all/",
        {
          workspace_id: workspaceId,
          ...(monitorId ? { monitor_id: monitorId } : {}),
        }
      );
      return data;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: MONITOR_ALERTS_KEY });
      qc.invalidateQueries({ queryKey: MONITORS_KEY });
      qc.invalidateQueries({ queryKey: ANALYTICS_KEY });
    },
  });
}

export function useAnalyticsDashboard(workspaceId: string | null, range: AnalyticsRange) {
  return useQuery({
    queryKey: [...ANALYTICS_KEY, workspaceId, range],
    enabled: Boolean(workspaceId),
    queryFn: async () => {
      const { data } = await apiClient.get<AnalyticsDashboardData>("/analytics/dashboard/", {
        params: {
          workspace: workspaceId,
          range,
        },
      });
      return data;
    },
  });
}

export function useRefreshAnalyticsDashboard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ workspaceId, range }: { workspaceId: string; range: AnalyticsRange }) => {
      const { data } = await apiClient.get<AnalyticsDashboardData>("/analytics/dashboard/", {
        params: {
          workspace: workspaceId,
          range,
          refresh: "true",
        },
      });
      return { workspaceId, range, data };
    },
    onSuccess: ({ workspaceId, range, data }) => {
      qc.setQueryData([...ANALYTICS_KEY, workspaceId, range], data);
    },
  });
}
