import { Activity, Bell, Pause, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  useDeleteMonitor,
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
  const runCheck = useRunMonitorCheck();

  const [createOpen, setCreateOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Monitor | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const activeWorkspaceIdRef = useRef(workspaceId);
  activeWorkspaceIdRef.current = workspaceId;

  useEffect(() => {
    setPanelError(null);
  }, [workspaceId]);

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

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 border-b border-slate-800 p-2.5">
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25"
        >
          <Plus className="h-3.5 w-3.5" />
          New Monitor
        </button>

        {unacknowledgedAlerts > 0 && (
          <div className="flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
            <Bell className="h-3.5 w-3.5 shrink-0" />
            <span>
              {unacknowledgedAlerts} unread alert{unacknowledgedAlerts === 1 ? "" : "s"}
            </span>
          </div>
        )}
      </div>

      {panelError && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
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
        ) : (
          monitors.map((mon) => {
            const active = mon.id === selectedMonitorId;
            return (
              <div
                key={mon.id}
                onClick={() => onSelectMonitor(mon.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter") onSelectMonitor(mon.id);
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
                    <span>{mon.interval_seconds}s</span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    disabled={checkingId === mon.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCheckNow(mon);
                    }}
                    title="Run check now"
                    className="rounded p-1 text-emerald-400 opacity-0 hover:bg-slate-700 group-hover:opacity-100 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${checkingId === mon.id ? "animate-spin" : ""}`}
                    />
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
                    className="rounded p-1 text-slate-400 opacity-0 hover:bg-slate-700 hover:text-slate-200 group-hover:opacity-100"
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
                    className="rounded p-1 text-slate-500 opacity-0 hover:bg-slate-700 hover:text-rose-400 group-hover:opacity-100"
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
