import { Clock, FlaskConical, Loader2, Play, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  useCreateTestSuite,
  useDeleteTestSuite,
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
  const runSuite = useRunTestSuite();

  const [createOpen, setCreateOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<TestSuite | null>(null);
  const [runningSuiteId, setRunningSuiteId] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const activeWorkspaceIdRef = useRef(workspaceId);
  activeWorkspaceIdRef.current = workspaceId;

  useEffect(() => {
    setRunError(null);
  }, [workspaceId]);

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
      <div className="border-b border-slate-800 p-2.5">
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25"
        >
          <Plus className="h-3.5 w-3.5" />
          New Test Suite
        </button>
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
        ) : (
          suites.map((suite) => {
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
