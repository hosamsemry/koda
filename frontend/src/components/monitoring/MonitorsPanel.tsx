import {
  Activity,
  Bell,
  CheckCheck,
  Copy,
  LayoutGrid,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  useAcknowledgeAllAlerts,
  useDeleteMonitor,
  useDuplicateMonitor,
  useMonitors,
  useRunMonitorCheck,
  useUpdateMonitor,
} from "../../hooks/useMonitoring";
import { extractApiError } from "../../lib/api";
import type { Environment } from "../../types/collections";
import type { Monitor, MonitorStatus } from "../../types/monitoring";
import { ConfirmModal } from "../common/Dialogs";
import { CreateMonitorModal } from "./CreateMonitorModal";

interface MonitorsPanelProps {
  workspaceId: string | null;
  environments: Environment[];
  selectedMonitorId: string | null;
  unacknowledgedAlerts: number;
  onSelectMonitor: (id: string | null) => void;
}

type MonitorFilter = "all" | "up" | "issues" | "paused";

function statusDot(status: MonitorStatus): string {
  switch (status) {
    case "up":
      return "bg-emerald-400";
    case "degraded":
      return "bg-amber-400";
    case "down":
      return "bg-rose-400";
    default:
      return "bg-slate-500";
  }
}

function formatInterval(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

export function MonitorsPanel({
  workspaceId,
  environments,
  selectedMonitorId,
  unacknowledgedAlerts,
  onSelectMonitor,
}: MonitorsPanelProps) {
  const { data: monitors = [], isLoading } = useMonitors(workspaceId);
  const updateMonitor = useUpdateMonitor();
  const deleteMonitor = useDeleteMonitor();
  const duplicateMonitor = useDuplicateMonitor();
  const runCheck = useRunMonitorCheck();
  const ackAll = useAcknowledgeAllAlerts();

  const [createOpen, setCreateOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Monitor | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<MonitorFilter>("all");
  const activeWorkspaceIdRef = useRef(workspaceId);
  activeWorkspaceIdRef.current = workspaceId;

  useEffect(() => {
    setPanelError(null);
    setSearch("");
    setFilter("all");
  }, [workspaceId]);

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
      if (filter === "up") return m.is_active && m.current_status === "up";
      if (filter === "issues") {
        return m.current_status === "down" || m.current_status === "degraded";
      }
      if (filter === "paused") return !m.is_active;
      return true;
    });
  }, [monitors, search, filter]);

  async function handleCheckNow(mon: Monitor) {
    if (checkingId !== null) return;
    const originatingWorkspaceId = workspaceId;
    setCheckingId(mon.id);
    setPanelError(null);
    try {
      await runCheck.mutateAsync(mon.id);
      if (activeWorkspaceIdRef.current === originatingWorkspaceId) {
        onSelectMonitor(mon.id);
      }
    } catch (err) {
      if (activeWorkspaceIdRef.current === originatingWorkspaceId) {
        setPanelError(extractApiError(err));
      }
    } finally {
      setCheckingId(null);
    }
  }

  function handleJumpToAlertingMonitor() {
    const alerting =
      monitors.find((m) => m.stats.unacknowledged_alerts > 0) ??
      monitors.find((m) => m.current_status === "down" || m.current_status === "degraded") ??
      monitors[0];
    if (alerting) {
      onSelectMonitor(alerting.id);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 border-b border-slate-800 p-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25"
          >
            <Plus className="h-3.5 w-3.5" />
            New Monitor
          </button>
          <button
            type="button"
            onClick={() => onSelectMonitor(null)}
            title="Monitors Status Overview"
            aria-label="Monitors Status Overview"
            className={`rounded-lg border px-2 py-1.5 text-xs transition-colors ${
              selectedMonitorId === null
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
          </button>
        </div>

        {unacknowledgedAlerts > 0 && (
          <div className="flex items-center justify-between gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
            <button
              type="button"
              onClick={handleJumpToAlertingMonitor}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-rose-200"
              title="Jump to alerting monitor"
            >
              <Bell className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {unacknowledgedAlerts} unread alert{unacknowledgedAlerts === 1 ? "" : "s"}
              </span>
            </button>
            {workspaceId && (
              <button
                type="button"
                disabled={ackAll.isPending}
                onClick={() => {
                  setPanelError(null);
                  ackAll.mutate(
                    { workspaceId },
                    { onError: (err) => setPanelError(extractApiError(err)) }
                  );
                }}
                title="Acknowledge all workspace alerts"
                className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <CheckCheck className="h-3 w-3" />
                Ack all
              </button>
            )}
          </div>
        )}

        {monitors.length > 0 && (
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter monitors..."
                aria-label="Filter monitors"
                className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1 pr-2.5 pl-8 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 text-[10px]">
              {(["all", "up", "issues", "paused"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilter(tab)}
                  className={`flex-1 rounded px-1.5 py-0.5 capitalize transition-colors ${
                    filter === tab
                      ? "bg-slate-800 font-medium text-emerald-300"
                      : "text-slate-500 hover:text-slate-300"
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {panelError && (
        <div
          role="alert"
          className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300"
        >
          {panelError}
        </div>
      )}

      <div className="flex-1 divide-y divide-slate-800/60 overflow-y-auto">
        {isLoading ? (
          <div className="p-4 text-center text-xs text-slate-500">Loading monitors...</div>
        ) : monitors.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 p-6 text-center">
            <Activity className="h-5 w-5 text-slate-600" />
            <p className="text-xs text-slate-500">No monitors configured.</p>
            <p className="text-[11px] text-slate-600">
              Schedule health checks for saved endpoints and track uptime & latency.
            </p>
          </div>
        ) : filteredMonitors.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No monitors match the current filter.
          </div>
        ) : (
          filteredMonitors.map((mon) => {
            const active = mon.id === selectedMonitorId;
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
                className={`group flex cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-xs transition-colors ${
                  active
                    ? "bg-emerald-500/15 text-emerald-100"
                    : "text-slate-300 hover:bg-slate-800/50"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${statusDot(mon.current_status)}`}
                    />
                    <span className="truncate font-medium">{mon.name}</span>
                    {!mon.is_active && (
                      <span className="rounded bg-slate-800 px-1 py-0.2 text-[9px] text-slate-500">
                        paused
                      </span>
                    )}
                    {mon.stats.unacknowledged_alerts > 0 && (
                      <span
                        title={`${mon.stats.unacknowledged_alerts} unread alert(s)`}
                        className="rounded-full bg-rose-500/20 px-1.5 py-0.2 font-mono text-[9px] font-bold text-rose-300 ring-1 ring-rose-500/40"
                      >
                        {mon.stats.unacknowledged_alerts}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-2 pl-4 font-mono text-[10px] text-slate-500">
                    <span>
                      {mon.stats.uptime_24h_pct !== null
                        ? `${mon.stats.uptime_24h_pct}% up`
                        : "no checks"}
                    </span>
                    {mon.last_response_time_ms !== null && (
                      <span>{mon.last_response_time_ms}ms</span>
                    )}
                    <span>{formatInterval(mon.interval_seconds)}</span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    disabled={checkingId !== null}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCheckNow(mon);
                    }}
                    title="Run check now"
                    aria-label={`Check ${mon.name} now`}
                    className={`rounded p-1 text-emerald-400 transition-opacity hover:bg-slate-700 disabled:opacity-50 ${
                      checkingId === mon.id
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
                    }`}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${checkingId === mon.id ? "animate-spin" : ""}`}
                    />
                  </button>
                  <button
                    type="button"
                    disabled={duplicateMonitor.isPending}
                    onClick={(e) => {
                      e.stopPropagation();
                      setPanelError(null);
                      duplicateMonitor.mutate(mon.id, {
                        onSuccess: (cloned) => onSelectMonitor(cloned.id),
                        onError: (err) => setPanelError(extractApiError(err)),
                      });
                    }}
                    title="Duplicate monitor"
                    aria-label={`Duplicate ${mon.name}`}
                    className="rounded p-1 text-slate-400 opacity-0 transition-opacity hover:bg-slate-700 hover:text-slate-100 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 disabled:opacity-40"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPanelError(null);
                      updateMonitor.mutate(
                        {
                          id: mon.id,
                          payload: { is_active: !mon.is_active },
                        },
                        {
                          onError: (err) => setPanelError(extractApiError(err)),
                        }
                      );
                    }}
                    title={mon.is_active ? "Pause monitor" : "Resume monitor"}
                    aria-label={mon.is_active ? `Pause ${mon.name}` : `Resume ${mon.name}`}
                    className="rounded p-1 text-slate-400 opacity-0 transition-opacity hover:bg-slate-700 hover:text-slate-200 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
                  >
                    {mon.is_active ? (
                      <Pause className="h-3.5 w-3.5" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDelete(mon);
                    }}
                    title="Delete monitor"
                    aria-label={`Delete ${mon.name}`}
                    className="rounded p-1 text-slate-500 opacity-0 transition-opacity hover:bg-slate-700 hover:text-rose-400 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <CreateMonitorModal
        open={createOpen}
        workspaceId={workspaceId}
        environments={environments}
        onClose={() => setCreateOpen(false)}
        onCreated={(mon) => onSelectMonitor(mon.id)}
      />

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title="Delete Monitor"
        message={`Delete monitor "${confirmDelete?.name ?? ""}" and all its historical check data?`}
        onClose={() => setConfirmDelete(null)}
        onConfirm={async () => {
          if (!confirmDelete) return;
          await deleteMonitor.mutateAsync(confirmDelete.id);
          if (selectedMonitorId === confirmDelete.id) onSelectMonitor(null);
        }}
      />
    </div>
  );
}
