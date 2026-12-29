import { Eye, EyeOff, KeyRound, Lock, Plus, RefreshCw, Unlink, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { methodTextClass } from "../../lib/format";
import type { DetectedToken } from "../../lib/tokenDetector";
import { isTabExcludedFromRule } from "../../store/useRequestStore";
import type { AuthType, RequestTab, TokenSyncRule } from "../../types/execution";

export interface TokenSyncSelection {
  candidateId: string;
  candidatePath: string;
  prefix: string;
  excludedTabIds: string[];
  token: string;
}

interface ApplyTokenModalProps {
  open: boolean;
  detectedTokens: DetectedToken[];
  otherTabs: RequestTab[];
  scopeLabel?: string;
  excludedOtherTabsCount?: number;
  activeSyncRule?: TokenSyncRule | null;
  otherSourceRule?: TokenSyncRule | null;
  onClose: () => void;
  onApply: (tabIds: string[], token: string, prefix: string) => void;
  onConfigureSync?: (config: TokenSyncSelection | null) => void;
  onStopSync?: () => void;
  onCreateTabWithToken?: (token: string, prefix: string) => void;
}

const AUTH_LABELS: Record<AuthType, string> = {
  none: "No Auth",
  bearer: "Bearer",
  basic: "Basic",
  api_key: "API Key",
  oauth2: "OAuth 2.0",
};

export function ApplyTokenModal({
  open,
  detectedTokens,
  otherTabs,
  scopeLabel,
  excludedOtherTabsCount = 0,
  activeSyncRule = null,
  otherSourceRule = null,
  onClose,
  onApply,
  onConfigureSync,
  onStopSync,
  onCreateTabWithToken,
}: ApplyTokenModalProps) {
  const [selectedCandidateId, setSelectedCandidateId] = useState("");
  const [tokenValue, setTokenValue] = useState("");
  const [prefix, setPrefix] = useState("Bearer");
  const [revealToken, setRevealToken] = useState(false);
  const [selectedTabIds, setSelectedTabIds] = useState<string[]>([]);
  const [rememberAutoSync, setRememberAutoSync] = useState(true);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      const matchedRuleCandidate = activeSyncRule
        ? detectedTokens.find((c) => c.id === activeSyncRule.candidateId)
        : undefined;
      const primary = matchedRuleCandidate ?? detectedTokens[0];
      setSelectedCandidateId(primary?.id ?? "");
      setTokenValue(primary?.token ?? "");
      setPrefix(activeSyncRule?.prefix ?? primary?.prefix ?? "Bearer");
      setRevealToken(false);
      setRememberAutoSync(true);
      if (activeSyncRule) {
        setSelectedTabIds(
          otherTabs.filter((t) => !isTabExcludedFromRule(activeSyncRule, t)).map((t) => t.id)
        );
      } else {
        setSelectedTabIds(otherTabs.map((t) => t.id));
      }
    }
  }, [open, detectedTokens, otherTabs, activeSyncRule]);

  // While open, only prune IDs of tabs that were closed without overwriting user selections/edits
  useEffect(() => {
    if (!open || !wasOpenRef.current) return;
    const validIds = new Set(otherTabs.map((t) => t.id));
    setSelectedTabIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [open, otherTabs]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const allSelected =
    otherTabs.length > 0 && selectedTabIds.length === otherTabs.length;
  const activeCandidate =
    detectedTokens.find((cand) => cand.id === selectedCandidateId) ?? null;
  const canAutoSync = Boolean(
    activeCandidate && tokenValue.trim() === activeCandidate.token
  );
  const uncheckedCount = Math.max(0, otherTabs.length - selectedTabIds.length);

  function handleSelectCandidate(candidate: DetectedToken) {
    setSelectedCandidateId(candidate.id);
    setTokenValue(candidate.token);
    setPrefix(candidate.prefix);
  }

  function handleToggleAll() {
    if (allSelected) {
      setSelectedTabIds([]);
    } else {
      setSelectedTabIds(otherTabs.map((t) => t.id));
    }
  }

  function handleToggleTab(tabId: string) {
    setSelectedTabIds((prev) =>
      prev.includes(tabId) ? prev.filter((id) => id !== tabId) : [...prev, tabId]
    );
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanToken = tokenValue.trim();
    const cleanPrefix = prefix.trim() || "Bearer";
    if (!cleanToken) return;

    if (otherTabs.length > 0) {
      if (selectedTabIds.length === 0) return;
      onApply(selectedTabIds, cleanToken, cleanPrefix);
    }

    if (onConfigureSync) {
      if (rememberAutoSync && canAutoSync && activeCandidate) {
        const excludedTabIds = otherTabs
          .filter((t) => !selectedTabIds.includes(t.id))
          .map((t) => t.id);
        onConfigureSync({
          candidateId: activeCandidate.id,
          candidatePath: activeCandidate.path,
          prefix: cleanPrefix,
          excludedTabIds,
          token: cleanToken,
        });
      } else if (activeSyncRule && !rememberAutoSync) {
        onConfigureSync(null);
      }
    }

    onClose();
  }

  function handleCreateNewTab() {
    const cleanToken = tokenValue.trim();
    const cleanPrefix = prefix.trim() || "Bearer";
    if (!cleanToken || !onCreateTabWithToken) return;
    if (onConfigureSync && rememberAutoSync && canAutoSync && activeCandidate) {
      onConfigureSync({
        candidateId: activeCandidate.id,
        candidatePath: activeCandidate.path,
        prefix: cleanPrefix,
        excludedTabIds: [],
        token: cleanToken,
      });
    }
    onCreateTabWithToken(cleanToken, cleanPrefix);
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="apply-token-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-xl border border-slate-800 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
              <KeyRound className="h-3.5 w-3.5" />
            </div>
            <div>
              <h2 id="apply-token-modal-title" className="text-sm font-semibold text-slate-100">
                Use Auth Token in Other Tabs
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Choose the token and tabs to update. Nothing changes until you approve.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {/* Detected Token Candidates */}
            {detectedTokens.length > 1 && (
              <div>
                <div className="mb-1.5 text-xs font-medium text-slate-300">
                  Detected Tokens ({detectedTokens.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {detectedTokens.map((cand) => {
                    const active = cand.id === selectedCandidateId;
                    return (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() => handleSelectCandidate(cand)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                          active
                            ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                            : "border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-600"
                        }`}
                      >
                        <span>{cand.path}</span>
                        {cand.isJwt && (
                          <span className="rounded bg-slate-800 px-1 py-0.2 text-[9px] text-slate-400">
                            JWT
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Token & Prefix Inputs */}
            <div className="grid gap-3 sm:grid-cols-[1fr_110px]">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label
                    htmlFor="apply-token-value"
                    className="text-xs font-medium text-slate-300"
                  >
                    Token
                    {detectedTokens.length === 1 && (
                      <span className="ml-1.5 font-mono text-[11px] font-normal text-emerald-300">
                        ({detectedTokens[0].path})
                      </span>
                    )}
                  </label>
                  <button
                    type="button"
                    onClick={() => setRevealToken((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
                  >
                    {revealToken ? (
                      <EyeOff className="h-3 w-3" />
                    ) : (
                      <Eye className="h-3 w-3" />
                    )}
                    {revealToken ? "Hide" : "Show"}
                  </button>
                </div>
                <input
                  id="apply-token-value"
                  type={revealToken ? "text" : "password"}
                  value={tokenValue}
                  onChange={(e) => setTokenValue(e.target.value)}
                  placeholder="Token value"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="apply-token-prefix"
                  className="mb-1 block text-xs font-medium text-slate-300"
                >
                  Prefix
                </label>
                <input
                  id="apply-token-prefix"
                  type="text"
                  value={prefix}
                  onChange={(e) => setPrefix(e.target.value)}
                  placeholder="Bearer"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>

            {/* Target Tabs Checklist */}
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-slate-300">
                    Target Tabs{" "}
                    <span className="font-mono text-[11px] text-slate-500">
                      ({selectedTabIds.length}/{otherTabs.length})
                    </span>
                  </span>
                  {scopeLabel && (
                    <span className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                      <Lock className="h-2.5 w-2.5 text-emerald-400" />
                      {scopeLabel}
                    </span>
                  )}
                </div>
                {otherTabs.length > 0 && (
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs text-emerald-300 hover:text-emerald-200">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={handleToggleAll}
                      className="h-3.5 w-3.5 rounded accent-emerald-500"
                    />
                    Select all other tabs
                  </label>
                )}
              </div>

              {otherTabs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/50 p-4 text-center">
                  <p className="text-xs text-slate-400">
                    {scopeLabel
                      ? `No other open tabs match this scope (${scopeLabel}).`
                      : "No other request tabs are currently open in this scope."}
                  </p>
                  {excludedOtherTabsCount > 0 && (
                    <p className="mt-1 text-[11px] text-slate-500">
                      {excludedOtherTabsCount}{" "}
                      {excludedOtherTabsCount === 1 ? "tab" : "tabs"} from other collections{" "}
                      {excludedOtherTabsCount === 1 ? "is" : "are"} excluded to keep tokens
                      collection-strict.
                    </p>
                  )}
                  {onCreateTabWithToken && (
                    <button
                      type="button"
                      onClick={handleCreateNewTab}
                      disabled={!tokenValue.trim()}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Open New Tab with Token
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <div className="max-h-56 divide-y divide-slate-800/80 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950/60">
                    {otherTabs.map((tab) => {
                      const checked = selectedTabIds.includes(tab.id);
                      const hasManualAuthHeader = tab.headers.some(
                        (h) => h.enabled && h.key.trim().toLowerCase() === "authorization"
                      );
                      return (
                        <label
                          key={tab.id}
                          className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-xs transition-colors ${
                            checked ? "bg-emerald-500/5" : "hover:bg-slate-900/60"
                          }`}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => handleToggleTab(tab.id)}
                              className="h-3.5 w-3.5 shrink-0 rounded accent-emerald-500"
                            />
                            <span
                              className={`w-11 shrink-0 font-mono text-[10px] font-bold ${methodTextClass(
                                tab.method
                              )}`}
                            >
                              {tab.method}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium text-slate-200">
                                {tab.title}
                              </div>
                              <div className="truncate font-mono text-[11px] text-slate-500">
                                {tab.url.trim() || "No URL"}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {hasManualAuthHeader && (
                              <span
                                title="An enabled manual Authorization header on this tab will be disabled so the new token takes effect"
                                className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300"
                              >
                                Header Auth
                              </span>
                            )}
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                              {AUTH_LABELS[tab.authType]}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                  {excludedOtherTabsCount > 0 && (
                    <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                      <Lock className="h-3 w-3 shrink-0 text-slate-500" />
                      {excludedOtherTabsCount}{" "}
                      {excludedOtherTabsCount === 1 ? "tab" : "tabs"} from other collections{" "}
                      {excludedOtherTabsCount === 1 ? "is" : "are"} excluded (collection-strict).
                    </p>
                  )}
                </>
              )}
            </div>

            {/* Collection-Wide Auto-Sync Option */}
            {onConfigureSync && (
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                <label
                  className={`flex items-start gap-2.5 text-xs ${
                    canAutoSync ? "cursor-pointer text-slate-200" : "cursor-not-allowed text-slate-500"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={canAutoSync && rememberAutoSync}
                    disabled={!canAutoSync}
                    onChange={(e) => setRememberAutoSync(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded accent-emerald-500"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 font-medium">
                      <RefreshCw className="h-3 w-3 shrink-0 text-emerald-400" />
                      <span>Remember &amp; auto-sync future tokens to all tabs in this scope</span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                      {!canAutoSync
                        ? "Manual token edits cannot be auto-synced because they are not extracted from the response."
                        : rememberAutoSync
                          ? uncheckedCount > 0
                            ? `New tokens from ${activeCandidate?.path} will automatically update all open and newly opened tabs in this scope except ${uncheckedCount} unchecked ${uncheckedCount === 1 ? "tab" : "tabs"}.`
                            : `New tokens from ${activeCandidate?.path} will automatically update all open and newly opened tabs in this scope.`
                          : activeSyncRule
                            ? "Unchecking this will stop automatic token updates for this scope."
                            : "Apply this token once without saving an automatic sync rule."}
                    </p>
                    {canAutoSync && rememberAutoSync && otherSourceRule && (
                      <p className="mt-1.5 text-[11px] text-amber-300">
                        This will replace &ldquo;{otherSourceRule.sourceTabTitle}&rdquo; as the
                        auto-sync source for this scope.
                      </p>
                    )}
                  </div>
                </label>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between gap-2 border-t border-slate-800 px-5 py-3.5">
            <div>
              {activeSyncRule && onStopSync && (
                <button
                  type="button"
                  onClick={() => {
                    onStopSync();
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                >
                  <Unlink className="h-3 w-3" />
                  Stop auto-sync
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              {otherTabs.length > 0 ? (
                <button
                  type="submit"
                  disabled={selectedTabIds.length === 0 || !tokenValue.trim()}
                  className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  Apply to {selectedTabIds.length}{" "}
                  {selectedTabIds.length === 1 ? "Tab" : "Tabs"}
                </button>
              ) : (
                onConfigureSync &&
                rememberAutoSync &&
                canAutoSync && (
                  <button
                    type="submit"
                    disabled={!tokenValue.trim()}
                    className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                  >
                    Save Auto-Sync
                  </button>
                )
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
