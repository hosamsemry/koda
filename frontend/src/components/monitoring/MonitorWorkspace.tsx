import {
  Activity,
  ArrowLeft,
  Bell,
  Check,
  CheckCheck,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Save,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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

import {
  useAcknowledgeAlert,
  useAcknowledgeAllAlerts,
  useMonitorAlerts,
  useMonitorChecks,
  useRunMonitorCheck,
  useUpdateMonitor,
} from "../../hooks/useMonitoring";
import { extractApiError } from "../../lib/api";
import { formatDuration, methodTextClass, statusBadgeClass } from "../../lib/format";
import type { Environment } from "../../types/collections";
import type { Monitor } from "../../types/monitoring";

interface MonitorWorkspaceProps {
  workspaceId: string;
  monitor: Monitor;
  environments: Environment[];
  onBackToBuilder: () => void;
}

const INTERVAL_OPTIONS = [
  { value: 30, label: "30s" },
  { value: 60, label: "1m" },
  { value: 300, label: "5m" },
  { value: 900, label: "15m" },
  { value: 1800, label: "30m" },
  { value: 3600, label: "1h" },
];

export function MonitorWorkspace({
  workspaceId,
  monitor,
  environments,
  onBackToBuilder,
}: MonitorWorkspaceProps) {
  const [hours, setHours] = useState(24);
  const { data: checks = [] } = useMonitorChecks(monitor.id, hours);
  const { data: alerts = [] } = useMonitorAlerts({
    workspaceId,
    monitorId: monitor.id,
  });

  const updateMonitor = useUpdateMonitor();
  const runCheck = useRunMonitorCheck();
  const ackAlert = useAcknowledgeAlert();
  const ackAll = useAcknowledgeAllAlerts();

  const [name, setName] = useState(monitor.name);
  const [environmentId, setEnvironmentId] = useState(monitor.environment ?? "");
  const [intervalSeconds, setIntervalSeconds] = useState(monitor.interval_seconds);
  const [failureThreshold, setFailureThreshold] = useState(monitor.failure_threshold);
  const [latencyThreshold, setLatencyThreshold] = useState(
    monitor.latency_threshold_ms ? String(monitor.latency_threshold_ms) : ""
  );
  const [isActive, setIsActive] = useState(monitor.is_active);
  const [error, setError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Sync only when switching to a different monitor ID
  useEffect(() => {
    setName(monitor.name);
    setEnvironmentId(monitor.environment ?? "");
    setIntervalSeconds(monitor.interval_seconds);
    setFailureThreshold(monitor.failure_threshold);
    setLatencyThreshold(monitor.latency_threshold_ms ? String(monitor.latency_threshold_ms) : "");
    setIsActive(monitor.is_active);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monitor.id]);

  // Keep pause/resume toggle in sync if toggled from sidebar
  useEffect(() => {
    setIsActive(monitor.is_active);
  }, [monitor.is_active]);

  const chartData = useMemo(() => {
    return [...checks]
      .reverse()
      .map((c) => {
        const dt = new Date(c.checked_at);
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
          ms: c.response_time_ms,
          status: c.status_code ?? 0,
          isUp: c.is_up,
        };
      });
  }, [checks, hours]);

  async function handleSave() {
    setError(null);
    const cleanName = name.trim() || monitor.name;
    const safeThreshold = Math.min(20, Math.max(1, Number.isFinite(failureThreshold) ? Math.round(failureThreshold) : 1));
    setName(cleanName);
    setFailureThreshold(safeThreshold);
    try {
      await updateMonitor.mutateAsync({
        id: monitor.id,
        payload: {
          name: cleanName,
          environment: environmentId || null,
          interval_seconds: intervalSeconds,
          failure_threshold: safeThreshold,
          latency_threshold_ms: latencyThreshold ? Number(latencyThreshold) : null,
          is_active: isActive,
        },
      });
      setSavedToast(true);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setSavedToast(false);
        toastTimerRef.current = null;
      }, 1500);
    } catch (err) {
      setError(extractApiError(err));
    }
  }

  async function handleCheckNow() {
    setError(null);
    try {
      await runCheck.mutateAsync(monitor.id);
    } catch (err) {
      setError(extractApiError(err));
    }
  }

  const statusPill =
    monitor.current_status === "up"
      ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
      : monitor.current_status === "degraded"
        ? "border-amber-500/30 bg-amber-500/15 text-amber-300"
        : monitor.current_status === "down"
          ? "border-rose-500/30 bg-rose-500/15 text-rose-300"
          : "border-slate-700 bg-slate-800 text-slate-300";

  const unreadAlerts = alerts.filter((a) => !a.is_acknowledged).length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/60 px-5 py-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBackToBuilder}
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
            className="rounded border border-transparent bg-transparent px-1.5 py-0.5 text-sm font-semibold text-slate-100 hover:border-slate-700 focus:border-emerald-500 focus:bg-slate-950 focus:outline-none"
          />
          <span
            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${statusPill}`}
          >
            {monitor.current_status}
          </span>
        </div>

        <div className="flex items-center gap-2">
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
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Save className="h-3.5 w-3.5 text-emerald-400" />
            {savedToast ? "Saved" : "Save"}
          </button>
          <button
            type="button"
            onClick={handleCheckNow}
            disabled={runCheck.isPending}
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
        <div className="mx-5 mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        {/* Target & Config Strip */}
        <div className="grid gap-3 rounded-xl border border-slate-800 bg-slate-900/40 p-4 text-xs sm:grid-cols-2 lg:grid-cols-5">
          <div className="lg:col-span-2">
            <div className="text-[11px] text-slate-500">Monitored Endpoint</div>
            <div className="mt-1 flex items-center gap-1.5 font-mono text-xs text-slate-200">
              <span className={`font-bold ${methodTextClass(monitor.request_method)}`}>
                {monitor.request_method}
              </span>
              <span className="truncate">{monitor.request_url || monitor.request_name}</span>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Interval</label>
            <select
              value={intervalSeconds}
              onChange={(e) => setIntervalSeconds(Number(e.target.value))}
              className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
            >
              {INTERVAL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Fail Threshold / Latency (ms)</label>
            <div className="flex gap-1.5">
              <input
                type="number"
                min={1}
                max={20}
                value={failureThreshold}
                onChange={(e) => setFailureThreshold(Number(e.target.value))}
                className="w-16 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                title="Consecutive failures before DOWN alert"
              />
              <input
                type="number"
                min={50}
                max={120000}
                value={latencyThreshold}
                onChange={(e) => setLatencyThreshold(e.target.value)}
                placeholder="ms"
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                title="Optional latency alert threshold in ms"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Environment</label>
            <select
              value={environmentId}
              onChange={(e) => setEnvironmentId(e.target.value)}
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
        </div>

        {/* KPI Cards */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="text-[11px] text-slate-400">24h Uptime</div>
            <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">
              {monitor.stats.uptime_24h_pct !== null ? `${monitor.stats.uptime_24h_pct}%` : "—"}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {monitor.stats.checks_24h} checks in 24h
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="text-[11px] text-slate-400">Avg Latency (24h)</div>
            <div className="mt-1 font-mono text-2xl font-bold text-sky-300">
              {monitor.stats.avg_response_time_24h_ms !== null
                ? `${monitor.stats.avg_response_time_24h_ms} ms`
                : "—"}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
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
                ? new Date(monitor.last_checked_at).toLocaleTimeString()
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

        {/* Latency Chart */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-200">Response Time History (ms)</h3>
            <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950 p-0.5 text-[11px]">
              {[6, 24, 168].map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => setHours(h)}
                  className={`rounded px-2 py-0.5 ${
                    hours === h ? "bg-slate-800 text-emerald-300" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {h === 168 ? "7d" : `${h}h`}
                </button>
              ))}
            </div>
          </div>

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
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-slate-800)" />
                  <XAxis dataKey="time" stroke="var(--color-slate-500)" fontSize={11} />
                  <YAxis stroke="var(--color-slate-500)" fontSize={11} unit="ms" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "var(--color-slate-900)",
                      borderColor: "var(--color-slate-700)",
                      color: "var(--color-slate-100)",
                      borderRadius: "8px",
                      fontSize: "12px",
                    }}
                  />
                  {monitor.latency_threshold_ms && (
                    <ReferenceLine
                      y={monitor.latency_threshold_ms}
                      stroke="#f59e0b"
                      strokeDasharray="4 4"
                    />
                  )}
                  <Area
                    type="monotone"
                    dataKey="ms"
                    name="Latency (ms)"
                    stroke="#10b981"
                    fill="url(#monLatencyGrad)"
                    strokeWidth={2}
                    dot={chartData.length <= 2 ? { r: 3 } : false}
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
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Bell className="h-3.5 w-3.5 text-amber-400" />
                In-App Alerts ({alerts.length})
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

            {alerts.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">No alerts triggered.</p>
            ) : (
              <div className="max-h-72 space-y-2 overflow-y-auto">
                {alerts.map((a) => (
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
                    <div>
                      <div className="font-mono text-[10px] font-bold uppercase text-slate-300">
                        {a.alert_type.replace("_", " ")} ·{" "}
                        {new Date(a.triggered_at).toLocaleString()}
                      </div>
                      <p className="mt-0.5 text-slate-200">{a.message}</p>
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
                        className="shrink-0 rounded border border-slate-700 bg-slate-900 p-1 text-slate-300 hover:text-emerald-300"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Recent Checks */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <h3 className="mb-3 text-xs font-semibold text-slate-200">
              Recent Health Checks ({checks.length})
            </h3>
            {checks.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">No checks recorded yet.</p>
            ) : (
              <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-800">
                <table className="w-full text-left font-mono text-[11px]">
                  <thead className="border-b border-slate-800 bg-slate-950/80 text-slate-400">
                    <tr>
                      <th className="px-2.5 py-1.5">Time</th>
                      <th className="px-2.5 py-1.5">Status</th>
                      <th className="px-2.5 py-1.5">Latency</th>
                      <th className="px-2.5 py-1.5">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {checks.slice(0, 40).map((c) => (
                      <tr key={c.id} className="hover:bg-slate-800/30">
                        <td className="px-2.5 py-1.5 text-slate-400">
                          {new Date(c.checked_at).toLocaleTimeString()}
                        </td>
                        <td className="px-2.5 py-1.5">
                          <span
                            className={`rounded border px-1.5 py-0.2 ${statusBadgeClass(
                              c.status_code,
                              !c.is_up
                            )}`}
                          >
                            {c.status_code ?? "ERR"}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-slate-300">{c.response_time_ms} ms</td>
                        <td
                          className="max-w-44 truncate px-2.5 py-1.5 text-slate-400"
                          title={c.error_message || "Healthy"}
                        >
                          {c.is_up ? (c.is_degraded ? "Degraded" : "Healthy") : c.error_message || "Failed"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
