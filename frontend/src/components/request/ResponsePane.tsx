import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Filter,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  Send,
  Unlink,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import {
  copyToClipboard,
  formatBytes,
  formatDuration,
  statusBadgeClass,
  tryFormatJson,
} from "../../lib/format";
import { evaluateJsonPath } from "../../lib/jsonPathFilter";
import { findTextMatches, stepMatchIndex, type TextSearchMatch } from "../../lib/textSearch";
import { maskTokenPreview, type DetectedToken } from "../../lib/tokenDetector";
import type { ExecutionResponse } from "../../types/execution";
import { CodeEditor } from "./CodeEditor";

export interface ActiveTokenSyncInfo {
  candidatePath: string;
  prefix: string;
  scopeLabel?: string;
}

interface ResponsePaneProps {
  response: ExecutionResponse | null;
  isLoading: boolean;
  requestError: string | null;
  onCancel?: () => void;
  onDefineVariable?: (name: string) => void;
  canSaveExample?: boolean;
  justSavedExample?: boolean;
  onSaveExample?: () => void;
  detectedTokens?: DetectedToken[];
  appliedTokenMessage?: string | null;
  onUseTokenInTabs?: () => void;
  activeTokenSync?: ActiveTokenSyncInfo | null;
  onStopTokenSync?: () => void;
}

type ResponseTab = "body" | "headers" | "tests" | "metrics";

function detectLanguage(contentType: string, isJson: boolean): "json" | "xml" | "html" | "text" {
  const ct = contentType.toLowerCase();
  if (isJson || ct.includes("json")) return "json";
  if (ct.includes("html")) return "html";
  if (ct.includes("xml")) return "xml";
  return "text";
}

function extensionForLanguage(lang: "json" | "xml" | "html" | "text"): string {
  switch (lang) {
    case "json":
      return "json";
    case "html":
      return "html";
    case "xml":
      return "xml";
    default:
      return "txt";
  }
}

export function ResponsePane({
  response,
  isLoading,
  requestError,
  onCancel,
  onDefineVariable,
  canSaveExample = false,
  justSavedExample = false,
  onSaveExample,
  detectedTokens = [],
  appliedTokenMessage = null,
  onUseTokenInTabs,
  activeTokenSync = null,
  onStopTokenSync,
}: ResponsePaneProps) {
  const [activeTab, setActiveTab] = useState<ResponseTab>("body");
  const [prettyMode, setPrettyMode] = useState(true);
  const [copied, setCopied] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterLinesOnly, setFilterLinesOnly] = useState(false);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [scrollTrigger, setScrollTrigger] = useState(0);
  const [jsonPathQuery, setJsonPathQuery] = useState("");
  const [dismissedForResponse, setDismissedForResponse] = useState<ExecutionResponse | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const activeRawMatchRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [response, jsonPathQuery]);

  const formattedBody = useMemo(() => {
    if (!response?.response_body) return "";
    if (prettyMode && response.is_json) {
      return tryFormatJson(response.response_body).formatted;
    }
    return response.response_body;
  }, [response, prettyMode]);

  const jsonPathResult = useMemo(() => {
    if (!response?.is_json || !jsonPathQuery.trim()) return null;
    return evaluateJsonPath(response.response_body, jsonPathQuery);
  }, [response, jsonPathQuery]);

  const { effectiveBody, searchMatches } = useMemo(() => {
    const hasJsonPath = Boolean(jsonPathResult && !jsonPathResult.error);
    if (hasJsonPath && !jsonPathResult!.matched) {
      return { effectiveBody: "// No JSONPath matches", searchMatches: [] as TextSearchMatch[] };
    }

    const base = hasJsonPath ? jsonPathResult!.formatted : formattedBody;
    const q = searchQuery.trim().toLowerCase();

    if (!q) {
      return { effectiveBody: base, searchMatches: [] as TextSearchMatch[] };
    }

    if (filterLinesOnly) {
      const matchingLines = base.split("\n").filter((line) => line.toLowerCase().includes(q));
      if (matchingLines.length === 0) {
        return { effectiveBody: "// No matching lines", searchMatches: [] as TextSearchMatch[] };
      }
      const filteredBody = matchingLines.join("\n");
      return {
        effectiveBody: filteredBody,
        searchMatches: findTextMatches(filteredBody, searchQuery),
      };
    }

    return {
      effectiveBody: base,
      searchMatches: findTextMatches(base, searchQuery),
    };
  }, [formattedBody, jsonPathResult, searchQuery, filterLinesOnly]);

  const searchMatchCount = searchMatches.length;
  const safeActiveMatchIndex =
    searchMatchCount > 0 ? Math.min(Math.max(activeMatchIndex, 0), searchMatchCount - 1) : -1;

  function handleStepMatch(delta: 1 | -1) {
    if (searchMatchCount === 0) return;
    setActiveMatchIndex((prev) => stepMatchIndex(prev, searchMatchCount, delta));
    setScrollTrigger((n) => n + 1);
  }

  function handleClearSearch() {
    setSearchQuery("");
    setFilterLinesOnly(false);
    setActiveMatchIndex(0);
  }

  const rawBodyNodes = useMemo<ReactNode>(() => {
    if (prettyMode || searchMatches.length === 0) return effectiveBody;

    const maxWindowHalf = 1000;
    const total = searchMatches.length;
    const anchor = safeActiveMatchIndex >= 0 ? safeActiveMatchIndex : 0;
    const startIdx = total <= maxWindowHalf * 2 ? 0 : Math.max(0, anchor - maxWindowHalf);
    const endIdx = total <= maxWindowHalf * 2 ? total : Math.min(total, anchor + maxWindowHalf);

    const nodes: ReactNode[] = [];
    let cursor = 0;

    for (let i = startIdx; i < endIdx; i += 1) {
      const match = searchMatches[i];
      if (match.from > cursor) {
        nodes.push(effectiveBody.slice(cursor, match.from));
      }
      const isActive = i === safeActiveMatchIndex;
      nodes.push(
        <mark
          key={`${i}-${match.from}`}
          ref={isActive ? activeRawMatchRef : undefined}
          data-search-match={isActive ? "active" : "match"}
          className={isActive ? "koda-raw-search-match-active" : "koda-raw-search-match"}
        >
          {effectiveBody.slice(match.from, match.to)}
        </mark>
      );
      cursor = match.to;
    }

    if (cursor < effectiveBody.length) {
      nodes.push(effectiveBody.slice(cursor));
    }

    return nodes;
  }, [prettyMode, effectiveBody, searchMatches, safeActiveMatchIndex]);

  useEffect(() => {
    if (prettyMode || activeTab !== "body" || safeActiveMatchIndex < 0) return;
    activeRawMatchRef.current?.scrollIntoView?.({ block: "center", inline: "nearest" });
  }, [prettyMode, activeTab, safeActiveMatchIndex, scrollTrigger, effectiveBody]);

  async function handleCopyBody() {
    if (!response) return;
    const ok = await copyToClipboard(effectiveBody || response.response_body);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
    }
  }

  function handleDownloadBody() {
    if (!response) return;
    const lang = detectLanguage(response.response_content_type, response.is_json);
    const ext = extensionForLanguage(lang);
    const content = effectiveBody || response.response_body;
    const blob = new Blob([content], {
      type: response.response_content_type || "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `response.${ext}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  if (isLoading) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-slate-950/60 p-6 text-slate-400">
        <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
        <p className="text-xs">Sending request...</p>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
          >
            Cancel Request
          </button>
        )}
      </div>
    );
  }

  if (requestError) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6">
        <div className="max-w-md rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
          <div className="flex items-center gap-2 font-semibold text-rose-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            Request Validation / Execution Error
          </div>
          <p className="mt-1.5 leading-relaxed">{requestError}</p>
        </div>
      </div>
    );
  }

  if (!response) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-slate-950/40 p-6 text-center">
        <div className="flex h-10 w-10 items-center justify-center rounded-full border border-slate-800 bg-slate-900 text-slate-500">
          <Send className="h-4 w-4" />
        </div>
        <p className="text-xs font-medium text-slate-400">Enter a URL and hit Send</p>
        <p className="text-[11px] text-slate-600">
          Supports localhost, LAN IPs, and public HTTP/HTTPS endpoints.
        </p>
        {activeTokenSync && (
          <div className="mt-2 inline-flex flex-wrap items-center justify-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-[11px] text-emerald-200">
            <RefreshCw className="h-3 w-3 shrink-0 text-emerald-400" />
            <span>
              Auto-sync active for{" "}
              <code className="rounded bg-slate-950/60 px-1 py-0.5 font-mono text-emerald-300">
                {activeTokenSync.candidatePath}
              </code>
              {activeTokenSync.scopeLabel ? ` (${activeTokenSync.scopeLabel})` : ""}
            </span>
            {onStopTokenSync && (
              <button
                type="button"
                onClick={onStopTokenSync}
                className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-slate-950/60 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/20"
              >
                <Unlink className="h-2.5 w-2.5" />
                Stop
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const headerEntries: [string, string][] =
    response.response_headers_list && response.response_headers_list.length > 0
      ? response.response_headers_list.map((h) => [h.key, h.value])
      : Object.entries(response.response_headers || {});
  const assertionResults = response.assertion_results ?? [];
  const passedTests = assertionResults.filter((r) => r.passed).length;
  const failedTests = assertionResults.length - passedTests;
  const lang = detectLanguage(response.response_content_type, response.is_json);

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950/50">
      {/* Metrics & Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/50 px-3 py-2">
        <div className="flex items-center gap-1">
          {(["body", "headers", "tests", "metrics"] as ResponseTab[]).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                activeTab === tab
                  ? "bg-slate-800 text-emerald-300"
                  : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
              }`}
            >
              {tab === "tests" ? "Test Results" : tab}
              {tab === "headers" && (
                <span className="ml-1.5 rounded bg-slate-950 px-1 py-0.2 font-mono text-[10px] text-slate-400">
                  {headerEntries.length}
                </span>
              )}
              {tab === "tests" && assertionResults.length > 0 && (
                <span
                  className={`ml-1.5 rounded px-1.5 py-0.2 font-mono text-[10px] ${
                    failedTests === 0
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-rose-500/20 text-rose-300"
                  }`}
                >
                  {passedTests}/{assertionResults.length}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
          <span
            className={`rounded border px-2 py-0.5 font-semibold ${statusBadgeClass(
              response.status_code,
              response.is_error
            )}`}
          >
            {response.is_error
              ? "ERROR"
              : `${response.status_code} ${response.status_text}`.trim()}
          </span>
          <span className="text-slate-400">
            Time: <strong className="text-emerald-300">{formatDuration(response.response_time_ms)}</strong>
          </span>
          <span className="text-slate-400">
            Size: <strong className="text-sky-300">{formatBytes(response.response_size_bytes)}</strong>
          </span>
          {detectedTokens.length > 0 &&
            onUseTokenInTabs &&
            dismissedForResponse === response && (
              <button
                type="button"
                onClick={() => {
                  setDismissedForResponse(null);
                  onUseTokenInTabs();
                }}
                className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                title="Use detected auth token in other tabs"
              >
                <KeyRound className="h-3 w-3" />
                Use Token
              </button>
            )}
          {canSaveExample && onSaveExample && !response.is_error && response.status_code && (
            <button
              type="button"
              onClick={onSaveExample}
              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
              title="Save this response as a documentation example"
            >
              {justSavedExample ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <BookmarkPlus className="h-3 w-3" />
              )}
              {justSavedExample ? "Example Saved" : "Save Example"}
            </button>
          )}
          <button
            type="button"
            onClick={handleCopyBody}
            className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:border-slate-700 hover:text-slate-100"
            title="Copy response body"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? "Copied" : "Copy"}
          </button>
          <button
            type="button"
            onClick={handleDownloadBody}
            className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 hover:border-slate-700 hover:text-slate-100"
            title="Download response body"
            aria-label="Download response body"
          >
            <Download className="h-3 w-3" />
            Download
          </button>
        </div>
      </div>

      {/* Opt-in Auth Token Detection & Auto-Sync Banner */}
      {detectedTokens.length > 0 &&
        onUseTokenInTabs &&
        dismissedForResponse !== response && (
          <div className="mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-emerald-200">
              {appliedTokenMessage ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span className="font-medium">{appliedTokenMessage}</span>
                  {activeTokenSync && (
                    <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-slate-950/60 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                      <RefreshCw className="h-2.5 w-2.5" />
                      Auto-sync
                    </span>
                  )}
                </>
              ) : (
                <>
                  <KeyRound className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span className="font-medium">
                    {activeTokenSync ? "Auto-sync active" : "Auth token detected"}
                  </span>
                  <span className="rounded bg-slate-950/60 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300">
                    {activeTokenSync?.candidatePath ?? detectedTokens[0].path}
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {maskTokenPreview(detectedTokens[0].token)}
                  </span>
                  {detectedTokens.length > 1 && (
                    <span className="rounded bg-slate-950/50 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                      +{detectedTokens.length - 1} more
                    </span>
                  )}
                </>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={onUseTokenInTabs}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-emerald-400"
              >
                <KeyRound className="h-3 w-3" />
                {activeTokenSync
                  ? "Manage sync…"
                  : appliedTokenMessage
                    ? "Apply to other tabs…"
                    : "Use in other tabs…"}
              </button>
              {activeTokenSync && onStopTokenSync && (
                <button
                  type="button"
                  onClick={onStopTokenSync}
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-slate-950/60 px-2 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20"
                >
                  <Unlink className="h-3 w-3" />
                  Stop auto-sync
                </button>
              )}
              <button
                type="button"
                onClick={() => setDismissedForResponse(response)}
                aria-label="Dismiss token suggestion"
                title="Dismiss"
                className="rounded p-1 text-emerald-300/70 hover:bg-emerald-500/20 hover:text-emerald-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

      {/* Active Auto-Sync Notice when response does not contain a matching token */}
      {detectedTokens.length === 0 &&
        activeTokenSync &&
        dismissedForResponse !== response && (
          <div className="mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs text-slate-300">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <RefreshCw className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span>
                Auto-sync active for{" "}
                <code className="rounded bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300">
                  {activeTokenSync.candidatePath}
                </code>{" "}
                <span className="text-slate-500">(not found in this response)</span>
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {onStopTokenSync && (
                <button
                  type="button"
                  onClick={onStopTokenSync}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-300 hover:border-rose-500/40 hover:text-rose-300"
                >
                  <Unlink className="h-3 w-3" />
                  Stop auto-sync
                </button>
              )}
              <button
                type="button"
                onClick={() => setDismissedForResponse(response)}
                aria-label="Dismiss auto-sync notice"
                title="Dismiss"
                className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-300"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

      {/* Unresolved Variable Warning */}
      {response.unresolved_variables && response.unresolved_variables.length > 0 && (
        <div className="mx-3 mt-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
          <span>Unresolved variables:</span>
          {response.unresolved_variables.map((v) =>
            onDefineVariable ? (
              <button
                key={v}
                type="button"
                onClick={() => onDefineVariable(v)}
                title={`Click to define {{${v}}}`}
                className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.2 font-mono text-[10px] text-amber-200 hover:bg-amber-500/25"
              >
                {`{{${v}}}`}
              </button>
            ) : (
              <span key={v} className="font-mono text-amber-300">
                {`{{${v}}}`}
              </span>
            )
          )}
        </div>
      )}

      {/* Network Error Notice */}
      {response.is_error && (
        <div className="m-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          <strong className="text-rose-300">Connection Error: </strong>
          {response.error_message}
        </div>
      )}

      {/* Body Tab */}
      {activeTab === "body" && !response.is_error && (
        <div
          className="flex min-h-0 flex-1 flex-col p-3"
          onKeyDownCapture={(e) => {
            if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
              e.preventDefault();
              searchInputRef.current?.focus();
              searchInputRef.current?.select();
            }
          }}
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900 p-0.5">
                <button
                  type="button"
                  onClick={() => setPrettyMode(true)}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                    prettyMode ? "bg-slate-800 text-slate-100" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Pretty
                </button>
                <button
                  type="button"
                  onClick={() => setPrettyMode(false)}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                    !prettyMode ? "bg-slate-800 text-slate-100" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Raw
                </button>
              </div>

              {/* Search in response */}
              <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900/90 px-2 py-0.5 focus-within:border-emerald-500/60">
                <Search className="h-3 w-3 shrink-0 text-slate-500" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setActiveMatchIndex(0);
                    setScrollTrigger((n) => n + 1);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleStepMatch(e.shiftKey ? -1 : 1);
                    } else if (e.key === "Escape" && searchQuery) {
                      e.preventDefault();
                      handleClearSearch();
                    }
                  }}
                  placeholder="Find in body…"
                  aria-label="Find in response body"
                  className="w-28 bg-transparent font-mono text-[11px] text-slate-200 placeholder-slate-500 focus:outline-none sm:w-36"
                />
                {searchQuery && (
                  <>
                    <span
                      className={`select-none font-mono text-[10px] ${
                        searchMatchCount > 0 ? "text-slate-300" : "text-rose-400"
                      }`}
                      title={`${searchMatchCount} text ${searchMatchCount === 1 ? "match" : "matches"}`}
                      aria-live="polite"
                    >
                      {searchMatchCount > 0
                        ? `${safeActiveMatchIndex + 1}/${searchMatchCount}`
                        : "0/0"}
                    </span>
                    <div className="flex items-center border-l border-slate-800 pl-1">
                      <button
                        type="button"
                        onClick={() => handleStepMatch(-1)}
                        disabled={searchMatchCount === 0}
                        title="Previous match (Shift+Enter)"
                        aria-label="Previous match"
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-400"
                      >
                        <ChevronUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStepMatch(1)}
                        disabled={searchMatchCount === 0}
                        title="Next match (Enter)"
                        aria-label="Next match"
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-slate-400"
                      >
                        <ChevronDown className="h-3 w-3" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setFilterLinesOnly((v) => !v)}
                      title="Show only matching lines"
                      className={`rounded px-1 text-[10px] ${
                        filterLinesOnly
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "text-slate-500 hover:text-slate-200"
                      }`}
                    >
                      lines
                    </button>
                    <button
                      type="button"
                      onClick={handleClearSearch}
                      aria-label="Clear search"
                      className="text-slate-500 hover:text-slate-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </>
                )}
              </div>

              {/* JSONPath Filter (JSON responses only) */}
              {response.is_json && (
                <div className="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900/90 px-2 py-0.5 focus-within:border-emerald-500/60">
                  <Filter className="h-3 w-3 shrink-0 text-slate-500" />
                  <input
                    type="text"
                    value={jsonPathQuery}
                    onChange={(e) => setJsonPathQuery(e.target.value)}
                    placeholder="JSONPath (e.g. $.items[*].id)"
                    aria-label="Filter JSON by JSONPath"
                    className="w-36 bg-transparent font-mono text-[11px] text-slate-200 placeholder-slate-500 focus:outline-none sm:w-48"
                  />
                  {jsonPathResult && (
                    <span
                      className={`font-mono text-[10px] ${
                        jsonPathResult.error
                          ? "text-rose-400"
                          : jsonPathResult.matched
                            ? "text-emerald-400"
                            : "text-amber-400"
                      }`}
                      title={jsonPathResult.error || `${jsonPathResult.count} matches`}
                    >
                      {jsonPathResult.error ? "err" : `${jsonPathResult.count}`}
                    </span>
                  )}
                  {jsonPathQuery && (
                    <button
                      type="button"
                      onClick={() => setJsonPathQuery("")}
                      aria-label="Clear JSONPath filter"
                      className="text-slate-500 hover:text-slate-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
            </div>

            <span className="truncate font-mono text-[11px] text-slate-500">
              {response.response_content_type || "unknown content-type"}
            </span>
          </div>

          {response.response_body_truncated && (
            <div className="mb-2 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
              Response body exceeded the configured size limit and was truncated.
            </div>
          )}

          <div className="min-h-0 flex-1">
            {prettyMode ? (
              <CodeEditor
                value={effectiveBody}
                language={lang}
                readOnly
                height="100%"
                searchMatches={searchMatches}
                activeMatchIndex={safeActiveMatchIndex}
                scrollToActiveMatchKey={scrollTrigger}
                disableBuiltInSearch
              />
            ) : (
              <pre className="h-full overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs whitespace-pre-wrap break-all text-slate-200">
                {rawBodyNodes}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* Headers Tab */}
      {activeTab === "headers" && (
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <div className="overflow-hidden rounded-lg border border-slate-800">
            <table className="w-full text-left font-mono text-xs">
              <thead className="border-b border-slate-800 bg-slate-900/80 text-[11px] text-slate-400">
                <tr>
                  <th className="w-1/3 px-3 py-2 font-medium">Header</th>
                  <th className="px-3 py-2 font-medium">Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {headerEntries.map(([key, value], idx) => (
                  <tr key={`${key}-${idx}`} className="hover:bg-slate-900/40">
                    <td className="px-3 py-1.5 font-semibold text-emerald-300/90">{key}</td>
                    <td className="break-all px-3 py-1.5 text-slate-300">{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Test Results Tab */}
      {activeTab === "tests" && (
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {assertionResults.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
              No assertions were evaluated for this request. Add rules in the{" "}
              <span className="font-medium text-slate-300">Tests</span> tab and click Send.
            </div>
          ) : (
            <div className="space-y-2">
              {assertionResults.map((res, idx) => (
                <div
                  key={idx}
                  className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${
                    res.passed
                      ? "border-emerald-500/20 bg-emerald-500/5"
                      : "border-rose-500/30 bg-rose-500/10"
                  }`}
                >
                  <div className="flex items-start gap-2">
                    {res.passed ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                    )}
                    <div>
                      <div className="font-mono text-slate-200">
                        {res.target}
                        {res.property ? `(${res.property})` : ""}{" "}
                        <span className="text-emerald-300">{res.operator}</span> {res.expected}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">{res.message}</div>
                    </div>
                  </div>
                  <div className="shrink-0 font-mono text-[11px] text-slate-400">
                    actual: <span className="text-slate-200">{res.actual}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Metrics Tab */}
      {activeTab === "metrics" && (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              { label: "Final URL", value: response.final_url },
              {
                label: "Status",
                value: response.status_code
                  ? `${response.status_code} ${response.status_text}`
                  : "Network Error",
              },
              { label: "Execution Time", value: formatDuration(response.response_time_ms) },
              { label: "Body Size", value: formatBytes(response.response_size_bytes) },
              { label: "Headers Size", value: formatBytes(response.response_headers_size_bytes) },
              { label: "Redirects Followed", value: String(response.redirect_count) },
              { label: "Content-Type", value: response.response_content_type || "—" },
              { label: "JSON Detected", value: response.is_json ? "Yes" : "No" },
              {
                label: "Variables Resolved",
                value: String(response.resolved_variables_count ?? 0),
              },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-lg border border-slate-800 bg-slate-900/50 p-3"
              >
                <div className="text-[11px] text-slate-500">{item.label}</div>
                <div className="mt-1 break-all font-mono text-xs text-slate-200">{item.value}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
