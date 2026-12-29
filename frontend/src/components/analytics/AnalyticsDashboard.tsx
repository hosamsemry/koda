import {
  Activity,
  BarChart3,
  CheckCircle2,
  Clock,
  FlaskConical,
  RefreshCw,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { useAnalyticsDashboard, useRefreshAnalyticsDashboard } from "../../hooks/useMonitoring";
import { extractApiError } from "../../lib/api";
import { formatDuration, methodTextClass, statusBadgeClass } from "../../lib/format";
import type { AnalyticsRange } from "../../types/monitoring";

interface AnalyticsDashboardProps {
  workspaceId: string | null;
}

const RANGES: { id: AnalyticsRange; label: string }[] = [
  { id: "24h", label: "24 Hours" },
  { id: "7d", label: "7 Days" },
  { id: "30d", label: "30 Days" },
  { id: "all", label: "All Time" },
];

const METHOD_COLORS: Record<string, string> = {
  GET: "#4ade80",
  POST: "#fbbf24",
  PUT: "#38bdf8",
  PATCH: "#a78bfa",
  DELETE: "#fb7185",
  HEAD: "#2dd4bf",
  OPTIONS: "#94a3b8",
};

export function AnalyticsDashboard({ workspaceId }: AnalyticsDashboardProps) {
  const [range, setRange] = useState<AnalyticsRange>("7d");
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const { data, isLoading, isError, isFetching } = useAnalyticsDashboard(workspaceId, range);
  const refreshMutation = useRefreshAnalyticsDashboard();

  useEffect(() => {
    setRefreshError(null);
  }, [workspaceId, range]);

  const series = useMemo(() => {
    return (data?.time_series ?? []).map((pt) => ({
      ...pt,
      label:
        range === "24h"
          ? new Date(pt.bucket).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : new Date(pt.bucket).toLocaleDateString([], { month: "short", day: "numeric" }),
    }));
  }, [data, range]);

  if (isError) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-950 p-6">
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
          Failed to load workspace analytics. Ensure the Koda API is reachable.
        </div>
      </div>
    );
  }

  if (isLoading || !data) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-950 text-xs text-slate-400">
        Loading workspace analytics...
      </div>
    );
  }

  const { requests_summary: reqs, testing_summary: tests, monitoring_summary: mons } = data;

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/60 px-5 py-3">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-emerald-400" />
          <h1 className="text-sm font-semibold text-slate-100">Workspace Analytics</h1>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs">
            {RANGES.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setRange(r.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                  range === r.id
                    ? "bg-slate-800 text-emerald-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              if (!workspaceId) return;
              setRefreshError(null);
              refreshMutation.mutate(
                { workspaceId, range },
                {
                  onError: (err) => setRefreshError(extractApiError(err)),
                }
              );
            }}
            disabled={isFetching || refreshMutation.isPending || !workspaceId}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${
                isFetching || refreshMutation.isPending ? "animate-spin" : ""
              }`}
            />
            Refresh
          </button>
        </div>
      </div>

      {refreshError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-5 py-2 text-xs text-rose-200"
        >
          <span>Failed to refresh analytics: {refreshError}</span>
          <button
            type="button"
            onClick={() => setRefreshError(null)}
            aria-label="Dismiss refresh error"
            className="rounded p-0.5 text-rose-300 hover:bg-rose-500/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        {/* Top KPI Cards */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Zap className="h-3.5 w-3.5 text-amber-400" />
              Total Requests
            </div>
            <div className="mt-1.5 font-mono text-2xl font-bold text-slate-100">{reqs.total}</div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {reqs.success_count} ok · {reqs.failure_count} failed
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              Success Rate
            </div>
            <div className="mt-1.5 font-mono text-2xl font-bold text-emerald-300">
              {reqs.success_rate_pct}%
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">2xx / 3xx responses</div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Clock className="h-3.5 w-3.5 text-sky-400" />
              Avg Latency
            </div>
            <div className="mt-1.5 font-mono text-2xl font-bold text-sky-300">
              {reqs.avg_response_time_ms} ms
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Max: {formatDuration(reqs.max_response_time_ms)}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <FlaskConical className="h-3.5 w-3.5 text-violet-400" />
              Test Pass Rate
            </div>
            <div className="mt-1.5 font-mono text-2xl font-bold text-violet-300">
              {tests.total_runs > 0 ? `${tests.pass_rate_pct}%` : "—"}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {tests.passed_runs}/{tests.total_runs} runs ({tests.total_suites} suites)
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Activity className="h-3.5 w-3.5 text-emerald-400" />
              Monitor Uptime (24h)
            </div>
            <div className="mt-1.5 font-mono text-2xl font-bold text-emerald-300">
              {mons.avg_uptime_24h_pct !== null ? `${mons.avg_uptime_24h_pct}%` : "—"}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {mons.up_count} up · {mons.down_count} down · {mons.unacknowledged_alerts} alerts
            </div>
          </div>
        </div>

        {/* Charts Row */}
        <div className="grid gap-5 lg:grid-cols-3">
          {/* Request Volume Over Time */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 lg:col-span-2">
            <h3 className="mb-3 text-xs font-semibold text-slate-200">
              Request Volume (Success vs Failed)
            </h3>
            {series.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                No requests executed in this time window.
              </div>
            ) : (
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={series}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-slate-800)" />
                    <XAxis dataKey="label" stroke="var(--color-slate-500)" fontSize={11} />
                    <YAxis stroke="var(--color-slate-500)" fontSize={11} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "var(--color-slate-900)",
                        borderColor: "var(--color-slate-700)",
                        color: "var(--color-slate-100)",
                        borderRadius: "8px",
                        fontSize: "12px",
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="success"
                      stackId="1"
                      name="Success"
                      stroke="#4ade80"
                      fill="#4ade80"
                      fillOpacity={0.25}
                      dot={series.length <= 2 ? { r: 3 } : false}
                    />
                    <Area
                      type="monotone"
                      dataKey="failed"
                      stackId="1"
                      name="Failed"
                      stroke="#fb7185"
                      fill="#fb7185"
                      fillOpacity={0.35}
                      dot={series.length <= 2 ? { r: 3 } : false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Requests by HTTP Method */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <h3 className="mb-3 text-xs font-semibold text-slate-200">Requests by HTTP Method</h3>
            {data.by_method.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">No data yet.</div>
            ) : (
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.by_method}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-slate-800)" />
                    <XAxis dataKey="method" stroke="var(--color-slate-500)" fontSize={11} />
                    <YAxis stroke="var(--color-slate-500)" fontSize={11} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "var(--color-slate-900)",
                        borderColor: "var(--color-slate-700)",
                        color: "var(--color-slate-100)",
                        borderRadius: "8px",
                        fontSize: "12px",
                      }}
                    />
                    <Bar dataKey="count" name="Requests" radius={[4, 4, 0, 0]}>
                      {data.by_method.map((entry) => (
                        <Cell
                          key={entry.method}
                          fill={METHOD_COLORS[entry.method] || "var(--color-emerald-500)"}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </div>

        {/* Latency Trend Chart */}
        {series.length > 0 && (
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <h3 className="mb-3 text-xs font-semibold text-slate-200">
              Average Response Time Trend (ms)
            </h3>
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={series}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-slate-800)" />
                  <XAxis dataKey="label" stroke="var(--color-slate-500)" fontSize={11} />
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
                  <Line
                    type="monotone"
                    dataKey="avg_ms"
                    name="Avg Latency (ms)"
                    stroke="var(--color-emerald-500)"
                    strokeWidth={2}
                    dot={{ r: 3 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* Bottom Tables: Slowest Endpoints + Recent Activity */}
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <h3 className="mb-3 text-xs font-semibold text-slate-200">Slowest Endpoints</h3>
            {data.slowest_endpoints.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">No endpoint timings yet.</p>
            ) : (
              <div className="overflow-hidden rounded-lg border border-slate-800">
                <table className="w-full text-left font-mono text-[11px]">
                  <thead className="border-b border-slate-800 bg-slate-950/80 text-slate-400">
                    <tr>
                      <th className="px-2.5 py-1.5">Endpoint</th>
                      <th className="px-2.5 py-1.5 text-right">Hits</th>
                      <th className="px-2.5 py-1.5 text-right">Avg</th>
                      <th className="px-2.5 py-1.5 text-right">Max</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {data.slowest_endpoints.map((ep, idx) => (
                      <tr key={idx} className="hover:bg-slate-800/30">
                        <td className="max-w-64 truncate px-2.5 py-1.5" title={ep.url}>
                          <span className={`mr-1.5 font-bold ${methodTextClass(ep.method)}`}>
                            {ep.method}
                          </span>
                          <span className="text-slate-300">
                            {ep.url.replace(/^https?:\/\//i, "")}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-slate-400">{ep.count}</td>
                        <td className="px-2.5 py-1.5 text-right text-amber-300">{ep.avg_ms} ms</td>
                        <td className="px-2.5 py-1.5 text-right text-slate-400">{ep.max_ms} ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <h3 className="mb-3 text-xs font-semibold text-slate-200">Recent Activity</h3>
            {data.recent_activity.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">No recent requests.</p>
            ) : (
              <div className="divide-y divide-slate-800/60 rounded-lg border border-slate-800">
                {data.recent_activity.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 font-mono text-[11px]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className={`font-bold ${methodTextClass(item.method)}`}>
                        {item.method}
                      </span>
                      <span className="truncate text-slate-300" title={item.url}>
                        {item.url.replace(/^https?:\/\//i, "")}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span
                        className={`rounded border px-1.5 py-0.2 ${statusBadgeClass(
                          item.status_code,
                          item.is_error
                        )}`}
                      >
                        {item.status_code ?? "ERR"}
                      </span>
                      <span className="text-slate-500">{item.response_time_ms}ms</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
