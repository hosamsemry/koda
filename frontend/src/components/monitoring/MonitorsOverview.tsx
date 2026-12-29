import {
  Activity,
  ArrowLeft,
  Bell,
  Check,
  CheckCheck,
  Copy,
  Loader2,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
} from "lucide-react";
import { useMemo, useState } from "react";

import {
  useAcknowledgeAlert,
  useAcknowledgeAllAlerts,
  useDuplicateMonitor,
  useMonitorAlerts,
  useMonitors,
  useRunMonitorCheck,
  useUpdateMonitor,
} from "../../hooks/useMonitoring";
import { extractApiError } from "../../lib/api";
import { methodTextClass } from "../../lib/format";
import type { Environment } from "../../types/collections";
import type { Monitor, MonitorStatus } from "../../types/monitoring";
import { CreateMonitorModal } from "./CreateMonitorModal";
import { HeartbeatBar } from "./HeartbeatBar";

interface MonitorsOverviewProps {
  workspaceId: string;
  environments: Environment[];
  onSelectMonitor: (monitorId: string) => void;
  onBackToBuilder: () => void;
}

type StatusFilter = "all" | "up" | "degraded" | "down" | "paused";
type LiveRefreshOption = 10_000 | 30_000 | false;

function statusPillClass(status: MonitorStatus): string {
  switch (status) {
    case "up":
      return "border-emerald-500/30 bg-emerald-500/15 text-emerald-300";
    case "degraded":
      return "border-amber-500/30 bg-amber-500/15 text-amber-300";
    case "down":
      return "border-rose-500/30 bg-rose-500/15 text-rose-300";
    default:
      return "border-slate-700 bg-slate-800 text-slate-300";
  }
}

function formatInterval(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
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

export function MonitorsOverview({
  workspaceId,
  environments,
  onSelectMonitor,
  onBackToBuilder,
}: MonitorsOverviewProps) {
  const [liveRefreshMs, setLiveRefreshMs] = useState<LiveRefreshOption>(30_000);
  const { data: monitors = [], isLoading } = useMonitors(workspaceId, {
    refetchInterval: liveRefreshMs,
  });
  const { data: alerts = [] } = useMonitorAlerts({
    workspaceId,
    refetchInterval: liveRefreshMs,
  });
  const runCheck = useRunMonitorCheck();
  const updateMonitor = useUpdateMonitor();
  const duplicateMonitor = useDuplicateMonitor();
  const ackAlert = useAcknowledgeAlert();
  const ackAll = useAcknowledgeAllAlerts();

  const [createOpen, setCreateOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [alertsUnreadOnly, setAlertsUnreadOnly] = useState(true);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fleetStats = useMemo(() => {
    let up = 0;
    let degraded = 0;
    let down = 0;
    let paused = 0;
    const uptimes: number[] = [];
    for (const m of monitors) {
      if (!m.is_active) paused += 1;
      if (m.current_status === "up") up += 1;
      else if (m.current_status === "degraded") degraded += 1;
      else if (m.current_status === "down") down += 1;
      if (m.stats.uptime_24h_pct !== null) uptimes.push(m.stats.uptime_24h_pct);
    }
    const avgUptime =
      uptimes.length > 0
        ? Math.round((uptimes.reduce((acc, v) => acc + v, 0) / uptimes.length) * 100) / 100
        : null;
    return { total: monitors.length, up, degraded, down, paused, avgUptime };
  }, [monitors]);

  const activeMonitors = useMemo(() => monitors.filter((m) => m.is_active), [monitors]);
  const unreadAlerts = useMemo(() => alerts.filter((a) => !a.is_acknowledged), [alerts]);
  const visibleAlerts = alertsUnreadOnly ? unreadAlerts : alerts;

  const filteredMonitors = useMemo(() => {
    const q = search.trim().toLowerCase();
    return monitors.filter((m) => {
      if (
        q &&
        !m.name.toLowerCase().includes(q) &&
        !m.request_url.toLowerCase().includes(q) &&
        !m.request_name.toLowerCase().includes(q)
      ) {
        return false;
      }
      if (statusFilter === "up") return m.is_active && m.current_status === "up";
      if (statusFilter === "degraded") return m.current_status === "degraded";
      if (statusFilter === "down") return m.current_status === "down";
      if (statusFilter === "paused") return !m.is_active;
      return true;
    });
  }, [monitors, search, statusFilter]);

  async function handleCheckOne(mon: Monitor) {
    if (checkingId !== null || batchProgress !== null) return;
    setCheckingId(mon.id);
    setError(null);
    try {
      await runCheck.mutateAsync(mon.id);
    } catch (err) {
      setError(extractApiError(err));
    } finally {
      setCheckingId(null);
    }
  }

  async function handleCheckAllActive() {
    if (activeMonitors.length === 0 || checkingId !== null || batchProgress !== null) return;
    setError(null);
    setBatchProgress({ done: 0, total: activeMonitors.length });
    const failures: string[] = [];
    try {
      for (let i = 0; i < activeMonitors.length; i += 1) {
        const m = activeMonitors[i];
        setCheckingId(m.id);
        try {
          await runCheck.mutateAsync(m.id);
        } catch (err) {
          failures.push(`${m.name}: ${extractApiError(err)}`);
        }
        setBatchProgress({ done: i + 1, total: activeMonitors.length });
      }
      if (failures.length > 0) setError(failures.join(" · "));
    } finally {
      setCheckingId(null);
      setBatchProgress(null);
    }
  }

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
          <h1 className="text-sm font-semibold text-slate-100">Monitors Status Dashboard</h1>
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
            onClick={handleCheckAllActive}
            disabled={activeMonitors.length === 0 || batchProgress !== null || checkingId !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            {batchProgress ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                Checking {batchProgress.done}/{batchProgress.total}...
              </>
            ) : (
              <>
                <RefreshCw className="h-3.5 w-3.5 text-emerald-400" />
                Check All ({activeMonitors.length})
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
          >
            <Plus className="h-3.5 w-3.5" />
            New Monitor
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
        {/* Fleet KPI Strip */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-4">
            <div className="text-[11px] text-emerald-300/80">Operational</div>
            <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">{fleetStats.up}</div>
            <div className="mt-0.5 text-[11px] text-emerald-300/70">
              of {fleetStats.total} monitors
            </div>
          </div>

          <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 p-4">
            <div className="text-[11px] text-amber-300/80">Degraded</div>
            <div className="mt-1 font-mono text-2xl font-bold text-amber-300">
              {fleetStats.degraded}
            </div>
            <div className="mt-0.5 text-[11px] text-amber-300/70">High latency / partial</div>
          </div>

          <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-4">
            <div className="text-[11px] text-rose-300/80">Down</div>
            <div className="mt-1 font-mono text-2xl font-bold text-rose-300">{fleetStats.down}</div>
            <div className="mt-0.5 text-[11px] text-rose-300/70">
              {fleetStats.paused} paused
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="text-[11px] text-slate-400">Avg Uptime (24h)</div>
            <div className="mt-1 font-mono text-2xl font-bold text-sky-300">
              {fleetStats.avgUptime !== null ? `${fleetStats.avgUptime}%` : "—"}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">Across checked monitors</div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Bell className="h-3.5 w-3.5 text-amber-400" />
              Unread Alerts
            </div>
            <div className="mt-1 font-mono text-2xl font-bold text-slate-100">
              {unreadAlerts.length}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {alerts.length} total recorded
            </div>
          </div>
        </div>

        {/* Global Workspace Alert Inbox */}
        {alerts.length > 0 && (
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Bell className="h-3.5 w-3.5 text-amber-400" />
                Workspace Alert Inbox ({visibleAlerts.length})
              </div>
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-0.5 rounded-md border border-slate-800 bg-slate-950 p-0.5 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setAlertsUnreadOnly(true)}
                    className={`rounded px-2 py-0.5 ${
                      alertsUnreadOnly ? "bg-slate-800 text-rose-300" : "text-slate-400"
                    }`}
                  >
                    Unread ({unreadAlerts.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAlertsUnreadOnly(false)}
                    className={`rounded px-2 py-0.5 ${
                      !alertsUnreadOnly ? "bg-slate-800 text-slate-100" : "text-slate-400"
                    }`}
                  >
                    All ({alerts.length})
                  </button>
                </div>
                {unreadAlerts.length > 0 && (
                  <button
                    type="button"
                    disabled={ackAll.isPending}
                    onClick={() =>
                      ackAll.mutate(
                        { workspaceId },
                        { onError: (err) => setError(extractApiError(err)) }
                      )
                    }
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-amber-300 hover:bg-slate-800 disabled:opacity-50"
                  >
                    <CheckCheck className="h-3.5 w-3.5" />
                    Acknowledge All
                  </button>
                )}
              </div>
            </div>

            {visibleAlerts.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-500">
                All workspace alerts have been acknowledged.
              </p>
            ) : (
              <div className="max-h-56 space-y-2 overflow-y-auto">
                {visibleAlerts.slice(0, 20).map((a) => {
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
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                          <button
                            type="button"
                            onClick={() => onSelectMonitor(a.monitor)}
                            className="font-sans text-xs font-semibold text-slate-100 underline decoration-slate-600 underline-offset-2 hover:text-emerald-300"
                          >
                            {a.monitor_name}
                          </button>
                          <span className="font-bold uppercase text-slate-300">
                            {a.alert_type.replace("_", " ")}
                          </span>
                          <span className="text-slate-500">·</span>
                          <span className="text-slate-400">
                            {new Date(a.triggered_at).toLocaleString()}
                          </span>
                          {isIncident && a.resolved_at && (
                            <span className="text-emerald-300">
                              · lasted {formatIncidentDuration(a.triggered_at, a.resolved_at)}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-slate-200">{a.message}</p>
                      </div>
                      {!a.is_acknowledged && (
                        <button
                          type="button"
                          onClick={() =>
                            ackAlert.mutate(a.id, {
                              onError: (err) => setError(extractApiError(err)),
                            })
                          }
                          title="Acknowledge alert"
                          aria-label={`Acknowledge alert for ${a.monitor_name}`}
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
        )}

        {/* Search & Status Filter */}
        {monitors.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-56 flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search monitors by name or URL..."
                className="w-full rounded-lg border border-slate-800 bg-slate-900 py-1.5 pr-3 pl-8 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs">
              {(["all", "up", "degraded", "down", "paused"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-md px-2.5 py-1 capitalize ${
                    statusFilter === st
                      ? "bg-slate-800 font-medium text-emerald-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Monitors Fleet Grid */}
        {isLoading ? (
          <div className="py-12 text-center text-xs text-slate-500">Loading monitors...</div>
        ) : monitors.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-800 p-10 text-center">
            <Activity className="h-7 w-7 text-slate-600" />
            <div>
              <p className="text-sm font-medium text-slate-200">No Monitors Configured</p>
              <p className="mt-1 max-w-md text-xs text-slate-500">
                Schedule automated health checks on your saved requests to track uptime, latency
                SLAs, assertion failures, and recovery alerts.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
            >
              <Plus className="h-3.5 w-3.5" />
              Create Your First Monitor
            </button>
          </div>
        ) : filteredMonitors.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
            No monitors match the current search/filter.
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {filteredMonitors.map((mon) => {
              const heartbeatItems = (mon.recent_checks ?? []).map((rc) => ({
                timestamp: rc.checked_at,
                status_code: rc.status_code,
                response_time_ms: rc.response_time_ms,
                is_up: rc.is_up,
                is_degraded: rc.is_degraded,
                error_message: rc.error_message,
              }));
              const isCheckingThis = checkingId === mon.id;
              return (
                <div
                  key={mon.id}
                  onClick={() => onSelectMonitor(mon.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectMonitor(mon.id);
                    }
                  }}
                  className="flex cursor-pointer flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4 transition-colors hover:border-slate-700 hover:bg-slate-900"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="truncate text-sm font-semibold text-slate-100">{mon.name}</h3>
                        {!mon.is_active && (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                            Paused
                          </span>
                        )}
                        {mon.stats.unacknowledged_alerts > 0 && (
                          <span className="rounded-full bg-rose-500/20 px-1.5 py-0.2 font-mono text-[10px] font-bold text-rose-300 ring-1 ring-rose-500/40">
                            {mon.stats.unacknowledged_alerts} alert
                            {mon.stats.unacknowledged_alerts === 1 ? "" : "s"}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 font-mono text-[11px] text-slate-400">
                        <span className={`font-bold ${methodTextClass(mon.request_method)}`}>
                          {mon.request_method}
                        </span>
                        <span className="truncate">{mon.request_url || mon.request_name}</span>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${statusPillClass(
                        mon.current_status
                      )}`}
                    >
                      {mon.current_status}
                    </span>
                  </div>

                  {/* 30-Tick Heartbeat Uptime Bar */}
                  <HeartbeatBar items={heartbeatItems} slots={30} heightClass="h-5" />

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5 text-[11px]">
                    <div className="flex items-center gap-2.5 font-mono text-slate-400">
                      <span className="font-semibold text-emerald-300">
                        {mon.stats.uptime_24h_pct !== null ? `${mon.stats.uptime_24h_pct}%` : "—"}
                      </span>
                      <span>
                        {mon.stats.avg_response_time_24h_ms !== null
                          ? `${mon.stats.avg_response_time_24h_ms} ms avg`
                          : "no checks"}
                      </span>
                      <span className="text-slate-500">every {formatInterval(mon.interval_seconds)}</span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={duplicateMonitor.isPending}
                        onClick={(e) => {
                          e.stopPropagation();
                          setError(null);
                          duplicateMonitor.mutate(mon.id, {
                            onSuccess: (cloned) => onSelectMonitor(cloned.id),
                            onError: (err) => setError(extractApiError(err)),
                          });
                        }}
                        title="Duplicate monitor"
                        aria-label={`Duplicate ${mon.name}`}
                        className="rounded border border-slate-800 bg-slate-950 p-1 text-slate-400 hover:text-slate-200 disabled:opacity-40"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateMonitor.mutate(
                            { id: mon.id, payload: { is_active: !mon.is_active } },
                            { onError: (err) => setError(extractApiError(err)) }
                          );
                        }}
                        title={mon.is_active ? "Pause monitor" : "Resume monitor"}
                        aria-label={mon.is_active ? `Pause ${mon.name}` : `Resume ${mon.name}`}
                        className="rounded border border-slate-800 bg-slate-950 p-1 text-slate-400 hover:text-slate-200"
                      >
                        {mon.is_active ? (
                          <Pause className="h-3 w-3" />
                        ) : (
                          <Play className="h-3 w-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={checkingId !== null || batchProgress !== null}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCheckOne(mon);
                        }}
                        className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25 disabled:opacity-40"
                      >
                        <RefreshCw className={`h-3 w-3 ${isCheckingThis ? "animate-spin" : ""}`} />
                        Check
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <CreateMonitorModal
        open={createOpen}
        workspaceId={workspaceId}
        environments={environments}
        onClose={() => setCreateOpen(false)}
        onCreated={(mon) => onSelectMonitor(mon.id)}
      />
    </div>
  );
}
