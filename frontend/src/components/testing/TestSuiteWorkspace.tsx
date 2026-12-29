import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FlaskConical,
  FolderPlus,
  GitCompareArrows,
  GripVertical,
  Loader2,
  Play,
  Plus,
  Save,
  Search,
  SkipForward,
  Trash2,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useCollectionsTree } from "../../hooks/useCollections";
import { fetchHistoryDetail } from "../../hooks/useExecution";
import {
  downloadTestRunReport,
  useDeleteTestRun,
  useDuplicateTestSuite,
  useRunTestSuite,
  useTestRunDetail,
  useTestRuns,
  useTestSuiteStats,
  useUpdateTestSuite,
} from "../../hooks/useTesting";
import { extractApiError } from "../../lib/api";
import { describeCron } from "../../lib/cronDescribe";
import {
  copyToClipboard,
  formatDuration,
  methodTextClass,
  statusBadgeClass,
  tryFormatJson,
} from "../../lib/format";
import type {
  CollectionTreeNode,
  Environment,
  FolderTreeNode,
  SavedRequestSummary,
} from "../../types/collections";
import type { HistoryDetailItem } from "../../types/execution";
import type { TestRunDetail, TestRunStatus, TestSuite, TestSuiteStep } from "../../types/testing";
import { ConfirmModal } from "../common/Dialogs";

interface TestSuiteWorkspaceProps {
  workspaceId: string;
  suite: TestSuite;
  environments: Environment[];
  initialRun?: TestRunDetail | null;
  onBackToBuilder: () => void;
  onSelectSuite?: (suiteId: string | null) => void;
  onOpenRequest?: (requestId: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

interface FlattenedRequest {
  id: string;
  group: string;
  label: string;
  summary: SavedRequestSummary;
}

interface CollectionImportGroup {
  id: string;
  label: string;
  requests: SavedRequestSummary[];
}

function flattenRequests(collections: CollectionTreeNode[]): FlattenedRequest[] {
  const out: FlattenedRequest[] = [];

  function walkFolder(folder: FolderTreeNode, prefix: string) {
    const nextPrefix = `${prefix} / ${folder.name}`;
    for (const req of folder.requests) {
      out.push({
        id: req.id,
        group: nextPrefix,
        label: `${nextPrefix} / [${req.method}] ${req.name}`,
        summary: req,
      });
    }
    for (const sub of folder.subfolders) {
      walkFolder(sub, nextPrefix);
    }
  }

  for (const col of collections) {
    for (const req of col.requests) {
      out.push({
        id: req.id,
        group: col.name,
        label: `${col.name} / [${req.method}] ${req.name}`,
        summary: req,
      });
    }
    for (const fld of col.folders) {
      walkFolder(fld, col.name);
    }
  }
  return out;
}

function buildImportGroups(collections: CollectionTreeNode[]): CollectionImportGroup[] {
  const groups: CollectionImportGroup[] = [];

  function gatherFolderRequests(folder: FolderTreeNode): SavedRequestSummary[] {
    return [
      ...folder.requests,
      ...folder.subfolders.flatMap((sub) => gatherFolderRequests(sub)),
    ];
  }

  function walkFolder(folder: FolderTreeNode, prefix: string) {
    const label = `${prefix} / ${folder.name}`;
    const allReqs = gatherFolderRequests(folder);
    if (allReqs.length > 0) {
      groups.push({ id: `fld:${folder.id}`, label, requests: allReqs });
    }
    for (const sub of folder.subfolders) {
      walkFolder(sub, label);
    }
  }

  for (const col of collections) {
    const colAll = [...col.requests, ...col.folders.flatMap((f) => gatherFolderRequests(f))];
    if (colAll.length > 0) {
      groups.push({ id: `col:${col.id}`, label: col.name, requests: colAll });
    }
    for (const fld of col.folders) {
      walkFolder(fld, col.name);
    }
  }
  return groups;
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

function StepResponseInspector({ historyId }: { historyId: string }) {
  const [detail, setDetail] = useState<HistoryDetailItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<"body" | "headers">("body");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void fetchHistoryDetail(historyId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(extractApiError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [historyId]);

  if (loading) {
    return (
      <div className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-[11px] text-slate-400">
        <Loader2 className="h-3 w-3 animate-spin" />
        Loading response payload...
      </div>
    );
  }

  if (loadError || !detail) {
    return (
      <div className="mt-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
        {loadError || "Response history entry is no longer available."}
      </div>
    );
  }

  const formattedBody = detail.response_body
    ? tryFormatJson(detail.response_body).formatted
    : "";
  const headerEntries = Object.entries(detail.response_headers ?? {});

  return (
    <div className="mt-2.5 overflow-hidden rounded-lg border border-slate-800 bg-slate-950/90">
      <div className="flex items-center justify-between border-b border-slate-800 px-2.5 py-1.5 text-[10px]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTab("body")}
            className={`rounded px-2 py-0.5 ${
              tab === "body" ? "bg-slate-800 font-medium text-emerald-300" : "text-slate-400"
            }`}
          >
            Response Body
          </button>
          <button
            type="button"
            onClick={() => setTab("headers")}
            className={`rounded px-2 py-0.5 ${
              tab === "headers" ? "bg-slate-800 font-medium text-emerald-300" : "text-slate-400"
            }`}
          >
            Headers ({headerEntries.length})
          </button>
        </div>
        {tab === "body" && formattedBody && (
          <button
            type="button"
            onClick={() => {
              void copyToClipboard(formattedBody).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1200);
              });
            }}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </div>

      {tab === "body" ? (
        formattedBody ? (
          <pre className="max-h-56 overflow-auto p-2.5 font-mono text-[11px] whitespace-pre-wrap break-all text-slate-300">
            {formattedBody}
          </pre>
        ) : (
          <div className="p-3 text-center text-[11px] text-slate-500">Empty response body.</div>
        )
      ) : headerEntries.length === 0 ? (
        <div className="p-3 text-center text-[11px] text-slate-500">No response headers.</div>
      ) : (
        <div className="max-h-48 divide-y divide-slate-800/60 overflow-auto font-mono text-[11px]">
          {headerEntries.map(([k, v]) => (
            <div key={k} className="grid grid-cols-[140px_1fr] gap-2 px-2.5 py-1">
              <span className="truncate text-slate-400">{k}</span>
              <span className="break-all text-slate-200">{String(v)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function TestSuiteWorkspace({
  workspaceId,
  suite,
  environments,
  initialRun,
  onBackToBuilder,
  onSelectSuite,
  onOpenRequest,
  onDirtyChange,
}: TestSuiteWorkspaceProps) {
  const { data: collections = [] } = useCollectionsTree(workspaceId);
  const { data: runs = [] } = useTestRuns(suite.id);
  const { data: suiteStats } = useTestSuiteStats(suite.id);
  const updateSuite = useUpdateTestSuite();
  const duplicateSuite = useDuplicateTestSuite();
  const runSuite = useRunTestSuite();
  const deleteTestRun = useDeleteTestRun();

  const [name, setName] = useState(suite.name);
  const [description, setDescription] = useState(suite.description);
  const [environmentId, setEnvironmentId] = useState<string>(suite.environment ?? "");
  const [stopOnFailure, setStopOnFailure] = useState(suite.stop_on_failure);
  const [scheduleEnabled, setScheduleEnabled] = useState(suite.schedule_enabled);
  const [cronExpression, setCronExpression] = useState(suite.cron_expression || "*/15 * * * *");
  const [steps, setSteps] = useState<TestSuiteStep[]>(suite.steps);
  const [pickerSearch, setPickerSearch] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [importGroupId, setImportGroupId] = useState("");
  const [expandedSteps, setExpandedSteps] = useState<Record<number, boolean>>({});
  const [inspectedHistoryIds, setInspectedHistoryIds] = useState<Record<string, boolean>>({});
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    initialRun && initialRun.test_suite === suite.id
      ? initialRun.id
      : suite.latest_run?.id ?? null
  );
  const [compareRunId, setCompareRunId] = useState<string>("");
  const [stepResultFilter, setStepResultFilter] = useState<"all" | "failed" | "passed">("all");
  const [exportingFormat, setExportingFormat] = useState<"junit" | "json" | null>(null);
  const [liveRun, setLiveRun] = useState<TestRunDetail | null>(
    initialRun && initialRun.test_suite === suite.id ? initialRun : null
  );
  const [error, setError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [confirmDeleteRunOpen, setConfirmDeleteRunOpen] = useState(false);
  const activeSuiteIdRef = useRef(suite.id);
  const toastTimerRef = useRef<number | null>(null);
  const pickerRef = useRef<HTMLDivElement>(null);

  activeSuiteIdRef.current = suite.id;

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    }
    if (pickerOpen) {
      document.addEventListener("mousedown", handleOutsideClick);
      return () => document.removeEventListener("mousedown", handleOutsideClick);
    }
  }, [pickerOpen]);

  const allRequests = useMemo(() => flattenRequests(collections), [collections]);
  const importGroups = useMemo(() => buildImportGroups(collections), [collections]);

  const groupedPickerResults = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    const matched = q
      ? allRequests.filter(
          (r) =>
            r.summary.name.toLowerCase().includes(q) ||
            r.summary.method.toLowerCase().includes(q) ||
            r.summary.url.toLowerCase().includes(q) ||
            r.group.toLowerCase().includes(q)
        )
      : allRequests;
    const map = new Map<string, FlattenedRequest[]>();
    for (const item of matched) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, [allRequests, pickerSearch]);

  useEffect(() => {
    setName(suite.name);
    setDescription(suite.description);
    setEnvironmentId(suite.environment ?? "");
    setStopOnFailure(suite.stop_on_failure);
    setScheduleEnabled(suite.schedule_enabled);
    setCronExpression(suite.cron_expression || "*/15 * * * *");
    setSteps(suite.steps);
    setExpandedSteps({});
    setInspectedHistoryIds({});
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
  const cronPreview = useMemo(() => describeCron(cronExpression), [cronExpression]);

  // Compute upstream extracted variables available to each step index for chaining visibility
  const upstreamVarsByIndex = useMemo(() => {
    const result: Set<string>[] = [];
    const seen = new Set<string>();
    for (const step of steps) {
      result.push(new Set(seen));
      if (step.enabled && step.extractors) {
        for (const ext of step.extractors) {
          if (ext.enabled && ext.target_variable.trim()) {
            seen.add(ext.target_variable.trim());
          }
        }
      }
    }
    return result;
  }, [steps]);

  const matchingLiveRun =
    liveRun && liveRun.test_suite === suite.id && liveRun.id === selectedRunId ? liveRun : null;

  const { data: fetchedRunDetail } = useTestRunDetail(matchingLiveRun ? null : selectedRunId);
  const activeRun =
    matchingLiveRun ??
    (fetchedRunDetail && fetchedRunDetail.test_suite === suite.id ? fetchedRunDetail : null);

  const effectiveCompareRunId =
    compareRunId && compareRunId !== activeRun?.id ? compareRunId : null;
  const { data: compareRun } = useTestRunDetail(effectiveCompareRunId);

  const compareBaselineSteps = useMemo(() => {
    if (!compareRun || !activeRun) return null;
    const byStepId = new Map<string, (typeof compareRun.step_results)[number]>();
    const byKey = new Map<string, (typeof compareRun.step_results)[number]>();
    for (const bs of compareRun.step_results) {
      if (bs.step) byStepId.set(bs.step, bs);
      byKey.set(`${bs.position}:${bs.method}:${bs.request_name}`, bs);
      const nameKey = `${bs.method}:${bs.request_name}`;
      if (!byKey.has(nameKey)) byKey.set(nameKey, bs);
    }
    const matched = new Map<
      string,
      {
        baselineStatus: string;
        baselineCode: number | null;
        baselineDurationMs: number;
        latencyDeltaMs: number;
        isRegression: boolean;
        isFixed: boolean;
      }
    >();
    let regressions = 0;
    let fixes = 0;
    for (const sr of activeRun.step_results) {
      const base =
        (sr.step ? byStepId.get(sr.step) : undefined) ??
        byKey.get(`${sr.position}:${sr.method}:${sr.request_name}`) ??
        byKey.get(`${sr.method}:${sr.request_name}`);
      if (!base) continue;
      const baseFailed = base.status === "failed" || base.status === "error";
      const curFailed = sr.status === "failed" || sr.status === "error";
      const isRegression = base.status === "passed" && curFailed;
      const isFixed = baseFailed && sr.status === "passed";
      if (isRegression) regressions += 1;
      if (isFixed) fixes += 1;
      matched.set(sr.id, {
        baselineStatus: base.status,
        baselineCode: base.status_code,
        baselineDurationMs: base.response_time_ms,
        latencyDeltaMs: sr.response_time_ms - base.response_time_ms,
        isRegression,
        isFixed,
      });
    }
    return {
      matched,
      regressions,
      fixes,
      totalDeltaMs: activeRun.total_duration_ms - compareRun.total_duration_ms,
    };
  }, [activeRun, compareRun]);

  const filteredStepResults = useMemo(() => {
    if (!activeRun) return [];
    if (stepResultFilter === "failed") {
      return activeRun.step_results.filter((s) => s.status === "failed" || s.status === "error");
    }
    if (stepResultFilter === "passed") {
      return activeRun.step_results.filter((s) => s.status === "passed");
    }
    return activeRun.step_results;
  }, [activeRun, stepResultFilter]);

  async function handleExportRun(format: "junit" | "json") {
    if (!activeRun || exportingFormat) return;
    setError(null);
    setExportingFormat(format);
    try {
      await downloadTestRunReport(activeRun.id, suite.name, format);
    } catch (err) {
      setError(extractApiError(err));
    } finally {
      setExportingFormat(null);
    }
  }

  function appendRequestStep(summary: SavedRequestSummary) {
    setSteps((prev) => [
      ...prev,
      {
        request: summary.id,
        request_name: summary.name,
        request_method: summary.method,
        request_url: summary.url,
        enabled: true,
        continue_on_failure: false,
      },
    ]);
  }

  function handleImportGroup() {
    if (!importGroupId) return;
    const group = importGroups.find((g) => g.id === importGroupId);
    if (!group) return;
    setSteps((prev) => [
      ...prev,
      ...group.requests.map((req) => ({
        request: req.id,
        request_name: req.name,
        request_method: req.method,
        request_url: req.url,
        enabled: true,
        continue_on_failure: false,
      })),
    ]);
    setImportGroupId("");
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

  function reorderStep(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
    setSteps((prev) => {
      if (fromIndex >= prev.length || toIndex >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, item);
      return next;
    });
  }

  function duplicateStep(index: number) {
    setSteps((prev) => {
      const source = prev[index];
      if (!source) return prev;
      const clone: TestSuiteStep = {
        ...source,
        id: undefined,
      };
      const next = [...prev];
      next.splice(index + 1, 0, clone);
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
            onClick={() => {
              setError(null);
              duplicateSuite.mutate(suite.id, {
                onSuccess: (cloned) => onSelectSuite?.(cloned.id),
                onError: (err) => setError(extractApiError(err)),
              });
            }}
            disabled={duplicateSuite.isPending}
            title="Duplicate test suite"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            <Copy className="h-3.5 w-3.5" />
            Duplicate
          </button>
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
                  <div
                    className={`text-[11px] ${
                      cronPreview.valid ? "text-sky-300" : "text-rose-300"
                    }`}
                  >
                    {cronPreview.summary}
                  </div>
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

            {/* Searchable Grouped Step Picker */}
            <div className="mb-2.5 space-y-2">
              <div ref={pickerRef} className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={pickerSearch}
                  onFocus={() => setPickerOpen(true)}
                  onChange={(e) => {
                    setPickerSearch(e.target.value);
                    setPickerOpen(true);
                  }}
                  placeholder="Search saved requests by name, method, URL, or collection to add..."
                  aria-label="Search saved requests to add"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pr-3 pl-8 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />

                {pickerOpen && (
                  <div className="absolute right-0 left-0 z-20 mt-1 max-h-60 overflow-y-auto rounded-lg border border-slate-700 bg-slate-900 shadow-2xl">
                    {groupedPickerResults.length === 0 ? (
                      <div className="p-3 text-center text-xs text-slate-500">
                        {allRequests.length === 0
                          ? "No saved requests yet — save requests in a Collection first."
                          : "No matching saved requests."}
                      </div>
                    ) : (
                      groupedPickerResults.map(([groupName, groupItems]) => (
                        <div key={groupName}>
                          <div className="sticky top-0 bg-slate-950/95 px-2.5 py-1 text-[10px] font-semibold tracking-wide text-slate-400 uppercase">
                            {groupName}
                          </div>
                          {groupItems.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => {
                                appendRequestStep(item.summary);
                                setPickerSearch("");
                                setPickerOpen(false);
                              }}
                              className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-emerald-500/15"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  className={`w-11 shrink-0 font-mono text-[10px] font-bold ${methodTextClass(
                                    item.summary.method
                                  )}`}
                                >
                                  {item.summary.method}
                                </span>
                                <span className="truncate font-medium">{item.summary.name}</span>
                              </div>
                              <Plus className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                            </button>
                          ))}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Bulk Import Collection / Folder */}
              {importGroups.length > 0 && (
                <div className="flex gap-2">
                  <select
                    value={importGroupId}
                    onChange={(e) => setImportGroupId(e.target.value)}
                    aria-label="Import all requests from collection or folder"
                    className="min-w-0 flex-1 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-300 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="">Bulk import Collection or Folder...</option>
                    {importGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.label} ({g.requests.length} request{g.requests.length === 1 ? "" : "s"})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleImportGroup}
                    disabled={!importGroupId}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-slate-800 disabled:opacity-40"
                  >
                    <FolderPlus className="h-3.5 w-3.5" />
                    Import All
                  </button>
                </div>
              )}
            </div>

            {steps.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                Save requests into a Collection first, then search above or bulk-import a Collection
                to build your test sequence.
              </div>
            ) : (
              <div className="space-y-2">
                {steps.map((step, idx) => {
                  const isExpanded = Boolean(expandedSteps[idx]);
                  const upstreamVars = upstreamVarsByIndex[idx] ?? new Set<string>();
                  const stepExtracts = (step.extractors ?? []).filter(
                    (e) => e.enabled && e.target_variable.trim()
                  );
                  const stepAssertions = step.assertions ?? [];
                  const stepRefs = step.referenced_vars ?? [];
                  const hasExpandableDetails =
                    stepAssertions.length > 0 || stepExtracts.length > 0 || stepRefs.length > 0;

                  return (
                    <div
                      key={step.id ?? `${step.request}-${idx}`}
                      draggable
                      onDragStart={() => setDragIndex(idx)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (dragOverIndex !== idx) setDragOverIndex(idx);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragIndex !== null) reorderStep(dragIndex, idx);
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                      onDragEnd={() => {
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                      className={`rounded-lg border bg-slate-900/50 text-xs transition-colors ${
                        dragOverIndex === idx && dragIndex !== idx
                          ? "border-emerald-400 bg-emerald-500/10"
                          : "border-slate-800"
                      } ${step.enabled ? "" : "opacity-60"}`}
                    >
                      <div className="flex items-center justify-between gap-2 px-3 py-2">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <GripVertical
                            className="h-3.5 w-3.5 shrink-0 cursor-grab text-slate-600 hover:text-slate-400"
                            aria-hidden="true"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedSteps((prev) => ({ ...prev, [idx]: !prev[idx] }))
                            }
                            aria-label={`Toggle details for step ${step.request_name ?? idx + 1}`}
                            disabled={!hasExpandableDetails}
                            className="rounded p-0.5 text-slate-500 hover:text-slate-200 disabled:opacity-25"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                          </button>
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
                              step.request_method
                                ? methodTextClass(step.request_method)
                                : "text-slate-400"
                            }`}
                          >
                            {step.request_method ?? "REQ"}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-slate-200">
                              {step.request_name ?? step.request}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-500">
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
                            onClick={() => duplicateStep(idx)}
                            title="Duplicate step"
                            aria-label={`Duplicate step ${step.request_name ?? idx + 1}`}
                            className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-sky-300"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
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

                      {/* Compact Chaining Strip */}
                      {(stepRefs.length > 0 || stepExtracts.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-800/60 bg-slate-950/30 px-3 py-1.5 font-mono text-[10px]">
                          {stepRefs.map((v) => {
                            const chained = upstreamVars.has(v);
                            return (
                              <span
                                key={`in-${v}`}
                                title={
                                  chained
                                    ? `Chained from an earlier step in this suite`
                                    : `Resolved from environment/collection/global variables`
                                }
                                className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 ${
                                  chained
                                    ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30"
                                    : "bg-slate-800 text-slate-400"
                                }`}
                              >
                                ← {`{{${v}}}`}
                              </span>
                            );
                          })}
                          {stepExtracts.map((ext) => (
                            <span
                              key={`out-${ext.id}`}
                              title={`Extracted from ${ext.source}(${ext.expression || "—"})`}
                              className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-300 ring-1 ring-sky-500/30"
                            >
                              <ArrowRight className="h-2.5 w-2.5" />
                              {`{{${ext.target_variable}}}`}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Expanded Assertions & Extractors Details */}
                      {isExpanded && hasExpandableDetails && (
                        <div className="space-y-2 border-t border-slate-800/80 bg-slate-950/60 px-3 py-2.5 text-[11px]">
                          {stepAssertions.length > 0 && (
                            <div>
                              <div className="mb-1 text-[10px] font-semibold text-slate-400 uppercase">
                                Assertions ({stepAssertions.length})
                              </div>
                              <div className="space-y-0.5 font-mono">
                                {stepAssertions.map((a) => (
                                  <div
                                    key={a.id}
                                    className={`text-slate-300 ${a.enabled ? "" : "line-through opacity-50"}`}
                                  >
                                    • {a.target}
                                    {a.property ? `(${a.property})` : ""} {a.operator}{" "}
                                    {a.expected_value}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                          {stepExtracts.length > 0 && (
                            <div>
                              <div className="mb-1 text-[10px] font-semibold text-slate-400 uppercase">
                                Variable Extractors ({stepExtracts.length})
                              </div>
                              <div className="space-y-0.5 font-mono">
                                {stepExtracts.map((ext) => (
                                  <div key={ext.id} className="text-sky-300">
                                    • {ext.source}
                                    {ext.expression ? `(${ext.expression})` : ""} →{" "}
                                    {`{{${ext.target_variable}}}`}
                                    {ext.is_secret ? " [secret]" : ""}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right: Execution Report & Run History */}
        <div className="flex min-h-0 flex-col space-y-5 overflow-y-auto p-5">
          {/* Suite Stability & Run Trend */}
          {suiteStats && suiteStats.total_runs > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1.5 font-semibold text-slate-300">
                  <TrendingUp className="h-3.5 w-3.5 text-emerald-400" />
                  Suite Trend ({suiteStats.total_runs} run{suiteStats.total_runs === 1 ? "" : "s"})
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                  <span
                    className={
                      (suiteStats.pass_rate_pct ?? 0) >= 90
                        ? "text-emerald-300"
                        : (suiteStats.pass_rate_pct ?? 0) >= 70
                          ? "text-amber-300"
                          : "text-rose-300"
                    }
                  >
                    {suiteStats.pass_rate_pct !== null ? `${suiteStats.pass_rate_pct}% pass` : "—"}
                  </span>
                  <span className="text-slate-600">·</span>
                  <span className="text-slate-400">
                    avg{" "}
                    {suiteStats.avg_duration_ms !== null
                      ? formatDuration(Math.round(suiteStats.avg_duration_ms))
                      : "—"}
                  </span>
                  {suiteStats.flaky_steps.length > 0 && (
                    <>
                      <span className="text-slate-600">·</span>
                      <span
                        title={suiteStats.flaky_steps
                          .map(
                            (f) =>
                              `[${f.method}] ${f.request_name}: ${f.passed_count} passed / ${f.failed_count} failed (${f.pass_rate_pct}%)`
                          )
                          .join("\n")}
                        className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 text-amber-300"
                      >
                        <AlertTriangle className="h-2.5 w-2.5" />
                        {suiteStats.flaky_steps.length} flaky step
                        {suiteStats.flaky_steps.length === 1 ? "" : "s"}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="mt-2.5 flex h-8 items-end gap-1">
                {(() => {
                  const maxDur = Math.max(
                    ...suiteStats.runs.map((r) => r.total_duration_ms || 1),
                    1
                  );
                  return suiteStats.runs.map((pt) => {
                    const heightPct = Math.max(22, Math.round((pt.total_duration_ms / maxDur) * 100));
                    const isSelected = pt.id === selectedRunId;
                    const colorClass =
                      pt.status === "passed"
                        ? "bg-emerald-500/80 hover:bg-emerald-400"
                        : pt.status === "failed" || pt.status === "error"
                          ? "bg-rose-500/80 hover:bg-rose-400"
                          : "bg-slate-600 hover:bg-slate-500";
                    return (
                      <button
                        key={pt.id}
                        type="button"
                        onClick={() => {
                          setSelectedRunId(pt.id);
                          setInspectedHistoryIds({});
                        }}
                        style={{ height: `${heightPct}%` }}
                        title={`${pt.status.toUpperCase()} · ${pt.passed_steps}/${pt.total_steps} passed · ${formatDuration(pt.total_duration_ms)} · ${new Date(pt.started_at || pt.created_at).toLocaleString()}`}
                        aria-label={`Select ${pt.status} run from ${new Date(pt.started_at || pt.created_at).toLocaleString()}`}
                        className={`min-w-[6px] flex-1 rounded-sm transition-all ${colorClass} ${
                          isSelected ? "ring-2 ring-sky-400 ring-offset-1 ring-offset-slate-950" : ""
                        }`}
                      />
                    );
                  });
                })()}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wide text-slate-300 uppercase">
              Execution Report
            </h3>
            {runs.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={selectedRunId ?? ""}
                  onChange={(e) => {
                    setSelectedRunId(e.target.value || null);
                    setInspectedHistoryIds({});
                  }}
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
                  <>
                    <button
                      type="button"
                      onClick={() => void handleExportRun("junit")}
                      disabled={exportingFormat !== null}
                      title="Download JUnit XML report for CI"
                      className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900 px-2 py-1 text-[10px] font-medium text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40"
                    >
                      <Download className="h-3 w-3" />
                      {exportingFormat === "junit" ? "..." : "JUnit"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExportRun("json")}
                      disabled={exportingFormat !== null}
                      title="Download JSON execution report"
                      className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900 px-2 py-1 text-[10px] font-medium text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40"
                    >
                      <Download className="h-3 w-3" />
                      {exportingFormat === "json" ? "..." : "JSON"}
                    </button>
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
                  </>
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
              {/* Run Metadata & Compare Strip */}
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

                <div className="flex flex-wrap items-center gap-2">
                  {runs.length > 1 && (
                    <div className="flex items-center gap-1">
                      <GitCompareArrows className="h-3 w-3 text-slate-500" />
                      <select
                        value={effectiveCompareRunId ?? ""}
                        onChange={(e) => setCompareRunId(e.target.value)}
                        aria-label="Compare with baseline run"
                        className="rounded border border-slate-800 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                      >
                        <option value="">Compare with...</option>
                        {runs
                          .filter((r) => r.id !== activeRun.id)
                          .map((r) => (
                            <option key={r.id} value={r.id}>
                              [{r.status.toUpperCase()} {r.passed_steps}/{r.total_steps}]{" "}
                              {new Date(r.started_at || r.created_at).toLocaleTimeString()}
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                  <span className="font-mono text-[10px] text-slate-500">
                    {new Date(activeRun.started_at || activeRun.created_at).toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Run Comparison Summary Banner */}
              {compareRun && compareBaselineSteps && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <GitCompareArrows className="h-3.5 w-3.5 text-sky-400" />
                    <span className="font-medium text-sky-200">
                      Comparing against {compareRun.status.toUpperCase()} run
                    </span>
                    {compareBaselineSteps.regressions > 0 && (
                      <span className="rounded border border-rose-500/40 bg-rose-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-200">
                        {compareBaselineSteps.regressions} regression
                        {compareBaselineSteps.regressions === 1 ? "" : "s"}
                      </span>
                    )}
                    {compareBaselineSteps.fixes > 0 && (
                      <span className="rounded border border-emerald-500/40 bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-200">
                        {compareBaselineSteps.fixes} fixed
                      </span>
                    )}
                    <span
                      className={`font-mono text-[10px] ${
                        compareBaselineSteps.totalDeltaMs > 0
                          ? "text-amber-300"
                          : compareBaselineSteps.totalDeltaMs < 0
                            ? "text-emerald-300"
                            : "text-slate-400"
                      }`}
                    >
                      Duration:{" "}
                      {compareBaselineSteps.totalDeltaMs > 0 ? "+" : ""}
                      {compareBaselineSteps.totalDeltaMs} ms
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCompareRunId("")}
                    className="text-[10px] text-sky-300 hover:underline"
                  >
                    Clear diff
                  </button>
                </div>
              )}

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

              {/* Step Result Filter Pills */}
              {activeRun.step_results.length > 1 && (
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-slate-400">
                    Step Results ({filteredStepResults.length} / {activeRun.step_results.length})
                  </span>
                  <div className="flex items-center gap-0.5 rounded-md border border-slate-800 bg-slate-950 p-0.5 text-[10px]">
                    {(
                      [
                        { id: "all", label: `All (${activeRun.step_results.length})` },
                        { id: "failed", label: `Failed (${activeRun.failed_steps})` },
                        { id: "passed", label: `Passed (${activeRun.passed_steps})` },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setStepResultFilter(opt.id)}
                        className={`rounded px-2 py-0.5 ${
                          stepResultFilter === opt.id
                            ? "bg-slate-800 font-medium text-emerald-300"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Per-Step Detailed Results */}
              <div className="space-y-2.5">
                {filteredStepResults.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                    No {stepResultFilter} steps in this run.
                  </div>
                ) : (
                  filteredStepResults.map((sr) => {
                    const inspecting = Boolean(sr.history && inspectedHistoryIds[sr.id]);
                    const stepDiff = compareBaselineSteps?.matched.get(sr.id);
                    return (
                      <div
                        key={sr.id}
                        className={`rounded-xl border bg-slate-900/50 p-3.5 text-xs ${
                          stepDiff?.isRegression
                            ? "border-rose-500/40"
                            : stepDiff?.isFixed
                              ? "border-emerald-500/40"
                              : "border-slate-800"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {sr.status === "passed" ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                            ) : sr.status === "skipped" ? (
                              <SkipForward className="h-4 w-4 text-slate-500" />
                            ) : (
                              <XCircle className="h-4 w-4 text-rose-400" />
                            )}
                            <span
                              className={`font-mono text-[10px] font-bold ${methodTextClass(sr.method)}`}
                            >
                              {sr.method}
                            </span>
                            <span className="font-medium text-slate-100">{sr.request_name}</span>
                            {stepDiff?.isRegression && (
                              <span className="rounded border border-rose-500/40 bg-rose-500/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-rose-200">
                                Regression
                              </span>
                            )}
                            {stepDiff?.isFixed && (
                              <span className="rounded border border-emerald-500/40 bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-emerald-200">
                                Fixed
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                            {sr.status !== "skipped" && (
                              <>
                                {stepDiff && stepDiff.baselineCode !== sr.status_code && (
                                  <span className="text-[10px] text-slate-500">
                                    {stepDiff.baselineCode ?? "ERR"} →
                                  </span>
                                )}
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
                                {stepDiff && stepDiff.latencyDeltaMs !== 0 && (
                                  <span
                                    className={`text-[10px] ${
                                      stepDiff.latencyDeltaMs > 0
                                        ? "text-amber-300"
                                        : "text-emerald-300"
                                    }`}
                                  >
                                    ({stepDiff.latencyDeltaMs > 0 ? "+" : ""}
                                    {stepDiff.latencyDeltaMs} ms)
                                  </span>
                                )}
                              </>
                            )}
                            {sr.history && (
                              <button
                                type="button"
                                onClick={() =>
                                  setInspectedHistoryIds((prev) => ({
                                    ...prev,
                                    [sr.id]: !prev[sr.id],
                                  }))
                                }
                                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-sans text-[10px] transition-colors ${
                                  inspecting
                                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                                    : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"
                                }`}
                              >
                                <FileCode2 className="h-3 w-3" />
                                {inspecting ? "Hide Response" : "Inspect Response"}
                              </button>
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

                        {inspecting && sr.history && <StepResponseInspector historyId={sr.history} />}
                      </div>
                    );
                  })
                )}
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
