import axios from "axios";
import {
  Check,
  Columns2,
  Copy,
  FileUp,
  Paperclip,
  Plus,
  Rows2,
  Save,
  Send,
  Sparkles,
  Square,
  Undo2,
  X,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
} from "react";

import {
  useCollectionsTree,
  useCreateSavedRequest,
  useUpdateSavedRequest,
} from "../../hooks/useCollections";
import { useCreateRequestExample } from "../../hooks/useDocs";
import {
  useEnvironments,
  useScopedVariables,
  useSyncScopedVariables,
} from "../../hooks/useEnvironments";
import { HISTORY_KEY } from "../../hooks/useExecution";
import { ANALYTICS_KEY } from "../../hooks/useMonitoring";
import { useSyncRequestRules } from "../../hooks/useTesting";
import { extractApiError } from "../../lib/api";
import { looksLikeCurl, parseCurlCommand } from "../../lib/curlParser";
import { MAX_UPLOAD_FILE_BYTES, readFileAsAttachment } from "../../lib/fileUpload";
import {
  formatBytes,
  methodBadgeClass,
  methodTextClass,
  normalizeRequestUrl,
  sanitizeAuthConfig,
  tryFormatJson,
} from "../../lib/format";
import { postWithSecretHostConfirmation } from "../../lib/secretHosts";
import { detectResponseTokens } from "../../lib/tokenDetector";
import { composeDisplayUrl, syncUrlToQueryParams } from "../../lib/urlParams";
import { buildResolvedVariableMap } from "../../lib/variablePreview";
import { DEFAULT_SPLIT_RATIO, useAppStore } from "../../store/useAppStore";
import {
  getTokenScopeKey,
  isRuleSourceTab,
  isTabExcludedFromRule,
  useRequestStore,
} from "../../store/useRequestStore";
import {
  HTTP_METHODS,
  type BodyType,
  type ExecutionResponse,
  type HttpMethod,
  type RequestTab,
} from "../../types/execution";
import { SaveRequestModal } from "../collections/SaveRequestModal";
import { TextInputModal } from "../common/Dialogs";
import { ResizeHandle } from "../layout/ResizeHandle";
import { ApplyTokenModal } from "./ApplyTokenModal";
import { AuthPanel, type TargetTokenSyncStatus } from "./AuthPanel";
import { CodeEditor } from "./CodeEditor";
import { CodeSnippetMenu } from "./CodeSnippetMenu";
import { KeyValueEditor } from "./KeyValueEditor";
import { ResponsePane } from "./ResponsePane";
import { TestsPanel } from "./TestsPanel";
import { VariableInput } from "./VariableInput";
import { VariablePreviewBar } from "./VariablePreviewBar";

interface RequestBuilderProps {
  workspaceId: string | null;
  activeEnvironmentId: string | null;
}

type RequestEditorTab = "params" | "auth" | "headers" | "body" | "tests" | "docs" | "settings";

const BODY_TYPES: { id: BodyType; label: string }[] = [
  { id: "none", label: "none" },
  { id: "json", label: "JSON" },
  { id: "form_data", label: "form-data" },
  { id: "urlencoded", label: "x-www-form-urlencoded" },
  { id: "raw", label: "raw" },
  { id: "binary", label: "binary" },
];

type CurlUndoSnapshot = Pick<
  RequestTab,
  | "method"
  | "url"
  | "queryParams"
  | "headers"
  | "bodyType"
  | "bodyRaw"
  | "bodyForm"
  | "bodyRawContentType"
  | "authType"
  | "authConfig"
  | "verifySsl"
  | "followRedirects"
  | "timeoutMs"
>;

export function RequestBuilder({ workspaceId, activeEnvironmentId }: RequestBuilderProps) {
  const {
    tabs,
    activeTabId,
    tokenSyncRules,
    createTab,
    closeTab,
    reopenLastClosedTab,
    duplicateTab,
    setActiveTab,
    updateTab,
    updateActiveTab,
    applyTokenToTabs,
    setTokenSyncRule,
    clearTokenSyncRule,
    excludeTabFromTokenSync,
    includeTabInTokenSync,
    syncTokenFromSourceResponse,
    setTabResponse,
    markTabSaved,
  } = useRequestStore();

  const queryClient = useQueryClient();
  const splitDirection = useAppStore((s) => s.splitDirection);
  const splitRatio = useAppStore((s) => s.splitRatio);
  const setSplitDirection = useAppStore((s) => s.setSplitDirection);
  const setSplitRatio = useAppStore((s) => s.setSplitRatio);

  const [editorTab, setEditorTab] = useState<RequestEditorTab>("params");
  const [tabErrors, setTabErrors] = useState<Record<string, string | null>>({});
  const [tabNotices, setTabNotices] = useState<Record<string, string | null>>({});
  const [saveErrors, setSaveErrors] = useState<Record<string, string | null>>({});
  const [pendingTabIds, setPendingTabIds] = useState<Record<string, boolean>>({});
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [tokenModalOpen, setTokenModalOpen] = useState(false);
  const [appliedTokenFeedback, setAppliedTokenFeedback] = useState<
    Record<string, { response: ExecutionResponse | null; message: string }>
  >({});
  const [curlBanner, setCurlBanner] = useState<{
    tabId: string;
    summary: string;
    previous: CurlUndoSnapshot;
  } | null>(null);
  const [closedTabNotice, setClosedTabNotice] = useState<string | null>(null);
  const [urlTrailingSuffix, setUrlTrailingSuffix] = useState("");
  const [defineVarName, setDefineVarName] = useState<string | null>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const abortControllersRef = useRef<Record<string, AbortController>>({});
  const sendGenerationRef = useRef<Record<string, number>>({});
  const closedNoticeTimerRef = useRef<number | null>(null);
  const timersRef = useRef<number[]>([]);

  const { data: collections = [] } = useCollectionsTree(workspaceId);
  const { data: environments = [] } = useEnvironments(workspaceId);
  const createSavedRequest = useCreateSavedRequest();
  const updateSavedRequest = useUpdateSavedRequest();
  const syncRequestRules = useSyncRequestRules();
  const syncScopedVariables = useSyncScopedVariables();

  const safeSplitRatio = Number.isFinite(splitRatio)
    ? Math.min(0.82, Math.max(0.18, splitRatio))
    : DEFAULT_SPLIT_RATIO;

  const handleSplitResize = useCallback(
    (_deltaPx: number, coords: { clientX: number; clientY: number }) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (splitDirection === "horizontal") {
        if (rect.width <= 0) return;
        setSplitRatio((coords.clientX - rect.left) / rect.width);
      } else {
        if (rect.height <= 0) return;
        setSplitRatio((coords.clientY - rect.top) / rect.height);
      }
    },
    [splitDirection, setSplitRatio]
  );

  const createExample = useCreateRequestExample();
  const [exampleModalOpen, setExampleModalOpen] = useState(false);
  const [justSavedExample, setJustSavedExample] = useState(false);
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];

  const detectedTokens = useMemo(
    () => detectResponseTokens(activeTab.response),
    [activeTab.response]
  );
  const activeCollectionId = activeTab.collectionId ?? null;
  const { data: globalVars = [] } = useScopedVariables({
    workspaceId,
    scope: "global",
  });
  const { data: collectionVars = [] } = useScopedVariables({
    workspaceId,
    scope: "collection",
    collectionId: activeCollectionId,
    enabled: Boolean(activeCollectionId),
  });
  const activeEnvironment = useMemo(
    () => environments.find((e) => e.id === activeEnvironmentId) ?? null,
    [environments, activeEnvironmentId]
  );
  const resolvedVariables = useMemo(
    () =>
      buildResolvedVariableMap({
        globalVars,
        collectionVars: activeCollectionId ? collectionVars : undefined,
        environmentVars: activeEnvironment?.variables,
        environmentName: activeEnvironment?.name,
      }),
    [globalVars, collectionVars, activeCollectionId, activeEnvironment]
  );
  const eligibleTokenTabs = useMemo(
    () =>
      tabs.filter(
        (t) => t.id !== activeTab.id && (t.collectionId ?? null) === activeCollectionId
      ),
    [tabs, activeTab.id, activeCollectionId]
  );
  const excludedTokenTabsCount = Math.max(0, tabs.length - 1 - eligibleTokenTabs.length);
  const tokenScopeLabel = useMemo(() => {
    if (!activeCollectionId) return "Unsaved tabs only";
    const col = collections.find((c) => c.id === activeCollectionId);
    return col ? `Collection: ${col.name}` : "Same collection only";
  }, [activeCollectionId, collections]);
  const activeAppliedFeedback = appliedTokenFeedback[activeTab.id];
  const appliedTokenMessage =
    activeAppliedFeedback && activeAppliedFeedback.response === activeTab.response
      ? activeAppliedFeedback.message
      : null;

  const activeScopeKey = getTokenScopeKey(activeCollectionId);
  const scopeSyncRule = tokenSyncRules[activeScopeKey] ?? null;
  const isActiveTabSyncSource = Boolean(
    scopeSyncRule && isRuleSourceTab(scopeSyncRule, activeTab)
  );
  const activeTabSyncRule = isActiveTabSyncSource ? scopeSyncRule : null;
  const otherTabSyncRule = scopeSyncRule && !isActiveTabSyncSource ? scopeSyncRule : null;
  const targetTokenSyncStatus: TargetTokenSyncStatus | null = useMemo(() => {
    if (!otherTabSyncRule) return null;
    return {
      state: isTabExcludedFromRule(otherTabSyncRule, activeTab) ? "excluded" : "linked",
      sourceTabTitle: otherTabSyncRule.sourceTabTitle,
      candidatePath: otherTabSyncRule.candidatePath,
      prefix: otherTabSyncRule.prefix,
      hasSessionToken: Boolean(otherTabSyncRule.lastToken),
    };
  }, [otherTabSyncRule, activeTab]);

  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
  }, []);

  useEffect(() => {
    return () => {
      for (const id of timersRef.current) window.clearTimeout(id);
      timersRef.current = [];
      if (closedNoticeTimerRef.current !== null) {
        window.clearTimeout(closedNoticeTimerRef.current);
      }
      for (const controller of Object.values(abortControllersRef.current)) {
        controller.abort();
      }
      abortControllersRef.current = {};
    };
  }, []);

  useEffect(() => {
    setJustSaved(false);
    setJustSavedExample(false);
    setTokenModalOpen(false);
    setUrlTrailingSuffix("");
  }, [activeTab.id]);

  const enabledParamsCount = activeTab.queryParams.filter((p) => p.enabled && p.key.trim()).length;
  const enabledHeadersCount = activeTab.headers.filter((h) => h.enabled && h.key.trim()).length;

  const activeTabError = tabErrors[activeTab.id] ?? null;
  const activeTabNotice = tabNotices[activeTab.id] ?? null;
  const activeSaveError = saveErrors[activeTab.id] ?? null;
  const isActiveTabPending = Boolean(pendingTabIds[activeTab.id]);
  const isSaving =
    createSavedRequest.isPending || updateSavedRequest.isPending || syncRequestRules.isPending;

  const handleCancel = useCallback((tabId: string) => {
    const controller = abortControllersRef.current[tabId];
    if (!controller) return;
    delete abortControllersRef.current[tabId];
    controller.abort();
    setPendingTabIds((prev) => {
      if (!prev[tabId]) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
  }, []);

  const displayUrl = useMemo(() => {
    const composed = composeDisplayUrl(activeTab.url, activeTab.queryParams);
    return urlTrailingSuffix ? `${composed}${urlTrailingSuffix}` : composed;
  }, [activeTab.url, activeTab.queryParams, urlTrailingSuffix]);

  function handleUrlChange(nextRaw: string) {
    // Preserve trailing '?', '&', or '=' while typing so entering query params stays smooth
    const trailingMatch = /([?&=])$/.exec(nextRaw);
    setUrlTrailingSuffix(trailingMatch ? trailingMatch[1] : "");

    const { baseUrl, queryParams } = syncUrlToQueryParams(nextRaw, activeTab.queryParams);
    updateActiveTab({ url: baseUrl, queryParams });
  }

  function handleUrlPaste(e: ClipboardEvent<HTMLInputElement>) {
    const pasted = e.clipboardData?.getData("text/plain") ?? "";
    if (!looksLikeCurl(pasted)) return;
    const parsed = parseCurlCommand(pasted);
    if (!parsed) return;

    e.preventDefault();
    setUrlTrailingSuffix("");
    const previous: CurlUndoSnapshot = {
      method: activeTab.method,
      url: activeTab.url,
      queryParams: activeTab.queryParams.map((r) => ({ ...r })),
      headers: activeTab.headers.map((r) => ({ ...r })),
      bodyType: activeTab.bodyType,
      bodyRaw: activeTab.bodyRaw,
      bodyForm: activeTab.bodyForm.map((r) => ({ ...r })),
      bodyRawContentType: activeTab.bodyRawContentType,
      authType: activeTab.authType,
      authConfig: { ...activeTab.authConfig },
      verifySsl: activeTab.verifySsl,
      followRedirects: activeTab.followRedirects,
      timeoutMs: activeTab.timeoutMs,
    };

    const patch: Partial<RequestTab> = {
      method: parsed.method,
      url: parsed.url,
      queryParams: parsed.queryParams,
      headers: parsed.headers,
      bodyType: parsed.bodyType,
      bodyRaw: parsed.bodyRaw,
      bodyForm: parsed.bodyForm,
      bodyRawContentType: parsed.bodyRawContentType,
      authType: parsed.authType,
      authConfig: parsed.authConfig,
    };
    if (parsed.verifySsl !== undefined) patch.verifySsl = parsed.verifySsl;
    if (parsed.followRedirects !== undefined) patch.followRedirects = parsed.followRedirects;
    if (parsed.timeoutMs !== undefined) patch.timeoutMs = parsed.timeoutMs;

    updateActiveTab(patch);
    setTabErrors((prev) => ({ ...prev, [activeTab.id]: null }));
    setCurlBanner({
      tabId: activeTab.id,
      summary: parsed.summary,
      previous,
    });
  }

  function handleUndoCurlImport() {
    if (!curlBanner || curlBanner.tabId !== activeTab.id) return;
    updateTab(curlBanner.tabId, curlBanner.previous);
    setCurlBanner(null);
  }

  function handleCloseTab(tabId: string) {
    handleCancel(tabId);
    const closed = closeTab(tabId);
    if (closed) {
      setClosedTabNotice(closed.title || "Untitled Request");
      if (closedNoticeTimerRef.current !== null) {
        window.clearTimeout(closedNoticeTimerRef.current);
      }
      closedNoticeTimerRef.current = window.setTimeout(() => {
        setClosedTabNotice(null);
        closedNoticeTimerRef.current = null;
      }, 6000);
    }
  }

  function handleReopenClosedTab() {
    const restored = reopenLastClosedTab();
    if (restored) {
      setClosedTabNotice(null);
      if (closedNoticeTimerRef.current !== null) {
        window.clearTimeout(closedNoticeTimerRef.current);
        closedNoticeTimerRef.current = null;
      }
    }
  }

  async function handleSend(e?: FormEvent) {
    e?.preventDefault();
    if (!workspaceId || pendingTabIds[activeTab.id]) return;
    const targetTabId = activeTab.id;
    setTabErrors((prev) => ({ ...prev, [targetTabId]: null }));
    setTabNotices((prev) => ({ ...prev, [targetTabId]: null }));

    const normalizedUrl = normalizeRequestUrl(activeTab.url);
    if (!normalizedUrl) {
      setTabErrors((prev) => ({
        ...prev,
        [targetTabId]: "Please enter a target URL (e.g. https://api.example.com/v1/users).",
      }));
      return;
    }

    if (normalizedUrl !== activeTab.url.trim()) {
      updateTab(targetTabId, { url: normalizedUrl });
    }

    const controller = new AbortController();
    const sendGen = (sendGenerationRef.current[targetTabId] ?? 0) + 1;
    sendGenerationRef.current[targetTabId] = sendGen;
    abortControllersRef.current[targetTabId] = controller;
    setPendingTabIds((prev) => ({ ...prev, [targetTabId]: true }));
    try {
      const { data: response } = await postWithSecretHostConfirmation<ExecutionResponse>(
        "/execution/send/",
        {
          workspace_id: workspaceId,
          request_id: activeTab.savedRequestId ?? null,
          collection_id: activeTab.collectionId ?? null,
          environment_id: activeEnvironmentId ?? null,
          method: activeTab.method,
          url: normalizedUrl,
          query_params: activeTab.queryParams.map(({ key, value, enabled }) => ({
            key,
            value,
            enabled,
          })),
          headers: activeTab.headers.map(({ key, value, enabled }) => ({
            key,
            value,
            enabled,
          })),
          body_type: activeTab.bodyType,
          body_raw: activeTab.bodyRaw,
          body_form: activeTab.bodyForm.map((row) =>
            activeTab.bodyType === "form_data" && row.fieldType === "file"
              ? {
                  key: row.key,
                  value: "",
                  enabled: row.enabled,
                  field_type: "file" as const,
                  filename: row.file?.name ?? "",
                  content_type: row.file?.type ?? "",
                  content_base64: row.file?.base64 ?? "",
                }
              : {
                  key: row.key,
                  value: row.value,
                  enabled: row.enabled,
                  field_type: "text" as const,
                }
          ),
          body_binary:
            activeTab.bodyType === "binary" && activeTab.bodyBinary
              ? {
                  filename: activeTab.bodyBinary.name,
                  content_type: activeTab.bodyBinary.type,
                  content_base64: activeTab.bodyBinary.base64,
                }
              : null,
          body_raw_content_type: activeTab.bodyRawContentType,
          auth_type: activeTab.authType,
          auth_config: sanitizeAuthConfig(activeTab.authType, activeTab.authConfig),
          timeout_ms: activeTab.timeoutMs,
          follow_redirects: activeTab.followRedirects,
          verify_ssl: activeTab.verifySsl,
          save_history: true,
          assertions: (activeTab.assertions || []).map(
            ({ target, property, operator, expected_value, enabled }) => ({
              target,
              property,
              operator,
              expected_value,
              enabled,
            })
          ),
        },
        { timeout: 130_000, signal: controller.signal }
      );
      if (controller.signal.aborted || sendGenerationRef.current[targetTabId] !== sendGen) return;
      setTabResponse(targetTabId, response);
      const freshTokens = detectResponseTokens(response);
      if (freshTokens.length > 0) {
        const syncResult = syncTokenFromSourceResponse(targetTabId, freshTokens);
        if (syncResult.rule && syncResult.matchedCandidate) {
          const syncMessage =
            syncResult.appliedCount > 0
              ? `Auto-synced ${syncResult.matchedCandidate.path} to ${syncResult.appliedCount} ${
                  syncResult.appliedCount === 1 ? "tab" : "tabs"
                }`
              : `Auto-sync updated ${syncResult.matchedCandidate.path} for new tabs in this scope`;
          setAppliedTokenFeedback((prev) => ({
            ...prev,
            [targetTabId]: {
              response,
              message: syncMessage,
            },
          }));
        }
      }
      queryClient.invalidateQueries({ queryKey: HISTORY_KEY });
      queryClient.invalidateQueries({ queryKey: ANALYTICS_KEY });
    } catch (err) {
      if (sendGenerationRef.current[targetTabId] !== sendGen) {
        return;
      }
      const isCanceled =
        controller.signal.aborted ||
        axios.isCancel(err) ||
        (err instanceof DOMException && err.name === "AbortError") ||
        (err instanceof Error && (err.name === "CanceledError" || err.name === "AbortError"));
      if (isCanceled) {
        setTabNotices((prev) => ({ ...prev, [targetTabId]: "Request canceled." }));
        return;
      }
      setTabErrors((prev) => ({ ...prev, [targetTabId]: extractApiError(err) }));
    } finally {
      if (abortControllersRef.current[targetTabId] === controller) {
        delete abortControllersRef.current[targetTabId];
        setPendingTabIds((prev) => {
          if (!prev[targetTabId]) return prev;
          const next = { ...prev };
          delete next[targetTabId];
          return next;
        });
      }
    }
  }

  function buildSavePayload(overrides: {
    name: string;
    description: string;
    collectionId: string;
    folderId: string | null;
  }) {
    const cleanRows = (rows: typeof activeTab.queryParams) =>
      rows
        .filter((r) => r.key.trim() !== "" || r.value.trim() !== "")
        .map(({ key, value, enabled }) => ({ key, value, enabled }));

    const cleanBodyFormRows = (rows: typeof activeTab.bodyForm) =>
      rows
        .filter((r) => r.key.trim() !== "" || r.value.trim() !== "" || r.fieldType === "file")
        .map((r) =>
          activeTab.bodyType === "form_data" && r.fieldType === "file"
            ? { key: r.key, value: "", enabled: r.enabled, field_type: "file" as const }
            : { key: r.key, value: r.value, enabled: r.enabled }
        );

    return {
      collection: overrides.collectionId,
      folder: overrides.folderId,
      name: overrides.name,
      description: overrides.description,
      method: activeTab.method,
      url: activeTab.url.trim(),
      query_params: cleanRows(activeTab.queryParams),
      headers: cleanRows(activeTab.headers),
      body_type: activeTab.bodyType,
      body_raw: activeTab.bodyRaw,
      body_form: cleanBodyFormRows(activeTab.bodyForm),
      body_raw_content_type: activeTab.bodyRawContentType,
      auth_type: activeTab.authType,
      auth_config: sanitizeAuthConfig(activeTab.authType, activeTab.authConfig),
      timeout_ms: activeTab.timeoutMs,
      follow_redirects: activeTab.followRedirects,
      verify_ssl: activeTab.verifySsl,
    };
  }

  async function handleQuickSave() {
    if (!workspaceId || isSaving) return;
    if (activeTab.savedRequestId && activeTab.collectionId) {
      const targetTabId = activeTab.id;
      setSaveErrors((prev) => ({ ...prev, [targetTabId]: null }));
      try {
        const saved = await updateSavedRequest.mutateAsync({
          id: activeTab.savedRequestId,
          payload: buildSavePayload({
            name: activeTab.title,
            description: activeTab.description ?? "",
            collectionId: activeTab.collectionId,
            folderId: activeTab.folderId ?? null,
          }),
        });
        markTabSaved(targetTabId, saved, { keepDirty: true });
        await syncRequestRules.mutateAsync({
          requestId: saved.id,
          assertions: (activeTab.assertions || []).map(
            ({ target, property, operator, expected_value, enabled }) => ({
              target,
              property,
              operator,
              expected_value,
              enabled,
            })
          ),
          extractors: (activeTab.extractors || [])
            .filter((e) => e.target_variable.trim())
            .map(({ source, expression, target_variable, is_secret, enabled }) => ({
              source,
              expression,
              target_variable: target_variable.trim(),
              is_secret,
              enabled,
            })),
        });
        updateTab(targetTabId, { isDirty: false });
        setJustSaved(true);
        scheduleTimeout(() => setJustSaved(false), 1400);
      } catch (err) {
        setSaveErrors((prev) => ({ ...prev, [targetTabId]: extractApiError(err) }));
      }
    } else {
      setSaveModalOpen(true);
    }
  }

  async function handleSaveNew(target: {
    name: string;
    description: string;
    collectionId: string;
    folderId: string | null;
  }) {
    const targetTabId = activeTab.id;
    setSaveErrors((prev) => ({ ...prev, [targetTabId]: null }));
    const liveTab = useRequestStore.getState().tabs.find((t) => t.id === targetTabId);
    const payload = buildSavePayload(target);
    const saved = liveTab?.savedRequestId
      ? await updateSavedRequest.mutateAsync({
          id: liveTab.savedRequestId,
          payload,
        })
      : await createSavedRequest.mutateAsync(payload);
    // Mark saved immediately so any rule-sync retry updates instead of duplicating the request
    markTabSaved(targetTabId, saved, { keepDirty: true });
    if ((activeTab.assertions?.length ?? 0) > 0 || (activeTab.extractors?.length ?? 0) > 0) {
      await syncRequestRules.mutateAsync({
        requestId: saved.id,
        assertions: (activeTab.assertions || []).map(
          ({ target: aTarget, property, operator, expected_value, enabled }) => ({
            target: aTarget,
            property,
            operator,
            expected_value,
            enabled,
          })
        ),
        extractors: (activeTab.extractors || [])
          .filter((e) => e.target_variable.trim())
          .map(({ source, expression, target_variable, is_secret, enabled }) => ({
            source,
            expression,
            target_variable: target_variable.trim(),
            is_secret,
            enabled,
          })),
      });
    }
    updateTab(targetTabId, { isDirty: false });
    setJustSaved(true);
    scheduleTimeout(() => setJustSaved(false), 1400);
  }

  const quickSaveRef = useRef(handleQuickSave);
  quickSaveRef.current = handleQuickSave;
  const sendRef = useRef(handleSend);
  sendRef.current = handleSend;
  const closeTabRef = useRef(handleCloseTab);
  closeTabRef.current = handleCloseTab;
  const reopenTabRef = useRef(handleReopenClosedTab);
  reopenTabRef.current = handleReopenClosedTab;
  const activeTabIdRef = useRef(activeTab.id);
  activeTabIdRef.current = activeTab.id;

  const modalOpenRef = useRef(false);
  modalOpenRef.current = saveModalOpen || exampleModalOpen || tokenModalOpen || Boolean(defineVarName);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (key === "s" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void quickSaveRef.current();
      } else if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
        if (modalOpenRef.current) return;
        e.preventDefault();
        void sendRef.current();
      } else if (key === "l" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        urlInputRef.current?.focus();
        urlInputRef.current?.select();
      } else if (key === "t" && e.altKey && !e.shiftKey) {
        e.preventDefault();
        createTab();
      } else if (key === "w" && e.altKey && !e.shiftKey) {
        e.preventDefault();
        closeTabRef.current(activeTabIdRef.current);
      } else if (key === "t" && e.shiftKey && !e.altKey) {
        e.preventDefault();
        reopenTabRef.current();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [createTab]);

  function handleBeautifyJson() {
    const { formatted, valid } = tryFormatJson(activeTab.bodyRaw);
    if (valid && formatted !== activeTab.bodyRaw) {
      updateActiveTab({ bodyRaw: formatted });
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950">
      {/* Multi-Tab Strip */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-800 bg-slate-900/70 px-2 pt-1.5">
        {tabs.map((tab) => {
          const isCurrent = tab.id === activeTab.id;
          return (
            <div
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              role="tab"
              aria-selected={isCurrent}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter") setActiveTab(tab.id);
              }}
              className={`group flex max-w-52 cursor-pointer items-center gap-2 rounded-t-lg border-x border-t px-2.5 py-1.5 text-xs transition-colors ${
                isCurrent
                  ? "border-slate-800 bg-slate-950 text-slate-100"
                  : "border-transparent bg-transparent text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
              }`}
            >
              <span className={`font-mono text-[10px] font-bold ${methodTextClass(tab.method)}`}>
                {tab.method}
              </span>
              <span className="truncate">{tab.title}</span>
              {tab.isDirty && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" title="Unsaved changes" />
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  duplicateTab(tab.id);
                }}
                title="Duplicate tab"
                className="rounded p-0.5 text-slate-600 opacity-0 hover:bg-slate-800 hover:text-slate-200 group-hover:opacity-100"
              >
                <Copy className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseTab(tab.id);
                }}
                title="Close tab (Ctrl+Alt+W)"
                aria-label={`Close ${tab.title}`}
                className="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => createTab()}
          title="New Request Tab (Ctrl+Alt+T)"
          aria-label="New Request Tab"
          className="mb-1 ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>

      {/* URL Bar */}
      <form
        onSubmit={handleSend}
        className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900/40 px-3 py-2.5"
      >
        <div className="flex min-w-0 flex-1 items-center rounded-lg border border-slate-700 bg-slate-950 focus-within:border-emerald-500">
          <select
            value={activeTab.method}
            onChange={(e) => updateActiveTab({ method: e.target.value as HttpMethod })}
            aria-label="HTTP Method"
            className={`rounded-l-lg border-r border-slate-800 bg-slate-900 px-3 py-2 font-mono text-xs font-bold focus:outline-none ${methodBadgeClass(
              activeTab.method
            )}`}
          >
            {HTTP_METHODS.map((m) => (
              <option key={m} value={m} className="bg-slate-900 text-slate-100">
                {m}
              </option>
            ))}
          </select>

          <VariableInput
            ref={urlInputRef}
            value={displayUrl}
            onChange={handleUrlChange}
            onPaste={handleUrlPaste}
            onBlur={() => setUrlTrailingSuffix("")}
            resolvedVariables={resolvedVariables}
            placeholder="https://api.example.com/v1/users  (or paste a cURL command)"
            ariaLabel="Request URL"
            className="w-full min-w-0 bg-transparent px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
          />
        </div>

        {isActiveTabPending ? (
          <button
            key="cancel-request"
            type="button"
            onClick={(e) => {
              e.preventDefault();
              handleCancel(activeTab.id);
            }}
            title="Cancel in-flight request"
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-4 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
          >
            <Square className="h-3 w-3 fill-current" />
            Cancel
          </button>
        ) : (
          <button
            key="send-request"
            type="submit"
            disabled={!workspaceId}
            title="Send request (Ctrl+Enter)"
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            Send
          </button>
        )}

        <button
          type="button"
          onClick={handleQuickSave}
          disabled={!workspaceId || isSaving}
          title={activeTab.savedRequestId ? "Save request (Ctrl+S)" : "Save to collection (Ctrl+S)"}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:border-emerald-500/50 hover:bg-slate-800 disabled:opacity-50"
        >
          {justSaved ? (
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <Save className="h-3.5 w-3.5 text-emerald-400" />
          )}
          <span>{justSaved ? "Saved" : "Save"}</span>
        </button>

        <CodeSnippetMenu tab={activeTab} />

        <button
          type="button"
          onClick={() =>
            setSplitDirection(splitDirection === "vertical" ? "horizontal" : "vertical")
          }
          title="Toggle split pane layout"
          aria-label="Toggle split pane layout"
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-700 hover:text-slate-200"
        >
          {splitDirection === "vertical" ? (
            <Columns2 className="h-3.5 w-3.5" />
          ) : (
            <Rows2 className="h-3.5 w-3.5" />
          )}
        </button>
      </form>

      <VariablePreviewBar
        tab={activeTab}
        resolvedVariables={resolvedVariables}
        onDefineVariable={workspaceId ? (name) => setDefineVarName(name) : undefined}
      />

      {curlBanner && curlBanner.tabId === activeTab.id && (
        <div className="flex items-center justify-between gap-2 border-b border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-200">
          <span>
            Imported from cURL <span className="font-mono text-emerald-300">({curlBanner.summary})</span>
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleUndoCurlImport}
              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25"
            >
              <Undo2 className="h-3 w-3" />
              Undo
            </button>
            <button
              type="button"
              onClick={() => setCurlBanner(null)}
              aria-label="Dismiss cURL import banner"
              className="rounded p-0.5 text-emerald-300 hover:bg-emerald-500/20"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {closedTabNotice && (
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-300">
          <span className="truncate">
            Closed <strong className="font-medium text-slate-100">{closedTabNotice}</strong>
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleReopenClosedTab}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:border-emerald-500/40 hover:bg-slate-700"
            >
              <Undo2 className="h-3 w-3" />
              Reopen (Ctrl+Shift+T)
            </button>
            <button
              type="button"
              onClick={() => setClosedTabNotice(null)}
              aria-label="Dismiss closed tab notice"
              className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {activeTabNotice && (
        <div className="flex items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
          <span>{activeTabNotice}</span>
          <button
            type="button"
            onClick={() => setTabNotices((prev) => ({ ...prev, [activeTab.id]: null }))}
            aria-label="Dismiss request notice"
            className="rounded p-0.5 text-amber-300 hover:bg-amber-500/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {activeSaveError && (
        <div className="flex items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200">
          <span>Save failed: {activeSaveError}</span>
          <button
            type="button"
            onClick={() => setSaveErrors((prev) => ({ ...prev, [activeTab.id]: null }))}
            aria-label="Dismiss save error"
            className="rounded p-0.5 text-rose-300 hover:bg-rose-500/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Resizable Split Pane: Request Editor + Response Viewer */}
      <div
        ref={splitContainerRef}
        style={
          splitDirection === "horizontal"
            ? {
                gridTemplateColumns: `minmax(0, ${safeSplitRatio}fr) 8px minmax(0, ${1 - safeSplitRatio}fr)`,
              }
            : {
                gridTemplateRows: `minmax(0, ${safeSplitRatio}fr) 8px minmax(0, ${1 - safeSplitRatio}fr)`,
              }
        }
        className="grid min-h-0 flex-1 overflow-hidden"
      >
        {/* Request Configuration Pane */}
        <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
          <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-800 bg-slate-900/40 px-3 py-1.5">
            {(
              [
                { id: "params", label: "Params", count: enabledParamsCount },
                {
                  id: "auth",
                  label: "Authorization",
                  dot: activeTab.authType !== "none",
                },
                { id: "headers", label: "Headers", count: enabledHeadersCount },
                { id: "body", label: "Body", dot: activeTab.bodyType !== "none" },
                {
                  id: "tests",
                  label: "Tests",
                  count:
                    (activeTab.assertions?.filter((a) => a.enabled).length ?? 0) +
                    (activeTab.extractors?.filter((e) => e.enabled).length ?? 0),
                },
                { id: "docs", label: "Docs", dot: Boolean(activeTab.description?.trim()) },
                { id: "settings", label: "Settings" },
              ] as { id: RequestEditorTab; label: string; count?: number; dot?: boolean }[]
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setEditorTab(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  editorTab === item.id
                    ? "bg-slate-800 text-emerald-300"
                    : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
                }`}
              >
                {item.label}
                {item.count ? (
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.2 font-mono text-[10px] text-emerald-300">
                    {item.count}
                  </span>
                ) : null}
                {item.dot ? <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> : null}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {editorTab === "params" && (
              <KeyValueEditor
                key={`${activeTab.id}-params`}
                rows={activeTab.queryParams}
                keyPlaceholder="param_name"
                valuePlaceholder="value"
                bulkSeparator="="
                resolvedVariables={resolvedVariables}
                onChange={(queryParams) => updateActiveTab({ queryParams })}
              />
            )}

            {editorTab === "auth" && (
              <AuthPanel
                key={activeTab.id}
                tabId={activeTab.id}
                workspaceId={workspaceId}
                savedRequestId={activeTab.savedRequestId ?? null}
                collectionId={activeTab.collectionId ?? null}
                activeEnvironmentId={activeEnvironmentId}
                authType={activeTab.authType}
                authConfig={activeTab.authConfig}
                onChangeType={(authType) =>
                  updateActiveTab({
                    authType,
                    authConfig: sanitizeAuthConfig(authType, activeTab.authConfig),
                  })
                }
                onChangeConfig={(authConfig) => updateActiveTab({ authConfig })}
                onPatchTabAuthConfig={(targetTabId, patch) => {
                  const target = useRequestStore.getState().tabs.find((t) => t.id === targetTabId)
                    ?? Object.values(useRequestStore.getState().tabsByWorkspace)
                      .flat()
                      .find((t) => t.id === targetTabId);
                  if (target) {
                    updateTab(targetTabId, { authConfig: { ...target.authConfig, ...patch } });
                  }
                }}
                tokenSyncStatus={targetTokenSyncStatus}
                onUnlinkTokenSync={() => excludeTabFromTokenSync(activeTab.id)}
                onRelinkTokenSync={() => includeTabInTokenSync(activeTab.id)}
              />
            )}

            {editorTab === "headers" && (
              <KeyValueEditor
                key={`${activeTab.id}-headers`}
                rows={activeTab.headers}
                keyPlaceholder="Header-Name"
                valuePlaceholder="value"
                bulkSeparator=":"
                resolvedVariables={resolvedVariables}
                onChange={(headers) => updateActiveTab({ headers })}
              />
            )}

            {editorTab === "body" && (
              <div className="flex h-full min-h-0 flex-col">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-3">
                    {BODY_TYPES.map((bt) => (
                      <label
                        key={bt.id}
                        className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300"
                      >
                        <input
                          type="radio"
                          name={`body-type-${activeTab.id}`}
                          checked={activeTab.bodyType === bt.id}
                          onChange={() => updateActiveTab({ bodyType: bt.id })}
                          className="accent-emerald-500"
                        />
                        {bt.label}
                      </label>
                    ))}
                  </div>

                  {activeTab.bodyType === "json" && (
                    <button
                      type="button"
                      onClick={handleBeautifyJson}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-slate-800"
                    >
                      <Sparkles className="h-3 w-3" />
                      Format JSON
                    </button>
                  )}

                  {activeTab.bodyType === "raw" && (
                    <select
                      value={activeTab.bodyRawContentType}
                      onChange={(e) => updateActiveTab({ bodyRawContentType: e.target.value })}
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-300 focus:border-emerald-500 focus:outline-none"
                    >
                      <option value="text/plain">text/plain</option>
                      <option value="application/xml">application/xml</option>
                      <option value="text/html">text/html</option>
                      <option value="application/javascript">application/javascript</option>
                    </select>
                  )}
                </div>

                <div className="min-h-0 flex-1">
                  {activeTab.bodyType === "none" && (
                    <div className="p-4 text-xs text-slate-500">
                      This request does not include a body.
                    </div>
                  )}

                  {activeTab.bodyType === "json" && (
                    <div className="h-full p-2.5">
                      <CodeEditor
                        value={activeTab.bodyRaw}
                        language="json"
                        height="100%"
                        placeholder='{"key": "value"}'
                        onChange={(bodyRaw) => updateActiveTab({ bodyRaw })}
                      />
                    </div>
                  )}

                  {activeTab.bodyType === "raw" && (
                    <div className="h-full p-2.5">
                      <CodeEditor
                        value={activeTab.bodyRaw}
                        language={
                          activeTab.bodyRawContentType.includes("xml")
                            ? "xml"
                            : activeTab.bodyRawContentType.includes("html")
                              ? "html"
                              : "text"
                        }
                        height="100%"
                        placeholder="Raw request payload..."
                        onChange={(bodyRaw) => updateActiveTab({ bodyRaw })}
                      />
                    </div>
                  )}

                  {(activeTab.bodyType === "form_data" ||
                    activeTab.bodyType === "urlencoded") && (
                    <KeyValueEditor
                      key={`${activeTab.id}-bodyform-${activeTab.bodyType}`}
                      rows={activeTab.bodyForm}
                      keyPlaceholder="field_name"
                      valuePlaceholder="value"
                      bulkSeparator="="
                      allowFileType={activeTab.bodyType === "form_data"}
                      onFileError={(msg) =>
                        setTabErrors((prev) => ({ ...prev, [activeTab.id]: msg }))
                      }
                      resolvedVariables={resolvedVariables}
                      onChange={(bodyForm) => updateActiveTab({ bodyForm })}
                    />
                  )}

                  {activeTab.bodyType === "binary" && (
                    <div className="p-4">
                      <div
                        onDragOver={(e: DragEvent<HTMLDivElement>) => {
                          e.preventDefault();
                        }}
                        onDrop={(e: DragEvent<HTMLDivElement>) => {
                          e.preventDefault();
                          const droppedFile = e.dataTransfer.files?.[0];
                          if (!droppedFile) return;
                          const targetTabId = activeTab.id;
                          setTabErrors((prev) => ({ ...prev, [targetTabId]: null }));
                          void readFileAsAttachment(droppedFile)
                            .then((attachment) => {
                              updateTab(targetTabId, { bodyBinary: attachment });
                            })
                            .catch((err) => {
                              setTabErrors((prev) => ({
                                ...prev,
                                [targetTabId]:
                                  err instanceof Error
                                    ? err.message
                                    : "Failed to read selected file.",
                              }));
                            });
                        }}
                        className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-4"
                      >
                        {activeTab.bodyBinary ? (
                          <div className="flex w-full flex-wrap items-center justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                                <Paperclip className="h-4 w-4" />
                              </div>
                              <div className="min-w-0">
                                <div className="truncate font-mono text-xs font-medium text-slate-100">
                                  {activeTab.bodyBinary.name}
                                </div>
                                <div className="text-[11px] text-slate-400">
                                  {activeTab.bodyBinary.type} ·{" "}
                                  {formatBytes(activeTab.bodyBinary.size)}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-emerald-500/60 hover:text-emerald-200">
                                <FileUp className="h-3.5 w-3.5" />
                                <span>Replace File</span>
                                <input
                                  type="file"
                                  aria-label="Select binary body file"
                                  className="sr-only"
                                  onChange={(e) => {
                                    const picked = e.target.files?.[0];
                                    e.target.value = "";
                                    if (!picked) return;
                                    const targetTabId = activeTab.id;
                                    setTabErrors((prev) => ({ ...prev, [targetTabId]: null }));
                                    void readFileAsAttachment(picked)
                                      .then((attachment) => {
                                        updateTab(targetTabId, { bodyBinary: attachment });
                                      })
                                      .catch((err) => {
                                        setTabErrors((prev) => ({
                                          ...prev,
                                          [targetTabId]:
                                            err instanceof Error
                                              ? err.message
                                              : "Failed to read selected file.",
                                        }));
                                      });
                                  }}
                                />
                              </label>
                              <button
                                type="button"
                                onClick={() => updateActiveTab({ bodyBinary: null })}
                                aria-label="Remove binary file"
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-400 hover:border-rose-500/40 hover:text-rose-300"
                              >
                                <X className="h-3.5 w-3.5" />
                                <span>Remove</span>
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-3">
                            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20">
                              <FileUp className="h-3.5 w-3.5" />
                              <span>Select File</span>
                              <input
                                type="file"
                                aria-label="Select binary body file"
                                className="sr-only"
                                onChange={(e) => {
                                  const picked = e.target.files?.[0];
                                  e.target.value = "";
                                  if (!picked) return;
                                  const targetTabId = activeTab.id;
                                  setTabErrors((prev) => ({ ...prev, [targetTabId]: null }));
                                  void readFileAsAttachment(picked)
                                    .then((attachment) => {
                                      updateTab(targetTabId, { bodyBinary: attachment });
                                    })
                                    .catch((err) => {
                                      setTabErrors((prev) => ({
                                        ...prev,
                                        [targetTabId]:
                                          err instanceof Error
                                            ? err.message
                                            : "Failed to read selected file.",
                                      }));
                                    });
                                }}
                              />
                            </label>
                            <span className="text-xs text-slate-400">
                              or drag and drop a file here (up to {formatBytes(MAX_UPLOAD_FILE_BYTES)})
                            </span>
                          </div>
                        )}
                        <p className="text-[11px] text-slate-500">
                          Sends the selected file directly as the raw request body. Content-Type is
                          set automatically unless overridden in Headers.
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {editorTab === "tests" && (
              <TestsPanel
                assertions={activeTab.assertions ?? []}
                extractors={activeTab.extractors ?? []}
                onChangeAssertions={(assertions) => updateActiveTab({ assertions })}
                onChangeExtractors={(extractors) => updateActiveTab({ extractors })}
              />
            )}

            {editorTab === "docs" && (
              <div className="max-w-2xl space-y-3 p-4 text-xs">
                <div>
                  <label className="mb-1 block text-slate-300">Request Name</label>
                  <input
                    type="text"
                    value={activeTab.title}
                    onChange={(e) => updateActiveTab({ title: e.target.value })}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-slate-300">
                    Description / Markdown Documentation
                  </label>
                  <textarea
                    rows={6}
                    value={activeTab.description ?? ""}
                    onChange={(e) => updateActiveTab({ description: e.target.value })}
                    placeholder="Document purpose, expected parameters, or response notes..."
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 placeholder-slate-600 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>
            )}

            {editorTab === "settings" && (
              <div className="max-w-md space-y-4 p-4 text-xs">
                <div>
                  <label className="mb-1 block text-slate-300">
                    Request Timeout Override (ms)
                  </label>
                  <input
                    type="number"
                    min={1000}
                    max={120000}
                    step={1000}
                    value={activeTab.timeoutMs ?? ""}
                    onChange={(e) =>
                      updateActiveTab({
                        timeoutMs: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                    placeholder="Use workspace default"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                  />
                </div>

                <label className="flex cursor-pointer items-center gap-2.5 text-slate-300">
                  <input
                    type="checkbox"
                    checked={activeTab.followRedirects}
                    onChange={(e) => updateActiveTab({ followRedirects: e.target.checked })}
                    className="h-4 w-4 rounded accent-emerald-500"
                  />
                  Automatically follow HTTP redirects (max 10)
                </label>

                <label className="flex cursor-pointer items-center gap-2.5 text-slate-300">
                  <input
                    type="checkbox"
                    checked={activeTab.verifySsl}
                    onChange={(e) => updateActiveTab({ verifySsl: e.target.checked })}
                    className="h-4 w-4 rounded accent-emerald-500"
                  />
                  Verify SSL/TLS certificates (uncheck for self-signed local certs)
                </label>
              </div>
            )}
          </div>
        </div>

        <ResizeHandle
          orientation={splitDirection === "horizontal" ? "vertical" : "horizontal"}
          ariaLabel="Resize request and response panes"
          onResize={handleSplitResize}
          onReset={() => setSplitRatio(DEFAULT_SPLIT_RATIO)}
        />

        {/* Response Viewer Pane */}
        <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden">
          <ResponsePane
            response={activeTab.response}
            isLoading={isActiveTabPending}
            requestError={activeTabError}
            onCancel={() => handleCancel(activeTab.id)}
            onDefineVariable={workspaceId ? (name) => setDefineVarName(name) : undefined}
            canSaveExample={Boolean(activeTab.savedRequestId)}
            justSavedExample={justSavedExample}
            onSaveExample={() => setExampleModalOpen(true)}
            detectedTokens={detectedTokens}
            appliedTokenMessage={appliedTokenMessage}
            onUseTokenInTabs={() => setTokenModalOpen(true)}
            activeTokenSync={
              activeTabSyncRule
                ? {
                    candidatePath: activeTabSyncRule.candidatePath,
                    prefix: activeTabSyncRule.prefix,
                    scopeLabel: tokenScopeLabel,
                  }
                : null
            }
            onStopTokenSync={() => {
              clearTokenSyncRule(activeCollectionId);
              setAppliedTokenFeedback((prev) => {
                if (!prev[activeTab.id]) return prev;
                const next = { ...prev };
                delete next[activeTab.id];
                return next;
              });
            }}
          />
        </div>
      </div>

      <ApplyTokenModal
        open={tokenModalOpen}
        detectedTokens={detectedTokens}
        otherTabs={eligibleTokenTabs}
        scopeLabel={tokenScopeLabel}
        excludedOtherTabsCount={excludedTokenTabsCount}
        activeSyncRule={activeTabSyncRule}
        otherSourceRule={otherTabSyncRule}
        onClose={() => setTokenModalOpen(false)}
        onApply={(tabIds, token, prefix) => {
          const count = applyTokenToTabs(tabIds, token, {
            prefix,
            sourceCollectionId: activeCollectionId,
          });
          if (count > 0) {
            setAppliedTokenFeedback((prev) => ({
              ...prev,
              [activeTab.id]: {
                response: activeTab.response,
                message: `Token applied to ${count} ${count === 1 ? "tab" : "tabs"}`,
              },
            }));
          }
        }}
        onConfigureSync={(config) => {
          if (!config) {
            clearTokenSyncRule(activeCollectionId);
            return;
          }
          setTokenSyncRule({
            sourceTabId: activeTab.id,
            candidateId: config.candidateId,
            candidatePath: config.candidatePath,
            prefix: config.prefix,
            excludedTabIds: config.excludedTabIds,
            lastToken: config.token,
          });
          if (eligibleTokenTabs.length === 0) {
            setAppliedTokenFeedback((prev) => ({
              ...prev,
              [activeTab.id]: {
                response: activeTab.response,
                message: `Auto-sync saved for ${config.candidatePath} (new tabs will inherit token)`,
              },
            }));
          }
        }}
        onStopSync={() => {
          clearTokenSyncRule(activeCollectionId);
          setAppliedTokenFeedback((prev) => {
            if (!prev[activeTab.id]) return prev;
            const next = { ...prev };
            delete next[activeTab.id];
            return next;
          });
        }}
        onCreateTabWithToken={(token, prefix) => {
          createTab({
            collectionId: activeCollectionId,
            authType: "bearer",
            authConfig: { token, prefix },
          });
        }}
      />

      <SaveRequestModal
        open={saveModalOpen}
        workspaceId={workspaceId}
        collections={collections}
        initialName={activeTab.title}
        initialDescription={activeTab.description ?? ""}
        initialCollectionId={activeTab.collectionId}
        initialFolderId={activeTab.folderId}
        isSubmitting={isSaving}
        onClose={() => setSaveModalOpen(false)}
        onSave={handleSaveNew}
      />

      <TextInputModal
        open={exampleModalOpen}
        title="Save Response Example"
        subtitle="Attach this request and response snapshot to API documentation (sensitive secrets are automatically redacted)."
        label="Example Name"
        placeholder="e.g. 200 OK - Success"
        initialValue={
          activeTab.response?.status_code
            ? `${activeTab.response.status_code} ${activeTab.response.status_text || "Response"}`.trim()
            : "Success Example"
        }
        confirmLabel="Save Example"
        onClose={() => setExampleModalOpen(false)}
        onSubmit={async (name) => {
          if (!activeTab.savedRequestId || !activeTab.response) return;
          const headersMap: Record<string, string> = {};
          for (const h of activeTab.headers) {
            if (h.enabled && h.key.trim()) {
              headersMap[h.key.trim()] = h.value;
            }
          }
          let serializedRequestBody = "";
          if (activeTab.bodyType === "json" || activeTab.bodyType === "raw") {
            serializedRequestBody = activeTab.bodyRaw;
          } else if (activeTab.bodyType === "urlencoded") {
            const usp = new URLSearchParams();
            for (const row of activeTab.bodyForm) {
              if (row.enabled && row.key.trim()) {
                usp.append(row.key.trim(), row.value);
              }
            }
            serializedRequestBody = usp.toString();
          } else if (activeTab.bodyType === "form_data") {
            const enabledForm = activeTab.bodyForm
              .filter((row) => row.enabled && row.key.trim())
              .map(({ key, value }) => ({ key: key.trim(), value }));
            serializedRequestBody = enabledForm.length > 0 ? JSON.stringify(enabledForm, null, 2) : "";
          }
          await createExample.mutateAsync({
            request: activeTab.savedRequestId,
            name,
            request_method: activeTab.response.method || activeTab.method,
            request_url:
              activeTab.response.final_url || activeTab.response.url || activeTab.url,
            request_headers: headersMap,
            request_body: serializedRequestBody,
            response_status: activeTab.response.status_code ?? 200,
            response_headers: activeTab.response.response_headers ?? {},
            response_body: activeTab.response.response_body ?? "",
          });
          setJustSavedExample(true);
          scheduleTimeout(() => setJustSavedExample(false), 1800);
        }}
      />

      <TextInputModal
        open={Boolean(defineVarName)}
        title={defineVarName ? `Define {{${defineVarName}}}` : "Define Variable"}
        subtitle={
          activeEnvironment
            ? `Saves into active environment "${activeEnvironment.name}".`
            : "No environment is active — saves into Workspace Global variables."
        }
        label="Value"
        placeholder="Enter variable value..."
        initialValue=""
        confirmLabel="Save Variable"
        onClose={() => setDefineVarName(null)}
        onSubmit={async (value) => {
          if (!workspaceId || !defineVarName) return;
          if (activeEnvironment) {
            const existing = activeEnvironment.variables.filter(
              (v) => v.key.trim() !== defineVarName
            );
            await syncScopedVariables.mutateAsync({
              workspace_id: workspaceId,
              scope: "environment",
              environment_id: activeEnvironment.id,
              variables: [
                ...existing,
                { key: defineVarName, value, is_secret: false, enabled: true },
              ],
            });
          } else {
            const existing = globalVars.filter((v) => v.key.trim() !== defineVarName);
            await syncScopedVariables.mutateAsync({
              workspace_id: workspaceId,
              scope: "global",
              variables: [
                ...existing,
                { key: defineVarName, value, is_secret: false, enabled: true },
              ],
            });
          }
          setDefineVarName(null);
        }}
      />
    </div>
  );
}
