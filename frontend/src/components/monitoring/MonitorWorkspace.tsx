import {
  Activity,
  ArrowLeft,
  Bell,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Save,
  Send,
  Webhook,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { useCollectionsTree } from "../../hooks/useCollections";
import {
  downloadMonitorChecks,
  useAcknowledgeAlert,
  useAcknowledgeAllAlerts,
  useDuplicateMonitor,
  useMonitorAlerts,
  useMonitorChecks,
  useMonitorMetrics,
  useRunMonitorCheck,
  useTestMonitorWebhook,
  useUpdateMonitor,
} from "../../hooks/useMonitoring";
import { extractApiError } from "../../lib/api";
import { formatDuration, statusBadgeClass } from "../../lib/format";
import type { CollectionTreeNode, Environment, FolderTreeNode } from "../../types/collections";
import type {
  Monitor,
  MonitorCheckStatusFilter,
  WebhookTestResult,
} from "../../types/monitoring";
import { ConfirmModal } from "../common/Dialogs";
import { HeartbeatBar } from "./HeartbeatBar";

interface MonitorWorkspaceProps {
  workspaceId: string;
  monitor: Monitor;
  environments: Environment[];
  onBackToBuilder: () => void;
  onSelectMonitor?: (monitorId: string | null) => void;
  onOpenRequest?: (requestId: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

type LiveRefreshOption = 10_000 | 30_000 | false;

const INTERVAL_OPTIONS = [
  { value: 30, label: "30s" },
  { value: 60, label: "1m" },
  { value: 300, label: "5m" },
  { value: 900, label: "15m" },
  { value: 1800, label: "30m" },
  { value: 3600, label: "1h" },
  { value: 21600, label: "6h" },
  { value: 86400, label: "24h" },
];

const RANGE_OPTIONS = [
  { hours: 6, label: "6h" },
  { hours: 24, label: "24h" },
  { hours: 168, label: "7d" },
  { hours: 720, label: "30d" },
];

const CHECKS_PAGE_SIZE = 50;

interface ChartPoint {
  time: string;
  fullTime: string;
  ms: number;
  maxMs: number;
  status: number | null;
  isUp: boolean;
  isDegraded: boolean;
  sampleCount: number;
  failedCount: number;
  degradedCount: number;
  errorMessage: string;
}

function flattenMonitorRequests(collections: CollectionTreeNode[]) {
  const items: { id: string; label: string }[] = [];
  function walk(folder: FolderTreeNode, prefix: string) {
    const next = `${prefix} / ${folder.name}`;
    for (const r of folder.requests) {
      items.push({ id: r.id, label: `${next} / [${r.method}] ${r.name}` });
    }
    for (const sub of folder.subfolders) walk(sub, next);
  }
  for (const c of collections) {
    for (const r of c.requests) {
      items.push({ id: r.id, label: `${c.name} / [${r.method}] ${r.name}` });
    }
    for (const f of c.folders) walk(f, c.name);
  }
  return items;
}

function formatIncidentDuration(startIso: string, endIso: string): string {
  const diffMs = Math.max(0, new Date(endIso).getTime() - new Date(startIso).getTime());
  const totalSeconds = Math.round(diffMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.round(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

function formatCustomInterval(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

function LatencyTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: { payload?: ChartPoint }[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0]?.payload;
  if (!pt) return null;

  const stateLabel = !pt.isUp ? "Failed" : pt.isDegraded ? "Degraded" : "Healthy";
  const stateClass = !pt.isUp
    ? "text-rose-300"
    : pt.isDegraded
      ? "text-amber-300"
      : "text-emerald-300";

  return (
    <div className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 shadow-lg">
      <div className="font-mono text-[10px] text-slate-400">{pt.fullTime}</div>
      <div className="mt-1 flex items-center gap-2 font-mono">
        <span className={`font-semibold ${stateClass}`}>{stateLabel}</span>
        <span className="text-slate-400">HTTP {pt.status ?? "ERR"}</span>
        <span className="text-sky-300">{pt.ms} ms</span>
      </div>
      {pt.sampleCount > 1 && (
        <div className="mt-0.5 font-mono text-[10px] text-slate-400">
          {pt.sampleCount} checks · max {pt.maxMs} ms
          {pt.failedCount > 0 ? ` · ${pt.failedCount} failed` : ""}
          {pt.degradedCount > 0 ? ` · ${pt.degradedCount} degraded` : ""}
        </div>
      )}
      {pt.errorMessage && (
        <div className="mt-1 max-w-60 break-words text-[11px] text-rose-300">{pt.errorMessage}</div>
      )}
    </div>
  );
}

export function MonitorWorkspace({
  workspaceId,
  monitor,
  environments,
  onBackToBuilder,
  onSelectMonitor,
  onOpenRequest,
  onDirtyChange,
}: MonitorWorkspaceProps) {
  const [hours, setHours] = useState(24);
  const [liveRefreshMs, setLiveRefreshMs] = useState<LiveRefreshOption>(30_000);
  const [checkStatusFilter, setCheckStatusFilter] = useState<MonitorCheckStatusFilter>("all");
  const [checksPage, setChecksPage] = useState(0);
  const [alertsUnreadOnly, setAlertsUnreadOnly] = useState(false);
  const [expandedChecks, setExpandedChecks] = useState<Record<string, boolean>>({});
  const [exportingFormat, setExportingFormat] = useState<"csv" | "json" | null>(null);
  const [webhookTestResult, setWebhookTestResult] = useState<WebhookTestResult | null>(null);

  const { data: collections = [] } = useCollectionsTree(workspaceId);
  const { data: metrics } = useMonitorMetrics(monitor.id, hours, 120, {
    refetchInterval: liveRefreshMs,
  });
  const { data: checksResult } = useMonitorChecks(monitor.id, hours, {
    limit: CHECKS_PAGE_SIZE,
    offset: checksPage * CHECKS_PAGE_SIZE,
    status: checkStatusFilter,
    refetchInterval: liveRefreshMs,
  });
  const checks = checksResult?.items ?? [];
  const totalChecksInTable = checksResult?.total ?? checks.length;

  const { data: alerts = [] } = useMonitorAlerts({
    workspaceId,
    monitorId: monitor.id,
    refetchInterval: liveRefreshMs,
  });

  const updateMonitor = useUpdateMonitor();
  const duplicateMonitor = useDuplicateMonitor();
  const testWebhook = useTestMonitorWebhook();
  const runCheck = useRunMonitorCheck();
  const ackAlert = useAcknowledgeAlert();
  const ackAll = useAcknowledgeAllAlerts();

  const [name, setName] = useState(monitor.name);
  const [requestId, setRequestId] = useState(monitor.request);
  const [environmentId, setEnvironmentId] = useState(monitor.environment ?? "");
  const [intervalSeconds, setIntervalSeconds] = useState(monitor.interval_seconds);
  const [failureThresholdInput, setFailureThresholdInput] = useState(
    String(monitor.failure_threshold)
  );
  const [latencyThreshold, setLatencyThreshold] = useState(
    monitor.latency_threshold_ms ? String(monitor.latency_threshold_ms) : ""
  );
  const [webhookUrl, setWebhookUrl] = useState(monitor.webhook_url ?? "");
  const [isActive, setIsActive] = useState(monitor.is_active);
  const [error, setError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  const requestOptions = useMemo(() => flattenMonitorRequests(collections), [collections]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  // Sync only when switching to a different monitor ID
  useEffect(() => {
    setName(monitor.name);
    setRequestId(monitor.request);
    setEnvironmentId(monitor.environment ?? "");
    setIntervalSeconds(monitor.interval_seconds);
    setFailureThresholdInput(String(monitor.failure_threshold));
    setLatencyThreshold(monitor.latency_threshold_ms ? String(monitor.latency_threshold_ms) : "");
    setWebhookUrl(monitor.webhook_url ?? "");
    setIsActive(monitor.is_active);
    setChecksPage(0);
    setCheckStatusFilter("all");
    setExpandedChecks({});
    setWebhookTestResult(null);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monitor.id]);

  // Keep pause/resume toggle in sync if toggled from sidebar
  useEffect(() => {
    setIsActive(monitor.is_active);
  }, [monitor.is_active]);

  const intervalOptions = useMemo(() => {
    if (INTERVAL_OPTIONS.some((o) => o.value === intervalSeconds)) {
      return INTERVAL_OPTIONS;
    }
    return [
      ...INTERVAL_OPTIONS,
      { value: intervalSeconds, label: `${formatCustomInterval(intervalSeconds)} (custom)` },
    ].sort((a, b) => a.value - b.value);
  }, [intervalSeconds]);

  const isDirty = useMemo(() => {
    const savedLatency = monitor.latency_threshold_ms ? String(monitor.latency_threshold_ms) : "";
    return (
      name.trim() !== monitor.name.trim() ||
      requestId !== monitor.request ||
      environmentId !== (monitor.environment ?? "") ||
      intervalSeconds !== monitor.interval_seconds ||
      failureThresholdInput.trim() !== String(monitor.failure_threshold) ||
      latencyThreshold.trim() !== savedLatency ||
      webhookUrl.trim() !== (monitor.webhook_url ?? "").trim()
    );
  }, [
    name,
    requestId,
    environmentId,
    intervalSeconds,
    failureThresholdInput,
    latencyThreshold,
    webhookUrl,
    monitor,
  ]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const rangeLabel = RANGE_OPTIONS.find((r) => r.hours === hours)?.label ?? `${hours}h`;

  const chartData = useMemo<ChartPoint[]>(() => {
    const sourcePoints = metrics?.points ?? [];
    return sourcePoints.map((pt) => {
      const dt = new Date(pt.timestamp);
      const timeLabel =
        hours > 24
          ? dt.toLocaleDateString([], { month: "short", day: "numeric" }) +
            " " +
            dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : dt.toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            });
      return {
        time: timeLabel,
        fullTime: dt.toLocaleString(),
        ms: pt.response_time_ms,
        maxMs: pt.max_response_time_ms,
        status: pt.status_code,
        isUp: pt.is_up,
        isDegraded: pt.is_degraded,
        sampleCount: pt.sample_count,
        failedCount: pt.failed_count,
        degradedCount: pt.degraded_count,
        errorMessage: pt.error_message,
      };
    });
  }, [metrics, hours]);

  const heartbeatItems = useMemo(() => {
    return (metrics?.points ?? []).map((pt) => ({
      timestamp: pt.timestamp,
      status_code: pt.status_code,
      response_time_ms: pt.response_time_ms,
      is_up: pt.is_up,
      is_degraded: pt.is_degraded,
      error_message: pt.error_message,
      sample_count: pt.sample_count,
      failed_count: pt.failed_count,
    }));
  }, [metrics]);

  function validateAndBuildPayload() {
    const cleanName = name.trim() || monitor.name;
    const parsedFail = Number(failureThresholdInput);
    if (!Number.isInteger(parsedFail) || parsedFail < 1 || parsedFail > 20) {
      throw new Error("Failure threshold must be an integer between 1 and 20.");
    }
    let parsedLatency: number | null = null;
    if (latencyThreshold.trim() !== "") {
      const num = Number(latencyThreshold);
      if (!Number.isFinite(num) || num < 50 || num > 120000) {
        throw new Error("Latency threshold must be between 50 ms and 120,000 ms.");
      }
      parsedLatency = Math.round(num);
    }
    setName(cleanName);
    setFailureThresholdInput(String(parsedFail));
    setLatencyThreshold(parsedLatency !== null ? String(parsedLatency) : "");
    return {
      name: cleanName,
      request: requestId,
      environment: environmentId || null,
      interval_seconds: intervalSeconds,
      failure_threshold: parsedFail,
      latency_threshold_ms: parsedLatency,
      webhook_url: webhookUrl.trim(),
      is_active: isActive,
    };
  }

  async function persistMonitor(): Promise<boolean> {
    setError(null);
    let payload;
    try {
      payload = validateAndBuildPayload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid monitor settings.");
      return false;
    }
    try {
      await updateMonitor.mutateAsync({
        id: monitor.id,
        payload,
      });
      return true;
    } catch (err) {
      setError(extractApiError(err));
      return false;
    }
  }

  async function handleSave() {
    const ok = await persistMonitor();
    if (!ok) return;
    setSavedToast(true);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setSavedToast(false);
      toastTimerRef.current = null;
    }, 1500);
  }

  async function handleCheckNow() {
    setError(null);
    if (isDirty) {
      const saved = await persistMonitor();
      if (!saved) return;
    }
    try {
      await runCheck.mutateAsync(monitor.id);
    } catch (err) {
      setError(extractApiError(err));
    }
  }

  async function handleTestWebhook() {
    setError(null);
    setWebhookTestResult(null);
    if (isDirty) {
      const saved = await persistMonitor();
      if (!saved) return;
    }
    try {
      const res = await testWebhook.mutateAsync(monitor.id);
      setWebhookTestResult(res);
    } catch (err) {
      setError(extractApiError(err));
    }
  }

  async function handleDuplicate() {
    setError(null);
    try {
      const cloned = await duplicateMonitor.mutateAsync(monitor.id);
      onSelectMonitor?.(cloned.id);
    } catch (err) {
      setError(extractApiError(err));
    }
  }

  async function handleExportChecks(format: "csv" | "json") {
    if (exportingFormat) return;
    setError(null);
    setExportingFormat(format);
    try {
      await downloadMonitorChecks(monitor.id, monitor.name, hours, format);
    } catch (err) {
      setError(extractApiError(err));
    } finally {
      setExportingFormat(null);
    }
  }

  function handleBackClick() {
    if (isDirty) {
      setConfirmDiscardOpen(true);
    } else {
      onBackToBuilder();
    }
  }

  const statusPill =
    monitor.current_status === "up"
      ? "border-green-500/30 bg-green-500/15 text-green-300"
      : monitor.current_status === "degraded"
        ? "border-amber-500/30 bg-amber-500/15 text-amber-300"
        : monitor.current_status === "down"
          ? "border-rose-500/30 bg-rose-500/15 text-rose-300"
          : "border-slate-700 bg-slate-800 text-slate-300";

  const unreadAlerts = alerts.filter((a) => !a.is_acknowledged).length;
  const visibleAlerts = alertsUnreadOnly ? alerts.filter((a) => !a.is_acknowledged) : alerts;

  // Window-scoped stats with graceful fallback to monitor.stats before metrics load
  const displayUptimePct =
    metrics !== undefined
      ? metrics.stats.uptime_pct
      : hours === 24
        ? monitor.stats.uptime_24h_pct
        : null;
  const displayAvgLatency =
    metrics !== undefined
      ? metrics.stats.avg_response_time_ms
      : hours === 24
        ? monitor.stats.avg_response_time_24h_ms
        : null;
  const displayTotalChecks =
    metrics !== undefined
      ? metrics.stats.total_checks
      : hours === 24
        ? monitor.stats.checks_24h
        : 0;
  const displayP95Latency = metrics?.stats.p95_response_time_ms ?? null;
  const displayDownChecks = metrics?.stats.down_checks ?? 0;
  const displayDegradedChecks = metrics?.stats.degraded_checks ?? 0;

  const totalPages = Math.max(1, Math.ceil(totalChecksInTable / CHECKS_PAGE_SIZE));
  const pageStart = totalChecksInTable === 0 ? 0 : checksPage * CHECKS_PAGE_SIZE + 1;
  const pageEnd = Math.min(totalChecksInTable, checksPage * CHECKS_PAGE_SIZE + checks.length);

  const slaThreshold = monitor.latency_threshold_ms ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/60 px-5 py-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleBackClick}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Builder
          </button>
          <Activity className="h-4 w-4 text-emerald-400" />
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label="Monitor name"
            className="rounded border border-transparent bg-transparent px-1.5 py-0.5 text-sm font-semibold text-slate-100 hover:border-slate-700 focus:border-emerald-500 focus:bg-slate-950 focus:outline-none"
          />
          <span
            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${statusPill}`}
          >
            {monitor.current_status}
          </span>
          {isDirty && (
            <span className="rounded border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              Unsaved
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setLiveRefreshMs((prev) =>
                prev === 10_000 ? 30_000 : prev === 30_000 ? false : 10_000
              )
            }
            title="Cycle live auto-refresh cadence (10s / 30s / Off)"
            aria-label="Toggle live auto-refresh"
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              liveRefreshMs
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                : "border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            }`}
          >
            <Radio className={`h-3.5 w-3.5 ${liveRefreshMs ? "animate-pulse" : ""}`} />
            {liveRefreshMs === 10_000
              ? "Live 10s"
              : liveRefreshMs === 30_000
                ? "Live 30s"
                : "Live Off"}
          </button>
          <button
            type="button"
            onClick={handleDuplicate}
            disabled={duplicateMonitor.isPending}
            title="Duplicate this monitor"
            aria-label="Duplicate monitor"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <Copy className="h-3.5 w-3.5" />
            Duplicate
          </button>
          <button
            type="button"
            onClick={() => {
              const next = !isActive;
              setIsActive(next);
              setError(null);
              updateMonitor.mutate(
                { id: monitor.id, payload: { is_active: next } },
                {
                  onError: (err) => {
                    setIsActive(!next);
                    setError(extractApiError(err));
                  },
                }
              );
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
          >
            {isActive ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {isActive ? "Pause" : "Resume"}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={updateMonitor.isPending}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${
              isDirty
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                : "border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
            }`}
          >
            <Save className="h-3.5 w-3.5 text-emerald-400" />
            {savedToast ? "Saved" : "Save"}
          </button>
          <button
            type="button"
            onClick={handleCheckNow}
            disabled={runCheck.isPending || updateMonitor.isPending}
            title={isDirty ? "Save changes and run check now" : "Run health check now"}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            {runCheck.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Check Now
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mx-5 mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
        >
          {error}
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        {/* Target & Config Strip */}
        <div className="grid gap-3 rounded-xl border border-slate-800 bg-slate-900/40 p-4 text-xs sm:grid-cols-2 lg:grid-cols-5">
          <div className="lg:col-span-2">
            <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-slate-500">
              <span>Monitored Endpoint</span>
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                  (monitor.assertion_count ?? 0) > 0
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-slate-800 text-slate-400"
                }`}
              >
                {(monitor.assertion_count ?? 0) > 0
                  ? `${monitor.assertion_count} assertion${monitor.assertion_count === 1 ? "" : "s"}`
                  : "HTTP 2xx–3xx default"}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {requestOptions.length > 0 ? (
                <select
                  value={requestId}
                  onChange={(e) => setRequestId(e.target.value)}
                  aria-label="Monitored target request"
                  className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                >
                  {!requestOptions.some((o) => o.id === requestId) && (
                    <option value={requestId}>
                      [{monitor.request_method}] {monitor.request_name}
                    </option>
                  )}
                  {requestOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="min-w-0 flex-1 truncate font-mono text-xs text-slate-200">
                  [{monitor.request_method}] {monitor.request_url || monitor.request_name}
                </div>
              )}
              {onOpenRequest && (
                <button
                  type="button"
                  onClick={() => onOpenRequest(requestId)}
                  title="Open request in Builder"
                  aria-label="Open monitored request in Builder"
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-800 bg-slate-950 px-2 py-1 font-sans text-[11px] text-slate-400 hover:border-emerald-500/40 hover:text-emerald-300"
                >
                  <ExternalLink className="h-3 w-3" />
                  Edit
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Interval</label>
            <select
              value={intervalSeconds}
              onChange={(e) => setIntervalSeconds(Number(e.target.value))}
              aria-label="Check interval"
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
            >
              {intervalOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">
              Fail Threshold / Latency (ms)
            </label>
            <div className="flex gap-1.5">
              <input
                type="number"
                min={1}
                max={20}
                value={failureThresholdInput}
                onChange={(e) => setFailureThresholdInput(e.target.value)}
                aria-label="Failure threshold"
                className="w-16 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                title="Consecutive failures before DOWN alert (1–20)"
              />
              <input
                type="number"
                min={50}
                max={120000}
                value={latencyThreshold}
                onChange={(e) => setLatencyThreshold(e.target.value)}
                placeholder="ms"
                aria-label="Latency threshold (ms)"
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                title="Optional latency alert threshold in ms (50–120000)"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Environment</label>
            <select
              value={environmentId}
              onChange={(e) => setEnvironmentId(e.target.value)}
              aria-label="Monitor environment"
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
            >
              <option value="">None</option>
              {environments.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </div>

          {/* Alert Webhook Configuration */}
          <div className="border-t border-slate-800/80 pt-3 sm:col-span-2 lg:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
                <Webhook className="h-3.5 w-3.5 text-emerald-400" />
                Alert Webhook URL
                <span className="font-normal text-slate-500">
                  (receives JSON POST on down, high latency, and recovery)
                </span>
              </label>
              {webhookTestResult && (
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                    webhookTestResult.delivered
                      ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                      : "border-rose-500/30 bg-rose-500/15 text-rose-300"
                  }`}
                >
                  {webhookTestResult.delivered
                    ? `Delivered · HTTP ${webhookTestResult.status_code} (${webhookTestResult.response_time_ms} ms)`
                    : `Failed${webhookTestResult.status_code ? ` · HTTP ${webhookTestResult.status_code}` : ""}${webhookTestResult.error_message ? `: ${webhookTestResult.error_message}` : ""}`}
                </span>
              )}
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => {
                  setWebhookUrl(e.target.value);
                  setWebhookTestResult(null);
                }}
                aria-label="Alert webhook URL"
                placeholder="https://hooks.slack.com/services/... or custom webhook endpoint"
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder-slate-600 focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleTestWebhook}
                disabled={
                  !webhookUrl.trim() || testWebhook.isPending || updateMonitor.isPending
                }
                className="inline-flex shrink-0 items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40"
              >
                {testWebhook.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Test Webhook
              </button>
            </div>
          </div>
        </div>

        {/* KPI Cards (Synced to Selected Time Window) */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="text-[11px] text-slate-400">{rangeLabel} Uptime</div>
            <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">
              {displayUptimePct !== null ? `${displayUptimePct}%` : "—"}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {displayTotalChecks} check{displayTotalChecks === 1 ? "" : "s"} in {rangeLabel}
              {displayDownChecks > 0 || displayDegradedChecks > 0
                ? ` · ${displayDownChecks} down · ${displayDegradedChecks} degraded`
                : ""}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="text-[11px] text-slate-400">Avg Latency ({rangeLabel})</div>
            <div className="mt-1 font-mono text-2xl font-bold text-sky-300">
              {displayAvgLatency !== null ? `${displayAvgLatency} ms` : "—"}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {displayP95Latency !== null ? `P95: ${displayP95Latency} ms · ` : ""}
              Last:{" "}
              {monitor.last_response_time_ms !== null
                ? formatDuration(monitor.last_response_time_ms)
                : "—"}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="text-[11px] text-slate-400">Last HTTP Status</div>
            <div className="mt-1 font-mono text-2xl font-bold text-slate-100">
              {monitor.last_status_code ?? "—"}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {monitor.last_checked_at
                ? new Date(monitor.last_checked_at).toLocaleString()
                : "Never checked"}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="text-[11px] text-slate-400">Consecutive Failures</div>
            <div className="mt-1 font-mono text-2xl font-bold text-amber-300">
              {monitor.consecutive_failures} / {monitor.failure_threshold}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {unreadAlerts} unread alert{unreadAlerts === 1 ? "" : "s"}
            </div>
          </div>
        </div>

        {/* Heartbeat Strip + Latency Chart */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <h3 className="text-xs font-semibold text-slate-200">
                Uptime Heartbeat &amp; Response Time ({rangeLabel})
              </h3>
              <div className="flex items-center gap-2 text-[10px] text-slate-500">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-green-400" />
                  Up
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-amber-400" />
                  Degraded
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-rose-400" />
                  Down
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.hours}
                  type="button"
                  onClick={() => {
                    setHours(opt.hours);
                    setChecksPage(0);
                  }}
                  className={`rounded px-2 py-0.5 ${
                    hours === opt.hours
                      ? "bg-slate-800 text-emerald-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {heartbeatItems.length > 0 && (
            <div className="mb-4">
              <HeartbeatBar
                items={heartbeatItems}
                slots={Math.min(60, Math.max(20, heartbeatItems.length))}
                heightClass="h-6"
                showHoverReadout
              />
            </div>
          )}

          {chartData.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              Click &ldquo;Check Now&rdquo; to record health checks and chart response times.
            </div>
          ) : (
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <defs>
                    <linearGradient id="monLatencyGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--color-emerald-500)" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="var(--color-emerald-500)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-slate-800)" />
                  <XAxis dataKey="time" stroke="var(--color-slate-500)" fontSize={11} />
                  <YAxis
                    stroke="var(--color-slate-500)"
                    fontSize={11}
                    unit="ms"
                    domain={[
                      0,
                      (dataMax: number) =>
                        slaThreshold ? Math.max(dataMax, Math.ceil(slaThreshold * 1.1)) : "auto",
                    ]}
                  />
                  <Tooltip content={<LatencyTooltip />} />
                  {slaThreshold && (
                    <ReferenceLine
                      y={slaThreshold}
                      stroke="#f59e0b"
                      strokeDasharray="4 4"
                      label={{
                        value: `SLA ${slaThreshold}ms`,
                        position: "insideTopRight",
                        fill: "#f59e0b",
                        fontSize: 10,
                      }}
                    />
                  )}
                  <Area
                    type="monotone"
                    dataKey="ms"
                    name="Latency (ms)"
                    stroke="var(--color-emerald-500)"
                    fill="url(#monLatencyGrad)"
                    strokeWidth={2}
                    dot={(dotProps) => {
                      const { cx, cy, payload, index } = dotProps as {
                        cx?: number;
                        cy?: number;
                        payload?: ChartPoint;
                        index?: number;
                      };
                      if (cx === undefined || cy === undefined || !payload) {
                        return <g key={`empty-${index ?? 0}`} />;
                      }
                      if (!payload.isUp) {
                        return (
                          <circle
                            key={`down-${index ?? 0}`}
                            cx={cx}
                            cy={cy}
                            r={4}
                            fill="#fb7185"
                            stroke="var(--color-slate-950)"
                            strokeWidth={1.5}
                          />
                        );
                      }
                      if (payload.isDegraded) {
                        return (
                          <circle
                            key={`deg-${index ?? 0}`}
                            cx={cx}
                            cy={cy}
                            r={3.5}
                            fill="#f59e0b"
                            stroke="var(--color-slate-950)"
                            strokeWidth={1.5}
                          />
                        );
                      }
                      if (chartData.length <= 2) {
                        return (
                          <circle
                            key={`up-${index ?? 0}`}
                            cx={cx}
                            cy={cy}
                            r={3}
                            fill="#4ade80"
                          />
                        );
                      }
                      return <g key={`none-${index ?? 0}`} />;
                    }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Alerts & Checks Grid */}
        <div className="grid gap-5 lg:grid-cols-2">
          {/* In-App Alerts */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Bell className="h-3.5 w-3.5 text-amber-400" />
                In-App Alerts ({visibleAlerts.length})
              </div>
              <div className="flex items-center gap-1.5">
                <div className="flex items-center gap-0.5 rounded-md border border-slate-800 bg-slate-950 p-0.5 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setAlertsUnreadOnly(false)}
                    className={`rounded px-1.5 py-0.5 ${
                      !alertsUnreadOnly ? "bg-slate-800 text-slate-100" : "text-slate-400"
                    }`}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => setAlertsUnreadOnly(true)}
                    className={`rounded px-1.5 py-0.5 ${
                      alertsUnreadOnly ? "bg-slate-800 text-rose-300" : "text-slate-400"
                    }`}
                  >
                    Unread ({unreadAlerts})
                  </button>
                </div>
                {unreadAlerts > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      ackAll.mutate(
                        { workspaceId, monitorId: monitor.id },
                        { onError: (err) => setError(extractApiError(err)) }
                      )
                    }
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-amber-300 hover:bg-slate-800"
                  >
                    <CheckCheck className="h-3.5 w-3.5" />
                    Acknowledge All
                  </button>
                )}
              </div>
            </div>

            {visibleAlerts.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {alertsUnreadOnly ? "No unread alerts." : "No alerts triggered."}
              </p>
            ) : (
              <div className="max-h-72 space-y-2 overflow-y-auto">
                {visibleAlerts.map((a) => {
                  const isIncident = a.alert_type !== "recovered";
                  return (
                    <div
                      key={a.id}
                      className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                        a.alert_type === "down"
                          ? "border-rose-500/30 bg-rose-500/10"
                          : a.alert_type === "high_latency"
                            ? "border-amber-500/30 bg-amber-500/10"
                            : "border-emerald-500/30 bg-emerald-500/10"
                      } ${a.is_acknowledged ? "opacity-60" : ""}`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] font-bold uppercase text-slate-300">
                          <span>{a.alert_type.replace("_", " ")}</span>
                          <span>·</span>
                          <span className="font-normal text-slate-400">
                            {new Date(a.triggered_at).toLocaleString()}
                          </span>
                          {isIncident && !a.resolved_at && (
                            <span className="rounded bg-rose-500/20 px-1 py-0.2 text-[9px] text-rose-300">
                              Active
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-slate-200">{a.message}</p>
                        {isIncident && a.resolved_at && (
                          <div className="mt-1 font-mono text-[10px] text-emerald-300/90">
                            Resolved {new Date(a.resolved_at).toLocaleString()} · lasted{" "}
                            {formatIncidentDuration(a.triggered_at, a.resolved_at)}
                          </div>
                        )}
                      </div>
                      {!a.is_acknowledged && (
                        <button
                          type="button"
                          onClick={() => {
                            setError(null);
                            ackAlert.mutate(a.id, {
                              onError: (err) => setError(extractApiError(err)),
                            });
                          }}
                          title="Acknowledge alert"
                          aria-label="Acknowledge alert"
                          className="shrink-0 rounded border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:text-emerald-300"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Recent Checks */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-200">
                Health Checks ({totalChecksInTable})
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="flex items-center gap-0.5 rounded-md border border-slate-800 bg-slate-950 p-0.5 text-[10px]">
                  {(["all", "failed", "degraded"] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => {
                        setCheckStatusFilter(st);
                        setChecksPage(0);
                      }}
                      className={`rounded px-1.5 py-0.5 capitalize ${
                        checkStatusFilter === st
                          ? "bg-slate-800 text-emerald-300"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => void handleExportChecks("csv")}
                  disabled={exportingFormat !== null}
                  title={`Export ${rangeLabel} checks as CSV`}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950 px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40"
                >
                  <Download className="h-3 w-3" />
                  {exportingFormat === "csv" ? "..." : "CSV"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportChecks("json")}
                  disabled={exportingFormat !== null}
                  title={`Export ${rangeLabel} checks as JSON`}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950 px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40"
                >
                  <Download className="h-3 w-3" />
                  {exportingFormat === "json" ? "..." : "JSON"}
                </button>
              </div>
            </div>

            {checks.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                {checkStatusFilter === "all"
                  ? "No checks recorded in this time window."
                  : `No ${checkStatusFilter} checks in this time window.`}
              </p>
            ) : (
              <>
                <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-800">
                  <table className="w-full text-left font-mono text-[11px]">
                    <thead className="border-b border-slate-800 bg-slate-950/80 text-slate-400">
                      <tr>
                        <th className="w-6 px-1.5 py-1.5" />
                        <th className="px-2 py-1.5">Time</th>
                        <th className="px-2 py-1.5">Status</th>
                        <th className="px-2 py-1.5">Latency</th>
                        <th className="px-2 py-1.5">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {checks.map((c) => {
                        const dt = new Date(c.checked_at);
                        const timeText =
                          hours > 24
                            ? `${dt.toLocaleDateString([], { month: "short", day: "numeric" })} ${dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                            : dt.toLocaleTimeString();
                        const hasDetails =
                          (c.assertion_results && c.assertion_results.length > 0) ||
                          Boolean(c.error_message);
                        const isExpanded = Boolean(expandedChecks[c.id]);

                        return (
                          <Fragment key={c.id}>
                            <tr
                              onClick={() =>
                                hasDetails &&
                                setExpandedChecks((prev) => ({ ...prev, [c.id]: !prev[c.id] }))
                              }
                              className={`hover:bg-slate-800/30 ${hasDetails ? "cursor-pointer" : ""}`}
                            >
                              <td className="px-1.5 py-1.5 text-slate-500">
                                {hasDetails &&
                                  (isExpanded ? (
                                    <ChevronDown className="h-3 w-3" />
                                  ) : (
                                    <ChevronRight className="h-3 w-3" />
                                  ))}
                              </td>
                              <td className="px-2 py-1.5 whitespace-nowrap text-slate-400">
                                {timeText}
                              </td>
                              <td className="px-2 py-1.5">
                                <span
                                  className={`rounded border px-1.5 py-0.2 ${statusBadgeClass(
                                    c.status_code,
                                    !c.is_up
                                  )}`}
                                >
                                  {c.status_code ?? "ERR"}
                                </span>
                              </td>
                              <td className="px-2 py-1.5 text-slate-300">
                                {c.response_time_ms} ms
                              </td>
                              <td
                                className="max-w-44 truncate px-2 py-1.5 text-slate-400"
                                title={c.error_message || (c.is_degraded ? "Degraded" : "Healthy")}
                              >
                                {c.is_up
                                  ? c.is_degraded
                                    ? "Degraded"
                                    : "Healthy"
                                  : c.error_message || "Failed"}
                              </td>
                            </tr>
                            {isExpanded && hasDetails && (
                              <tr className="bg-slate-950/80">
                                <td colSpan={5} className="space-y-1.5 px-3 py-2 text-[11px]">
                                  {c.error_message && (
                                    <div className="font-sans text-rose-300">{c.error_message}</div>
                                  )}
                                  {c.assertion_results && c.assertion_results.length > 0 && (
                                    <div className="space-y-1 border-t border-slate-800/80 pt-1.5">
                                      {c.assertion_results.map((ar, idx) => (
                                        <div key={idx} className="space-y-0.5">
                                          <div className="flex items-start justify-between gap-2">
                                            <span
                                              className={
                                                ar.passed ? "text-green-300" : "text-rose-300"
                                              }
                                            >
                                              {ar.passed ? "✓" : "✗"} {ar.target}
                                              {ar.property ? `(${ar.property})` : ""} {ar.operator}{" "}
                                              {ar.expected}
                                            </span>
                                            <span className="shrink-0 text-slate-500">
                                              actual: {ar.actual}
                                            </span>
                                          </div>
                                          {!ar.passed && ar.message && (
                                            <div className="pl-3 font-sans text-rose-300/90">
                                              {ar.message}
                                            </div>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {totalChecksInTable > CHECKS_PAGE_SIZE && (
                  <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400">
                    <span className="font-mono">
                      Showing {pageStart}–{pageEnd} of {totalChecksInTable}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={checksPage === 0}
                        onClick={() => setChecksPage((p) => Math.max(0, p - 1))}
                        aria-label="Previous checks page"
                        className="rounded border border-slate-800 bg-slate-900 p-1 hover:bg-slate-800 disabled:opacity-40"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <span className="px-1 font-mono text-[10px]">
                        {checksPage + 1}/{totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={checksPage + 1 >= totalPages}
                        onClick={() => setChecksPage((p) => Math.min(totalPages - 1, p + 1))}
                        aria-label="Next checks page"
                        className="rounded border border-slate-800 bg-slate-900 p-1 hover:bg-slate-800 disabled:opacity-40"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <ConfirmModal
        open={confirmDiscardOpen}
        title="Unsaved Changes"
        message="You have unsaved edits to this monitor. Discard them and return to the Builder?"
        confirmLabel="Discard Changes"
        onClose={() => setConfirmDiscardOpen(false)}
        onConfirm={async () => {
          onDirtyChange?.(false);
          onBackToBuilder();
        }}
      />
    </div>
  );
}
