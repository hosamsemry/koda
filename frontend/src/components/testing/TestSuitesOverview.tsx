import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Copy,
  FlaskConical,
  Loader2,
  Play,
  Plus,
  Search,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";

import {
  useCreateTestSuite,
  useDuplicateTestSuite,
  useRunTestSuite,
  useTestSuites,
} from "../../hooks/useTesting";
import { extractApiError } from "../../lib/api";
import { describeCron } from "../../lib/cronDescribe";
import { formatDuration } from "../../lib/format";
import type { TestRunDetail, TestSuite } from "../../types/testing";
import { TextInputModal } from "../common/Dialogs";

interface TestSuitesOverviewProps {
  workspaceId: string;
  onSelectSuite: (suiteId: string) => void;
  onQuickRunComplete: (suiteId: string, run: TestRunDetail) => void;
  onBackToBuilder: () => void;
}

type OverviewFilter = "all" | "passing" | "failing" | "scheduled";

export function TestSuitesOverview({
  workspaceId,
  onSelectSuite,
  onQuickRunComplete,
  onBackToBuilder,
}: TestSuitesOverviewProps) {
  const { data: suites = [], isLoading } = useTestSuites(workspaceId);
  const createSuite = useCreateTestSuite();
  const duplicateSuite = useDuplicateTestSuite();
  const runSuite = useRunTestSuite();

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<OverviewFilter>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const summary = useMemo(() => {
    let passing = 0;
    let failing = 0;
    let scheduled = 0;
    for (const s of suites) {
      if (s.schedule_enabled) scheduled += 1;
      if (s.latest_run?.status === "passed") passing += 1;
      else if (s.latest_run?.status === "failed" || s.latest_run?.status === "error") failing += 1;
    }
    return { total: suites.length, passing, failing, scheduled };
  }, [suites]);

  const runnableSuites = useMemo(
    () => suites.filter((s) => s.steps.some((st) => st.enabled)),
    [suites]
  );

  const filteredSuites = useMemo(() => {
    const q = search.trim().toLowerCase();
    return suites.filter((s) => {
      if (q && !s.name.toLowerCase().includes(q) && !s.description.toLowerCase().includes(q)) {
        return false;
      }
      if (filter === "passing") return s.latest_run?.status === "passed";
      if (filter === "failing") {
        return s.latest_run?.status === "failed" || s.latest_run?.status === "error";
      }
      if (filter === "scheduled") return s.schedule_enabled;
      return true;
    });
  }, [suites, search, filter]);

  async function handleRunOne(suite: TestSuite) {
    if (runningId !== null || batchProgress !== null) return;
    setRunningId(suite.id);
    setError(null);
    try {
      const result = await runSuite.mutateAsync({ suiteId: suite.id });
      onQuickRunComplete(suite.id, result);
    } catch (err) {
      setError(extractApiError(err));
    } finally {
      setRunningId(null);
    }
  }

  async function handleRunAll() {
    if (runnableSuites.length === 0 || batchProgress !== null || runningId !== null) return;
    setError(null);
    setBatchProgress({ done: 0, total: runnableSuites.length });
    const failures: string[] = [];
    try {
      for (let i = 0; i < runnableSuites.length; i += 1) {
        const s = runnableSuites[i];
        setRunningId(s.id);
        try {
          await runSuite.mutateAsync({ suiteId: s.id });
        } catch (err) {
          failures.push(`${s.name}: ${extractApiError(err)}`);
        }
        setBatchProgress({ done: i + 1, total: runnableSuites.length });
      }
      if (failures.length > 0) {
        setError(failures.join(" · "));
      }
    } finally {
      setRunningId(null);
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
          <FlaskConical className="h-4 w-4 text-emerald-400" />
          <h1 className="text-sm font-semibold text-slate-100">Test Suites Overview</h1>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRunAll}
            disabled={runnableSuites.length === 0 || batchProgress !== null || runningId !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            {batchProgress ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                Running {batchProgress.done}/{batchProgress.total}...
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 text-emerald-400" />
                Run All ({runnableSuites.length})
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
          >
            <Plus className="h-3.5 w-3.5" />
            New Suite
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
        {/* KPI Strip */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="text-[11px] text-slate-400">Total Suites</div>
            <div className="mt-1 font-mono text-2xl font-bold text-slate-100">{summary.total}</div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {runnableSuites.length} ready to execute
            </div>
          </div>

          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-4">
            <div className="flex items-center gap-1.5 text-[11px] text-emerald-300/80">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Passing
            </div>
            <div className="mt-1 font-mono text-2xl font-bold text-emerald-300">
              {summary.passing}
            </div>
            <div className="mt-0.5 text-[11px] text-emerald-300/70">Latest run passed</div>
          </div>

          <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-4">
            <div className="flex items-center gap-1.5 text-[11px] text-rose-300/80">
              <XCircle className="h-3.5 w-3.5" />
              Failing
            </div>
            <div className="mt-1 font-mono text-2xl font-bold text-rose-300">{summary.failing}</div>
            <div className="mt-0.5 text-[11px] text-rose-300/70">Latest run failed or errored</div>
          </div>

          <div className="rounded-xl border border-sky-500/20 bg-sky-500/10 p-4">
            <div className="flex items-center gap-1.5 text-[11px] text-sky-300/80">
              <Clock className="h-3.5 w-3.5" />
              Scheduled
            </div>
            <div className="mt-1 font-mono text-2xl font-bold text-sky-300">
              {summary.scheduled}
            </div>
            <div className="mt-0.5 text-[11px] text-sky-300/70">Active UTC cron jobs</div>
          </div>
        </div>

        {/* Search & Filter Toolbar */}
        {suites.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-56 flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search suites by name or description..."
                className="w-full rounded-lg border border-slate-800 bg-slate-900 py-1.5 pr-3 pl-8 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs">
              {(["all", "passing", "failing", "scheduled"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilter(tab)}
                  className={`rounded-md px-2.5 py-1 capitalize ${
                    filter === tab
                      ? "bg-slate-800 font-medium text-emerald-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Suites Grid */}
        {isLoading ? (
          <div className="py-12 text-center text-xs text-slate-500">Loading test suites...</div>
        ) : suites.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-800 p-10 text-center">
            <FlaskConical className="h-7 w-7 text-slate-600" />
            <div>
              <p className="text-sm font-medium text-slate-200">No Test Suites Yet</p>
              <p className="mt-1 max-w-md text-xs text-slate-500">
                Chain saved requests sequentially, pass extracted variables between steps, assert
                responses, and run them on demand or on a UTC cron schedule.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
            >
              <Plus className="h-3.5 w-3.5" />
              Create Your First Suite
            </button>
          </div>
        ) : filteredSuites.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
            No test suites match your current search/filter.
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {filteredSuites.map((suite) => {
              const enabledCount = suite.steps.filter((s) => s.enabled).length;
              const latest = suite.latest_run;
              const isRunningThis = runningId === suite.id;
              const cronInfo =
                suite.schedule_enabled && suite.cron_expression
                  ? describeCron(suite.cron_expression)
                  : null;
              const statusStyle =
                latest?.status === "passed"
                  ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                  : latest?.status === "failed" || latest?.status === "error"
                    ? "border-rose-500/30 bg-rose-500/15 text-rose-300"
                    : "border-slate-700 bg-slate-800 text-slate-400";

              return (
                <div
                  key={suite.id}
                  onClick={() => onSelectSuite(suite.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectSuite(suite.id);
                    }
                  }}
                  className="flex cursor-pointer flex-col justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4 transition-colors hover:border-slate-700 hover:bg-slate-900"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate text-sm font-semibold text-slate-100">
                          {suite.name}
                        </h3>
                        {suite.description && (
                          <p className="mt-0.5 line-clamp-2 text-xs text-slate-400">
                            {suite.description}
                          </p>
                        )}
                      </div>
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${statusStyle}`}
                      >
                        {latest ? latest.status : "never run"}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-400">
                      <span>
                        {enabledCount}/{suite.steps.length} steps
                      </span>
                      {latest && (
                        <>
                          <span className="text-slate-600">·</span>
                          <span>
                            {latest.passed_steps}/{latest.total_steps} passed
                          </span>
                          <span className="text-slate-600">·</span>
                          <span>{formatDuration(latest.total_duration_ms)}</span>
                        </>
                      )}
                    </div>

                    {cronInfo && (
                      <div className="mt-2 inline-flex items-center gap-1 rounded bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-300">
                        <Clock className="h-3 w-3" />
                        <span>{cronInfo.summary}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between border-t border-slate-800/80 pt-2.5 text-[11px]">
                    <span className="font-mono text-[10px] text-slate-500">
                      {latest
                        ? new Date(latest.started_at || latest.created_at).toLocaleString()
                        : "Not yet executed"}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={duplicateSuite.isPending}
                        onClick={(e) => {
                          e.stopPropagation();
                          duplicateSuite.mutate(suite.id, {
                            onSuccess: (cloned) => onSelectSuite(cloned.id),
                            onError: (err) => setError(extractApiError(err)),
                          });
                        }}
                        title="Duplicate suite"
                        aria-label={`Duplicate ${suite.name}`}
                        className="rounded border border-slate-800 bg-slate-950 p-1 text-slate-400 hover:text-sky-300"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={
                          enabledCount === 0 || runningId !== null || batchProgress !== null
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleRunOne(suite);
                        }}
                        className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25 disabled:opacity-40"
                      >
                        {isRunningThis ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Play className="h-3 w-3" />
                        )}
                        Run
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <TextInputModal
        open={createOpen}
        title="New Test Suite"
        label="Suite Name"
        placeholder="e.g. Auth & Orders Regression"
        confirmLabel="Create Suite"
        onClose={() => setCreateOpen(false)}
        onSubmit={async (name) => {
          const created = await createSuite.mutateAsync({ workspace: workspaceId, name });
          onSelectSuite(created.id);
        }}
      />
    </div>
  );
}
