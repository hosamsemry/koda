import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  Clock,
  ExternalLink,
  FlaskConical,
  Loader2,
  Play,
  Plus,
  Save,
  SkipForward,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useCollectionsTree } from "../../hooks/useCollections";
import {
  useDeleteTestRun,
  useRunTestSuite,
  useTestRunDetail,
  useTestRuns,
  useUpdateTestSuite,
} from "../../hooks/useTesting";
import { extractApiError } from "../../lib/api";
import { formatDuration, methodTextClass, statusBadgeClass } from "../../lib/format";
import type {
  CollectionTreeNode,
  Environment,
  FolderTreeNode,
  SavedRequestSummary,
} from "../../types/collections";
import type { TestRunDetail, TestRunStatus, TestSuite, TestSuiteStep } from "../../types/testing";
import { ConfirmModal } from "../common/Dialogs";

interface TestSuiteWorkspaceProps {
  workspaceId: string;
  suite: TestSuite;
  environments: Environment[];
  initialRun?: TestRunDetail | null;
  onBackToBuilder: () => void;
  onOpenRequest?: (requestId: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

function flattenRequests(
  collections: CollectionTreeNode[]
): { id: string; label: string; summary: SavedRequestSummary }[] {
  const out: { id: string; label: string; summary: SavedRequestSummary }[] = [];

  function walkFolder(folder: FolderTreeNode, prefix: string) {
    const nextPrefix = `${prefix} / ${folder.name}`;
    for (const req of folder.requests) {
      out.push({ id: req.id, label: `${nextPrefix} / [${req.method}] ${req.name}`, summary: req });
    }
    for (const sub of folder.subfolders) {
      walkFolder(sub, nextPrefix);
    }
  }

  for (const col of collections) {
    for (const req of col.requests) {
      out.push({ id: req.id, label: `${col.name} / [${req.method}] ${req.name}`, summary: req });
    }
    for (const fld of col.folders) {
      walkFolder(fld, col.name);
    }
  }
  return out;
}

const CRON_PRESETS = [
  { label: "Every 5m", expr: "*/5 * * * *" },
  { label: "Every 15m", expr: "*/15 * * * *" },
  { label: "Hourly", expr: "0 * * * *" },
  { label: "Daily 00:00 UTC", expr: "0 0 * * *" },
];

function runStatusPillClass(status: TestRunStatus): string {
  if (status === "passed") return "border-emerald-500/30 bg-emerald-500/15 text-emerald-300";
  if (status === "failed" || status === "error")
    return "border-rose-500/30 bg-rose-500/15 text-rose-300";
  if (status === "running") return "border-amber-500/30 bg-amber-500/15 text-amber-300";
  return "border-slate-700 bg-slate-800 text-slate-300";
}

function serializeStepSignature(stepList: TestSuiteStep[]): string {
  return JSON.stringify(
    stepList.map((s) => ({
      request: s.request,
      enabled: s.enabled,
      continue_on_failure: s.continue_on_failure,
    }))
  );
}

export function TestSuiteWorkspace({
  workspaceId,
  suite,
  environments,
  initialRun,
  onBackToBuilder,
  onOpenRequest,
  onDirtyChange,
}: TestSuiteWorkspaceProps) {
  const { data: collections = [] } = useCollectionsTree(workspaceId);
  const { data: runs = [] } = useTestRuns(suite.id);
  const updateSuite = useUpdateTestSuite();
  const runSuite = useRunTestSuite();
  const deleteTestRun = useDeleteTestRun();

  const [name, setName] = useState(suite.name);
  const [description, setDescription] = useState(suite.description);
  const [environmentId, setEnvironmentId] = useState<string>(suite.environment ?? "");
  const [stopOnFailure, setStopOnFailure] = useState(suite.stop_on_failure);
  const [scheduleEnabled, setScheduleEnabled] = useState(suite.schedule_enabled);
  const [cronExpression, setCronExpression] = useState(suite.cron_expression || "*/15 * * * *");
  const [steps, setSteps] = useState<TestSuiteStep[]>(suite.steps);
  const [requestToAdd, setRequestToAdd] = useState("");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    initialRun && initialRun.test_suite === suite.id
      ? initialRun.id
      : suite.latest_run?.id ?? null
  );
  const [liveRun, setLiveRun] = useState<TestRunDetail | null>(
    initialRun && initialRun.test_suite === suite.id ? initialRun : null
  );
  const [error, setError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [confirmDeleteRunOpen, setConfirmDeleteRunOpen] = useState(false);
  const activeSuiteIdRef = useRef(suite.id);
  const toastTimerRef = useRef<number | null>(null);

  activeSuiteIdRef.current = suite.id;

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  const allRequests = useMemo(() => flattenRequests(collections), [collections]);

  useEffect(() => {
    setName(suite.name);
    setDescription(suite.description);
    setEnvironmentId(suite.environment ?? "");
    setStopOnFailure(suite.stop_on_failure);
    setScheduleEnabled(suite.schedule_enabled);
    setCronExpression(suite.cron_expression || "*/15 * * * *");
    setSteps(suite.steps);
    setError(null);
    setSavedToast(false);
    setLiveRun(null);
    setSelectedRunId(suite.latest_run?.id ?? null);
    // Reset editor state only when switching to a different suite ID
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suite.id]);

  // Keep step request metadata synced & prune deleted requests when collections refresh
  useEffect(() => {
    if (allRequests.length === 0) return;
    const byId = new Map(allRequests.map((r) => [r.id, r.summary]));
    setSteps((prev) =>
      prev
        .filter((s) => byId.has(s.request))
        .map((s) => {
          const fresh = byId.get(s.request)!;
          return {
            ...s,
            request_name: fresh.name,
            request_method: fresh.method,
            request_url: fresh.url,
          };
        })
    );
  }, [allRequests]);

  useEffect(() => {
    if (initialRun && initialRun.test_suite === suite.id) {
      setLiveRun(initialRun);
      setSelectedRunId(initialRun.id);
    }
  }, [initialRun, suite.id]);

  const isDirty = useMemo(() => {
    const savedCron = suite.cron_expression || "*/15 * * * *";
    return (
      name.trim() !== suite.name.trim() ||
      description !== suite.description ||
      environmentId !== (suite.environment ?? "") ||
      stopOnFailure !== suite.stop_on_failure ||
      scheduleEnabled !== suite.schedule_enabled ||
      (scheduleEnabled && cronExpression.trim() !== savedCron.trim()) ||
      (!scheduleEnabled &&
        Boolean(suite.cron_expression) &&
        cronExpression.trim() !== savedCron.trim()) ||
      serializeStepSignature(steps) !== serializeStepSignature(suite.steps)
    );
  }, [
    name,
    description,
    environmentId,
    stopOnFailure,
    scheduleEnabled,
    cronExpression,
    steps,
    suite,
  ]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const enabledStepCount = useMemo(() => steps.filter((s) => s.enabled).length, [steps]);

  const matchingLiveRun =
    liveRun && liveRun.test_suite === suite.id && liveRun.id === selectedRunId ? liveRun : null;

  const { data: fetchedRunDetail } = useTestRunDetail(matchingLiveRun ? null : selectedRunId);
  const activeRun =
    matchingLiveRun ??
    (fetchedRunDetail && fetchedRunDetail.test_suite === suite.id ? fetchedRunDetail : null);

  function handleAddStep() {
    if (!requestToAdd) return;
    const found = allRequests.find((r) => r.id === requestToAdd);
    if (!found) return;
    setSteps((prev) => [
      ...prev,
      {
        request: found.id,
        request_name: found.summary.name,
        request_method: found.summary.method,
        request_url: found.summary.url,
        enabled: true,
        continue_on_failure: false,
      },
    ]);
    setRequestToAdd("");
  }

  function moveStep(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= steps.length) return;
    setSteps((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  }

  async function persistSuite() {
    const targetSuiteId = suite.id;
    const cleanName = name.trim() || suite.name;
    setName(cleanName);
    const updated = await updateSuite.mutateAsync({
      id: targetSuiteId,
      payload: {
        name: cleanName,
        description,
        environment: environmentId || null,
        stop_on_failure: stopOnFailure,
        schedule_enabled: scheduleEnabled,
        // Preserve custom cron expression even when temporarily disabled
        cron_expression: cronExpression.trim(),
        steps: steps.map((s) => ({
          ...(s.id ? { id: s.id } : {}),
          request: s.request,
          enabled: s.enabled,
          continue_on_failure: s.continue_on_failure,
        })),
      },
    });
    if (activeSuiteIdRef.current === targetSuiteId) {
      setSteps(updated.steps);
    }
  }

  async function handleSaveSuite() {
    setError(null);
    try {
      await persistSuite();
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

  async function handleRunNow() {
    if (enabledStepCount === 0) return;
    const runningSuiteId = suite.id;
    setError(null);
    try {
      await persistSuite();
      const result = await runSuite.mutateAsync({
        suiteId: runningSuiteId,
        environmentId: environmentId || null,
      });
      if (activeSuiteIdRef.current === runningSuiteId) {
        setLiveRun(result);
        setSelectedRunId(result.id);
      }
    } catch (err) {
      if (activeSuiteIdRef.current === runningSuiteId) {
        setError(extractApiError(err));
      }
    }
  }

  function handleBackClick() {
    if (isDirty) {
      setConfirmDiscardOpen(true);
    } else {
      onBackToBuilder();
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950">
      {/* Header Bar */}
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
          <div className="flex items-center gap-2">
            <FlaskConical className="h-4 w-4 text-emerald-400" />
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-label="Test suite name"
              className="rounded border border-transparent bg-transparent px-1.5 py-0.5 text-sm font-semibold text-slate-100 hover:border-slate-700 focus:border-emerald-500 focus:bg-slate-950 focus:outline-none"
            />
            {isDirty && (
              <span className="rounded border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                Unsaved
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleSaveSuite}
            disabled={updateSuite.isPending}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${
              isDirty
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                : "border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
            }`}
          >
            <Save className="h-3.5 w-3.5 text-emerald-400" />
            {savedToast ? "Saved" : "Save Suite"}
          </button>
          <button
            type="button"
            onClick={handleRunNow}
            disabled={updateSuite.isPending || runSuite.isPending || enabledStepCount === 0}
            title={
              enabledStepCount === 0
                ? "Add or enable at least one step to run this suite"
                : "Save changes and run all enabled steps"
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            {runSuite.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            Run Suite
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

      {/* Main Two-Column Content */}
      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-slate-800 overflow-y-auto xl:grid-cols-[1.05fr_1.15fr] xl:divide-x xl:divide-y-0">
        {/* Left: Configuration & Sequential Steps */}
        <div className="space-y-5 overflow-y-auto p-5">
          <div className="grid gap-3 rounded-xl border border-slate-800 bg-slate-900/40 p-4 text-xs sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-slate-400">Description</label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What does this test suite verify?"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-slate-400">Environment</label>
              <select
                value={environmentId}
                onChange={(e) => setEnvironmentId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">No Environment (Globals + Collection only)</option>
                {environments.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-end pb-1">
              <label className="flex cursor-pointer items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={stopOnFailure}
                  onChange={(e) => setStopOnFailure(e.target.checked)}
                  className="h-4 w-4 accent-emerald-500"
                />
                Stop suite on first step failure
              </label>
            </div>

            {/* Schedule Section */}
            <div className="space-y-2 border-t border-slate-800 pt-3 sm:col-span-2">
              <label className="flex cursor-pointer items-center gap-2 font-medium text-slate-200">
                <input
                  type="checkbox"
                  checked={scheduleEnabled}
                  onChange={(e) => setScheduleEnabled(e.target.checked)}
                  className="h-4 w-4 accent-emerald-500"
                />
                <Clock className="h-3.5 w-3.5 text-sky-400" />
                Enable Scheduled Execution (UTC)
              </label>

              {scheduleEnabled && (
                <div className="space-y-2 pl-6">
                  <input
                    type="text"
                    value={cronExpression}
                    onChange={(e) => setCronExpression(e.target.value)}
                    placeholder="*/15 * * * *"
                    aria-label="Cron expression"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {CRON_PRESETS.map((p) => (
                      <button
                        key={p.expr}
                        type="button"
                        onClick={() => setCronExpression(p.expr)}
                        className="rounded border border-slate-800 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-400 hover:border-slate-700 hover:text-slate-200"
                      >
                        {p.label} ({p.expr})
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Steps Builder */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-200">
                Sequential Steps ({enabledStepCount}/{steps.length} enabled)
              </h3>
            </div>

            <div className="mb-3 flex gap-2">
              <select
                value={requestToAdd}
                onChange={(e) => setRequestToAdd(e.target.value)}
                aria-label="Select saved request to add"
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="">Select a saved request to append...</option>
                {allRequests.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={handleAddStep}
                disabled={!requestToAdd}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Step
              </button>
            </div>

            {steps.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                Save requests into a Collection first, then add them here in execution order.
              </div>
            ) : (
              <div className="space-y-2">
                {steps.map((step, idx) => (
                  <div
                    key={step.id ?? `${step.request}-${idx}`}
                    className={`flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2 text-xs ${
                      step.enabled ? "" : "opacity-60"
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className="font-mono text-[10px] text-slate-500">#{idx + 1}</span>
                      <input
                        type="checkbox"
                        checked={step.enabled}
                        onChange={(e) =>
                          setSteps((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, enabled: e.target.checked } : s
                            )
                          )
                        }
                        className="h-3.5 w-3.5 accent-emerald-500"
                        title="Enable step"
                        aria-label={`Enable step ${step.request_name ?? idx + 1}`}
                      />
                      <span
                        className={`font-mono text-[10px] font-bold ${
                          step.request_method ? methodTextClass(step.request_method) : "text-slate-400"
                        }`}
                      >
                        {step.request_method ?? "REQ"}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-slate-200">
                          {step.request_name ?? step.request}
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[10px] text-slate-500">
                          <span className="truncate">{step.request_url || "—"}</span>
                          {step.assertion_count ? (
                            <span className="shrink-0 text-emerald-400">
                              {step.assertion_count} assert
                            </span>
                          ) : null}
                          {step.extractor_count ? (
                            <span className="shrink-0 text-sky-400">
                              {step.extractor_count} extract
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {stopOnFailure && (
                        <label
                          className="mr-1 flex cursor-pointer items-center gap-1 text-[10px] text-slate-400"
                          title="Continue suite even if this step fails"
                        >
                          <input
                            type="checkbox"
                            checked={step.continue_on_failure}
                            onChange={(e) =>
                              setSteps((prev) =>
                                prev.map((s, i) =>
                                  i === idx
                                    ? { ...s, continue_on_failure: e.target.checked }
                                    : s
                                )
                              )
                            }
                            className="h-3 w-3 accent-emerald-500"
                          />
                          Continue
                        </label>
                      )}
                      {onOpenRequest && (
                        <button
                          type="button"
                          onClick={() => onOpenRequest(step.request)}
                          title="Open request in Builder"
                          aria-label={`Open ${step.request_name ?? "request"} in Builder`}
                          className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-emerald-300"
                        >
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveStep(idx, -1)}
                        aria-label="Move step up"
                        className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-30"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === steps.length - 1}
                        onClick={() => moveStep(idx, 1)}
                        aria-label="Move step down"
                        className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-30"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSteps((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label="Remove step"
                        className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right: Execution Report & Run History */}
        <div className="flex min-h-0 flex-col space-y-5 overflow-y-auto p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wide text-slate-300 uppercase">
              Execution Report
            </h3>
            {runs.length > 0 && (
              <div className="flex items-center gap-1.5">
                <select
                  value={selectedRunId ?? ""}
                  onChange={(e) => setSelectedRunId(e.target.value || null)}
                  aria-label="Select historical test run"
                  className="rounded-md border border-slate-800 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-300"
                >
                  {runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      [{r.status.toUpperCase()} {r.passed_steps}/{r.total_steps}] {r.trigger} ·{" "}
                      {new Date(r.started_at || r.created_at).toLocaleString()}
                    </option>
                  ))}
                </select>
                {activeRun && (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteRunOpen(true)}
                    disabled={deleteTestRun.isPending}
                    title="Delete selected run"
                    aria-label="Delete selected run"
                    className="rounded-md border border-slate-800 bg-slate-900 p-1 text-slate-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {!activeRun ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-800 p-8 text-center">
              <Play className="h-5 w-5 text-slate-600" />
              <p className="text-xs text-slate-400">No execution report selected.</p>
              <p className="text-[11px] text-slate-600">
                Click &ldquo;Run Suite&rdquo; to execute steps sequentially and inspect assertions.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Run Metadata Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${runStatusPillClass(
                      activeRun.status
                    )}`}
                  >
                    {activeRun.status}
                  </span>
                  <span className="text-slate-400">
                    Env:{" "}
                    <span className="font-medium text-slate-200">
                      {activeRun.environment_name ?? "None"}
                    </span>
                  </span>
                  <span className="text-slate-500">·</span>
                  <span className="capitalize text-slate-400">{activeRun.trigger} run</span>
                </div>
                <span className="font-mono text-[10px] text-slate-500">
                  {new Date(activeRun.started_at || activeRun.created_at).toLocaleString()}
                </span>
              </div>

              {/* Summary Strip */}
              <div className="grid grid-cols-4 gap-2.5">
                <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 p-3">
                  <div className="text-[10px] text-emerald-300/80 uppercase">Passed</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-emerald-300">
                    {activeRun.passed_steps}
                  </div>
                </div>
                <div className="rounded-lg border border-rose-500/20 bg-rose-500/10 p-3">
                  <div className="text-[10px] text-rose-300/80 uppercase">Failed</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-rose-300">
                    {activeRun.failed_steps}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-700 bg-slate-900 p-3">
                  <div className="text-[10px] text-slate-400 uppercase">Skipped</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-slate-300">
                    {activeRun.skipped_steps}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                  <div className="text-[10px] text-slate-400 uppercase">Duration</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-sky-300">
                    {formatDuration(activeRun.total_duration_ms)}
                  </div>
                </div>
              </div>

              {/* Per-Step Detailed Results */}
              <div className="space-y-2.5">
                {activeRun.step_results.map((sr) => (
                  <div
                    key={sr.id}
                    className="rounded-xl border border-slate-800 bg-slate-900/50 p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {sr.status === "passed" ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        ) : sr.status === "skipped" ? (
                          <SkipForward className="h-4 w-4 text-slate-500" />
                        ) : (
                          <XCircle className="h-4 w-4 text-rose-400" />
                        )}
                        <span className={`font-mono text-[10px] font-bold ${methodTextClass(sr.method)}`}>
                          {sr.method}
                        </span>
                        <span className="font-medium text-slate-100">{sr.request_name}</span>
                      </div>

                      <div className="flex items-center gap-2 font-mono text-[11px]">
                        {sr.status !== "skipped" && (
                          <>
                            <span
                              className={`rounded border px-1.5 py-0.2 ${statusBadgeClass(
                                sr.status_code,
                                sr.status === "error"
                              )}`}
                            >
                              {sr.status_code ?? "ERR"}
                            </span>
                            <span className="text-slate-400">
                              {formatDuration(sr.response_time_ms)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    {sr.resolved_url && (
                      <div className="mt-1 truncate font-mono text-[11px] text-slate-500">
                        {sr.resolved_url}
                      </div>
                    )}

                    {sr.error_message && (
                      <div className="mt-2 rounded bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
                        {sr.error_message}
                      </div>
                    )}

                    {sr.extracted_var_names.length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] text-slate-500">Extracted:</span>
                        {sr.extracted_var_names.map((v) => (
                          <span
                            key={v}
                            className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300"
                          >
                            {`{{${v}}}`}
                          </span>
                        ))}
                      </div>
                    )}

                    {sr.extraction_warnings && sr.extraction_warnings.length > 0 && (
                      <div className="mt-2 space-y-1 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                        {sr.extraction_warnings.map((warn, wIdx) => (
                          <div key={wIdx} className="flex items-start gap-1.5">
                            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-400" />
                            <span>{warn}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {sr.assertion_results.length > 0 && (
                      <div className="mt-2.5 space-y-1.5 border-t border-slate-800/80 pt-2">
                        {sr.assertion_results.map((ar, idx) => (
                          <div key={idx} className="space-y-0.5 font-mono text-[11px]">
                            <div className="flex items-start justify-between gap-2">
                              <span className={ar.passed ? "text-emerald-300" : "text-rose-300"}>
                                {ar.passed ? "✓" : "✗"} {ar.target}
                                {ar.property ? `(${ar.property})` : ""} {ar.operator}{" "}
                                {ar.expected}
                              </span>
                              <span className="shrink-0 text-slate-500">
                                actual: {ar.actual}
                              </span>
                            </div>
                            {!ar.passed && ar.message && (
                              <div className="pl-3 font-sans text-[11px] text-rose-300/90">
                                {ar.message}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmModal
        open={confirmDiscardOpen}
        title="Unsaved Changes"
        message="You have unsaved edits to this test suite. Discard them and return to the Builder?"
        confirmLabel="Discard Changes"
        onClose={() => setConfirmDiscardOpen(false)}
        onConfirm={async () => {
          onDirtyChange?.(false);
          onBackToBuilder();
        }}
      />

      <ConfirmModal
        open={confirmDeleteRunOpen}
        title="Delete Test Run"
        message="Delete this historical execution report? This cannot be undone."
        confirmLabel="Delete Run"
        onClose={() => setConfirmDeleteRunOpen(false)}
        onConfirm={async () => {
          if (!activeRun) return;
          const deletingId = activeRun.id;
          await deleteTestRun.mutateAsync(deletingId);
          if (liveRun?.id === deletingId) {
            setLiveRun(null);
          }
          const nextRun = runs.find((r) => r.id !== deletingId);
          setSelectedRunId(nextRun?.id ?? null);
        }}
      />
    </div>
  );
}
