import {
  Clock,
  Copy,
  FlaskConical,
  LayoutGrid,
  Loader2,
  Play,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  useCreateTestSuite,
  useDeleteTestSuite,
  useDuplicateTestSuite,
  useRunTestSuite,
  useTestSuites,
} from "../../hooks/useTesting";
import { extractApiError } from "../../lib/api";
import type { TestRunDetail, TestSuite } from "../../types/testing";
import { ConfirmModal, TextInputModal } from "../common/Dialogs";

interface TestSuitesPanelProps {
  workspaceId: string | null;
  selectedSuiteId: string | null;
  onSelectSuite: (id: string | null) => void;
  onQuickRunComplete: (suiteId: string, run: TestRunDetail) => void;
}

type SuiteFilter = "all" | "passing" | "failing" | "scheduled";

function statusDotClass(status?: string): string {
  if (status === "passed") return "bg-emerald-400";
  if (status === "failed" || status === "error") return "bg-rose-400";
  if (status === "running") return "bg-amber-400 animate-pulse";
  if (status === "skipped") return "bg-slate-400";
  return "bg-slate-600";
}

export function TestSuitesPanel({
  workspaceId,
  selectedSuiteId,
  onSelectSuite,
  onQuickRunComplete,
}: TestSuitesPanelProps) {
  const { data: suites = [], isLoading } = useTestSuites(workspaceId);
  const createSuite = useCreateTestSuite();
  const deleteSuite = useDeleteTestSuite();
  const duplicateSuite = useDuplicateTestSuite();
  const runSuite = useRunTestSuite();

  const [createOpen, setCreateOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<TestSuite | null>(null);
  const [runningSuiteId, setRunningSuiteId] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<SuiteFilter>("all");
  const activeWorkspaceIdRef = useRef(workspaceId);
  activeWorkspaceIdRef.current = workspaceId;

  useEffect(() => {
    setRunError(null);
    setSearch("");
    setFilter("all");
  }, [workspaceId]);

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

  async function handleQuickRun(suite: TestSuite) {
    if (runningSuiteId !== null) return;
    const enabledCount = suite.steps.filter((s) => s.enabled).length;
    if (enabledCount === 0) return;
    const originatingWorkspaceId = workspaceId;
    setRunningSuiteId(suite.id);
    setRunError(null);
    try {
      const result = await runSuite.mutateAsync({ suiteId: suite.id });
      if (activeWorkspaceIdRef.current === originatingWorkspaceId) {
        onQuickRunComplete(suite.id, result);
      }
    } catch (err) {
      if (activeWorkspaceIdRef.current === originatingWorkspaceId) {
        setRunError(extractApiError(err));
      }
    } finally {
      setRunningSuiteId(null);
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
            New Test Suite
          </button>
          <button
            type="button"
            onClick={() => onSelectSuite(null)}
            title="Test Suites Overview"
            aria-label="Test Suites Overview"
            className={`rounded-lg border px-2 py-1.5 text-xs transition-colors ${
              selectedSuiteId === null
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
          </button>
        </div>

        {suites.length > 0 && (
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter suites..."
                aria-label="Filter test suites"
                className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1 pr-2.5 pl-8 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 text-[10px]">
              {(["all", "passing", "failing", "scheduled"] as const).map((tab) => (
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

      {runError && (
        <div
          role="alert"
          className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300"
        >
          {runError}
        </div>
      )}

      <div className="flex-1 divide-y divide-slate-800/60 overflow-y-auto">
        {isLoading ? (
          <div className="p-4 text-center text-xs text-slate-500">Loading test suites...</div>
        ) : suites.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 p-6 text-center">
            <FlaskConical className="h-5 w-5 text-slate-600" />
            <p className="text-xs text-slate-500">No test suites yet.</p>
            <p className="text-[11px] text-slate-600">
              Chain saved requests sequentially with assertions & schedules.
            </p>
          </div>
        ) : filteredSuites.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No suites match the current filter.
          </div>
        ) : (
          filteredSuites.map((suite) => {
            const active = suite.id === selectedSuiteId;
            const enabledCount = suite.steps.filter((s) => s.enabled).length;
            const isRunningThis = runningSuiteId === suite.id;
            const latest = suite.latest_run;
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
                className={`group flex cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-xs transition-colors ${
                  active
                    ? "bg-emerald-500/15 text-emerald-100"
                    : "text-slate-300 hover:bg-slate-800/50"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass(latest?.status)}`}
                    />
                    <span className="truncate font-medium">{suite.name}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 pl-4 font-mono text-[10px] text-slate-500">
                    <span>
                      {suite.steps.length} step{suite.steps.length === 1 ? "" : "s"}
                      {suite.steps.length > 0 && enabledCount < suite.steps.length
                        ? ` (${enabledCount} on)`
                        : ""}
                    </span>
                    {latest && (
                      <span
                        className={
                          latest.status === "passed"
                            ? "text-emerald-400"
                            : latest.status === "failed" || latest.status === "error"
                              ? "text-rose-400"
                              : "text-slate-400"
                        }
                      >
                        {latest.passed_steps}/{latest.total_steps}
                      </span>
                    )}
                    {suite.schedule_enabled && suite.cron_expression && (
                      <span className="inline-flex items-center gap-0.5 text-sky-400">
                        <Clock className="h-2.5 w-2.5" />
                        {suite.cron_expression}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    disabled={runningSuiteId !== null || enabledCount === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleQuickRun(suite);
                    }}
                    title={
                      enabledCount === 0
                        ? "Add or enable at least one step to run"
                        : "Run suite now"
                    }
                    aria-label={`Run ${suite.name}`}
                    className={`rounded p-1 text-emerald-400 transition-opacity hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40 ${
                      isRunningThis
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
                    }`}
                  >
                    {isRunningThis ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={duplicateSuite.isPending}
                    onClick={(e) => {
                      e.stopPropagation();
                      setRunError(null);
                      duplicateSuite.mutate(suite.id, {
                        onSuccess: (cloned) => onSelectSuite(cloned.id),
                        onError: (err) => setRunError(extractApiError(err)),
                      });
                    }}
                    title="Duplicate suite"
                    aria-label={`Duplicate ${suite.name}`}
                    className="rounded p-1 text-slate-500 opacity-0 transition-opacity hover:bg-slate-700 hover:text-sky-300 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDelete(suite);
                    }}
                    title="Delete suite"
                    aria-label={`Delete ${suite.name}`}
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

      <TextInputModal
        open={createOpen}
        title="New Test Suite"
        label="Suite Name"
        placeholder="e.g. Auth & Orders Regression"
        confirmLabel="Create Suite"
        onClose={() => setCreateOpen(false)}
        onSubmit={async (name) => {
          if (!workspaceId) return;
          const created = await createSuite.mutateAsync({ workspace: workspaceId, name });
          onSelectSuite(created.id);
        }}
      />

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title="Delete Test Suite"
        message={`Delete "${confirmDelete?.name ?? ""}" and all its run history?`}
        onClose={() => setConfirmDelete(null)}
        onConfirm={async () => {
          if (!confirmDelete) return;
          await deleteSuite.mutateAsync(confirmDelete.id);
          if (selectedSuiteId === confirmDelete.id) {
            onSelectSuite(null);
          }
        }}
      />
    </div>
  );
}
