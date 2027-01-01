import { create } from "zustand";

import type { DetectedToken } from "../lib/tokenDetector";
import type { SavedApiRequest } from "../types/collections";
import type {
  ExecutionResponse,
  HistoryDetailItem,
  KeyValueRow,
  RequestTab,
  TokenSyncRule,
} from "../types/execution";

export const UNSAVED_TOKEN_SCOPE_KEY = "__unsaved__";

export function getTokenScopeKey(collectionId?: string | null): string {
  return collectionId ? `col:${collectionId}` : UNSAVED_TOKEN_SCOPE_KEY;
}

export function isRuleSourceTab(
  rule: TokenSyncRule,
  tab: Pick<RequestTab, "id" | "savedRequestId" | "collectionId">
): boolean {
  if ((tab.collectionId ?? null) !== rule.collectionId) return false;
  if (tab.id === rule.sourceTabId) return true;
  if (rule.sourceSavedRequestId && tab.savedRequestId === rule.sourceSavedRequestId) {
    return true;
  }
  return false;
}

export function isTabExcludedFromRule(
  rule: TokenSyncRule,
  tab: Pick<RequestTab, "id" | "savedRequestId">
): boolean {
  if (rule.excludedTabIds.includes(tab.id)) return true;
  if (tab.savedRequestId && rule.excludedSavedRequestIds.includes(tab.savedRequestId)) {
    return true;
  }
  return false;
}

function applyTokenToTab(tab: RequestTab, cleanToken: string, prefix: string): RequestTab {
  // Disable any enabled manual Authorization header so the applied auth config takes effect
  const hasEnabledAuthHeader = tab.headers.some(
    (h) => h.enabled && h.key.trim().toLowerCase() === "authorization"
  );
  const nextHeaders = hasEnabledAuthHeader
    ? tab.headers.map((h) =>
        h.enabled && h.key.trim().toLowerCase() === "authorization"
          ? { ...h, enabled: false }
          : h
      )
    : tab.headers;

  if (tab.authType === "oauth2") {
    return {
      ...tab,
      headers: nextHeaders,
      authConfig: {
        ...tab.authConfig,
        access_token: cleanToken,
        header_prefix: prefix,
      },
      ...(tab.savedRequestId ? { isDirty: true } : {}),
    };
  }

  return {
    ...tab,
    headers: nextHeaders,
    authType: "bearer",
    authConfig: {
      token: cleanToken,
      prefix,
    },
    ...(tab.savedRequestId ? { isDirty: true } : {}),
  };
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.filter((v) => typeof v === "string" && v.length > 0)));
}

function sanitizeTokenSyncRuleForStorage(rule: TokenSyncRule): Omit<TokenSyncRule, "lastToken"> {
  return {
    collectionId: rule.collectionId ?? null,
    sourceTabId: rule.sourceTabId,
    sourceSavedRequestId: rule.sourceSavedRequestId ?? null,
    sourceTabTitle: rule.sourceTabTitle,
    candidateId: rule.candidateId,
    candidatePath: rule.candidatePath,
    prefix: rule.prefix,
    excludedTabIds: uniqueStrings(rule.excludedTabIds),
    excludedSavedRequestIds: uniqueStrings(rule.excludedSavedRequestIds),
  };
}

function hydratePersistedTokenSyncRule(raw: unknown): TokenSyncRule | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<TokenSyncRule>;
  if (typeof r.sourceTabId !== "string" || !r.sourceTabId) return null;
  if (typeof r.candidateId !== "string" || !r.candidateId) return null;
  const collectionId = typeof r.collectionId === "string" && r.collectionId ? r.collectionId : null;
  return {
    collectionId,
    sourceTabId: r.sourceTabId,
    sourceSavedRequestId:
      typeof r.sourceSavedRequestId === "string" && r.sourceSavedRequestId
        ? r.sourceSavedRequestId
        : null,
    sourceTabTitle: typeof r.sourceTabTitle === "string" ? r.sourceTabTitle : "Source Tab",
    candidateId: r.candidateId,
    candidatePath: typeof r.candidatePath === "string" && r.candidatePath ? r.candidatePath : r.candidateId,
    prefix: typeof r.prefix === "string" && r.prefix.trim() ? r.prefix.trim() : "Bearer",
    excludedTabIds: Array.isArray(r.excludedTabIds) ? uniqueStrings(r.excludedTabIds) : [],
    excludedSavedRequestIds: Array.isArray(r.excludedSavedRequestIds)
      ? uniqueStrings(r.excludedSavedRequestIds)
      : [],
  };
}

function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function createEmptyRow(): KeyValueRow {
  return { id: uid(), key: "", value: "", enabled: true };
}

function deriveTitleFromUrl(url: string): string {
  const clean = url.trim().replace(/^https?:\/\//i, "").slice(0, 28);
  return clean || "Untitled Request";
}

export function createDefaultTab(overrides?: Partial<RequestTab>): RequestTab {
  return {
    id: uid(),
    title: "Untitled Request",
    hasCustomTitle: Boolean(overrides?.title),
    method: "GET",
    url: "",
    queryParams: [createEmptyRow()],
    headers: [createEmptyRow()],
    bodyType: "none",
    bodyRaw: "",
    bodyForm: [createEmptyRow()],
    bodyBinary: null,
    bodyRawContentType: "text/plain",
    authType: "none",
    authConfig: {},
    assertions: [],
    extractors: [],
    timeoutMs: null,
    followRedirects: true,
    verifySsl: true,
    response: null,
    ...overrides,
  };
}

function parseHistoryFormBody(item: HistoryDetailItem): KeyValueRow[] {
  const rows: KeyValueRow[] = [];
  if (item.body_type === "urlencoded" && item.request_body) {
    const params = new URLSearchParams(item.request_body);
    params.forEach((value, key) => {
      if (value !== "[REDACTED]") {
        rows.push({ id: uid(), key, value, enabled: true });
      } else {
        rows.push({ id: uid(), key, value: "", enabled: true });
      }
    });
  } else if (item.body_type === "form_data" && item.request_body) {
    try {
      const parsed = JSON.parse(item.request_body);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (entry && typeof entry === "object" && "key" in entry) {
            const rawEntry = entry as { key?: unknown; value?: unknown; type?: unknown };
            if (rawEntry.type === "file") {
              rows.push({
                id: uid(),
                key: String(rawEntry.key ?? ""),
                value: "",
                enabled: true,
                fieldType: "file",
                file: null,
              });
            } else {
              const val = String(rawEntry.value ?? "");
              rows.push({
                id: uid(),
                key: String(rawEntry.key ?? ""),
                value: val === "[REDACTED]" ? "" : val,
                enabled: true,
              });
            }
          }
        }
      }
    } catch {
      // Ignore malformed stored snapshot
    }
  }
  rows.push(createEmptyRow());
  return rows;
}

const MASKED_PLACEHOLDER = "••••••••";
const AUTH_SECRET_KEYS = ["password", "token", "value", "access_token", "client_secret"] as const;
const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "api-key",
  "x-auth-token",
]);
const TABS_STORAGE_KEY = "koda-request-tabs-v1";
const MAX_PERSISTED_TABS_PER_WS = 20;
const MAX_CLOSED_TABS_PER_WS = 10;
const MAX_PERSISTED_BODY_LEN = 65_536;

function stripMaskedAuthSecrets(cfg: RequestTab["authConfig"]): RequestTab["authConfig"] {
  const next = { ...cfg };
  for (const key of AUTH_SECRET_KEYS) {
    if (next[key] === MASKED_PLACEHOLDER) {
      next[key] = "";
    }
  }
  return next;
}

function stripAllAuthSecrets(cfg: RequestTab["authConfig"]): RequestTab["authConfig"] {
  const next = { ...cfg };
  for (const key of AUTH_SECRET_KEYS) {
    if (next[key] !== undefined && next[key] !== MASKED_PLACEHOLDER) {
      next[key] = "";
    }
  }
  return next;
}

export function isTabBlank(tab: RequestTab): boolean {
  if (tab.savedRequestId) return false;
  if (tab.url.trim()) return false;
  if (tab.bodyRaw.trim()) return false;
  if (tab.bodyBinary) return false;
  if (tab.queryParams.some((r) => r.key.trim() || r.value.trim())) return false;
  if (tab.headers.some((r) => r.key.trim() || r.value.trim())) return false;
  if (tab.bodyForm.some((r) => r.key.trim() || r.value.trim() || r.file)) return false;
  if (tab.authType !== "none") return false;
  return true;
}

function sanitizeTabForStorage(tab: RequestTab): RequestTab {
  const safeHeaders = tab.headers.map((h) =>
    SENSITIVE_HEADER_NAMES.has(h.key.trim().toLowerCase()) ? { ...h, value: "" } : h
  );
  const safeBodyForm = tab.bodyForm.map((row) => {
    if (!row.file) return row;
    const { file: _file, ...rest } = row;
    return rest;
  });
  return {
    ...tab,
    headers: safeHeaders,
    bodyForm: safeBodyForm,
    bodyBinary: null,
    authConfig: stripAllAuthSecrets(tab.authConfig || {}),
    bodyRaw: tab.bodyRaw.length > MAX_PERSISTED_BODY_LEN ? "" : tab.bodyRaw,
    response: null,
  };
}

interface PersistedTabsSnapshot {
  tabsByWorkspace: Record<string, RequestTab[]>;
  activeTabByWorkspace: Record<string, string>;
  tokenSyncRulesByWorkspace?: Record<string, Record<string, Omit<TokenSyncRule, "lastToken">>>;
}

function loadPersistedTabs(): {
  tabsByWorkspace: Record<string, RequestTab[]>;
  activeTabByWorkspace: Record<string, string>;
  tokenSyncRulesByWorkspace: Record<string, Record<string, TokenSyncRule>>;
} {
  if (typeof window === "undefined") {
    return { tabsByWorkspace: {}, activeTabByWorkspace: {}, tokenSyncRulesByWorkspace: {} };
  }
  try {
    const raw = window.localStorage.getItem(TABS_STORAGE_KEY);
    if (!raw) {
      return { tabsByWorkspace: {}, activeTabByWorkspace: {}, tokenSyncRulesByWorkspace: {} };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedTabsSnapshot>;
    if (!parsed || typeof parsed !== "object") {
      return { tabsByWorkspace: {}, activeTabByWorkspace: {}, tokenSyncRulesByWorkspace: {} };
    }
    const tabsByWorkspace: Record<string, RequestTab[]> = {};
    if (parsed.tabsByWorkspace && typeof parsed.tabsByWorkspace === "object") {
      for (const [wsId, wsTabs] of Object.entries(parsed.tabsByWorkspace)) {
        if (!Array.isArray(wsTabs) || wsTabs.length === 0) continue;
        tabsByWorkspace[wsId] = wsTabs.slice(0, MAX_PERSISTED_TABS_PER_WS).map((t) =>
          createDefaultTab({
            ...t,
            response: null,
            authConfig: stripAllAuthSecrets(t?.authConfig || {}),
            queryParams:
              Array.isArray(t?.queryParams) && t.queryParams.length > 0
                ? t.queryParams
                : [createEmptyRow()],
            headers:
              Array.isArray(t?.headers) && t.headers.length > 0
                ? t.headers
                : [createEmptyRow()],
            bodyBinary: null,
            bodyForm:
              Array.isArray(t?.bodyForm) && t.bodyForm.length > 0
                ? t.bodyForm.map((r) => {
                    const { file: _file, ...rest } = r;
                    return rest;
                  })
                : [createEmptyRow()],
          })
        );
      }
    }
    const activeTabByWorkspace =
      parsed.activeTabByWorkspace && typeof parsed.activeTabByWorkspace === "object"
        ? { ...parsed.activeTabByWorkspace }
        : {};
    const tokenSyncRulesByWorkspace: Record<string, Record<string, TokenSyncRule>> = {};
    if (
      parsed.tokenSyncRulesByWorkspace &&
      typeof parsed.tokenSyncRulesByWorkspace === "object"
    ) {
      for (const [wsId, wsRules] of Object.entries(parsed.tokenSyncRulesByWorkspace)) {
        if (!wsRules || typeof wsRules !== "object") continue;
        const hydrated: Record<string, TokenSyncRule> = {};
        for (const rawRule of Object.values(wsRules)) {
          const rule = hydratePersistedTokenSyncRule(rawRule);
          if (rule) {
            hydrated[getTokenScopeKey(rule.collectionId)] = rule;
          }
        }
        if (Object.keys(hydrated).length > 0) {
          tokenSyncRulesByWorkspace[wsId] = hydrated;
        }
      }
    }
    return { tabsByWorkspace, activeTabByWorkspace, tokenSyncRulesByWorkspace };
  } catch {
    return { tabsByWorkspace: {}, activeTabByWorkspace: {}, tokenSyncRulesByWorkspace: {} };
  }
}

function savePersistedTabs(
  state: Pick<
    RequestBuilderState,
    | "currentWorkspaceId"
    | "tabs"
    | "activeTabId"
    | "tabsByWorkspace"
    | "activeTabByWorkspace"
    | "tokenSyncRules"
    | "tokenSyncRulesByWorkspace"
  >
): void {
  if (typeof window === "undefined") return;
  try {
    const allByWs: Record<string, RequestTab[]> = { ...state.tabsByWorkspace };
    const activeByWs: Record<string, string> = { ...state.activeTabByWorkspace };
    const allRulesByWs: Record<string, Record<string, TokenSyncRule>> = {
      ...state.tokenSyncRulesByWorkspace,
    };
    if (state.currentWorkspaceId) {
      allByWs[state.currentWorkspaceId] = state.tabs;
      activeByWs[state.currentWorkspaceId] = state.activeTabId;
      allRulesByWs[state.currentWorkspaceId] = state.tokenSyncRules;
    }
    const sanitizedByWs: Record<string, RequestTab[]> = {};
    for (const [wsId, wsTabs] of Object.entries(allByWs)) {
      if (!Array.isArray(wsTabs) || wsTabs.length === 0) continue;
      // Don't persist a single blank default tab
      if (wsTabs.length === 1 && isTabBlank(wsTabs[0])) continue;
      sanitizedByWs[wsId] = wsTabs.slice(0, MAX_PERSISTED_TABS_PER_WS).map(sanitizeTabForStorage);
    }
    const sanitizedRulesByWs: Record<
      string,
      Record<string, Omit<TokenSyncRule, "lastToken">>
    > = {};
    for (const [wsId, wsRules] of Object.entries(allRulesByWs)) {
      if (!wsRules || typeof wsRules !== "object") continue;
      const entries = Object.entries(wsRules);
      if (entries.length === 0) continue;
      const cleanRules: Record<string, Omit<TokenSyncRule, "lastToken">> = {};
      for (const [scopeKey, rule] of entries) {
        cleanRules[scopeKey] = sanitizeTokenSyncRuleForStorage(rule);
      }
      sanitizedRulesByWs[wsId] = cleanRules;
    }
    const payload: PersistedTabsSnapshot = {
      tabsByWorkspace: sanitizedByWs,
      activeTabByWorkspace: activeByWs,
      tokenSyncRulesByWorkspace: sanitizedRulesByWs,
    };
    window.localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota or restricted-context storage errors.
  }
}

function mapTabsEverywhere(
  state: RequestBuilderState,
  mapper: (tab: RequestTab) => RequestTab
): Pick<RequestBuilderState, "tabs" | "tabsByWorkspace"> {
  const nextTabs = state.tabs.map(mapper);
  const nextByWs: Record<string, RequestTab[]> = {};
  for (const [wsId, wsTabs] of Object.entries(state.tabsByWorkspace)) {
    nextByWs[wsId] = wsId === state.currentWorkspaceId ? nextTabs : wsTabs.map(mapper);
  }
  return { tabs: nextTabs, tabsByWorkspace: nextByWs };
}

function mapRulesEverywhere(
  state: RequestBuilderState,
  mapper: (rules: Record<string, TokenSyncRule>) => Record<string, TokenSyncRule>
): Pick<RequestBuilderState, "tokenSyncRules" | "tokenSyncRulesByWorkspace"> {
  const nextRules = mapper(state.tokenSyncRules);
  const nextByWs: Record<string, Record<string, TokenSyncRule>> = {};
  for (const [wsId, wsRules] of Object.entries(state.tokenSyncRulesByWorkspace)) {
    nextByWs[wsId] =
      wsId === state.currentWorkspaceId ? nextRules : mapper(wsRules);
  }
  if (state.currentWorkspaceId) {
    nextByWs[state.currentWorkspaceId] = nextRules;
  }
  return { tokenSyncRules: nextRules, tokenSyncRulesByWorkspace: nextByWs };
}

function splitUrlAndParamsForHistory(item: HistoryDetailItem): {
  baseUrl: string;
  paramRows: KeyValueRow[];
} {
  let baseUrl = item.url;
  const paramRows: KeyValueRow[] = [];
  let parsedOk = false;

  try {
    const parsed = new URL(item.url);
    parsed.searchParams.forEach((value, key) => {
      paramRows.push({
        id: uid(),
        key,
        value: value === "[REDACTED]" ? "" : value,
        enabled: true,
      });
    });
    parsed.search = "";
    baseUrl = parsed.toString();
    parsedOk = true;
  } catch {
    // Fallback if stored URL cannot be parsed by URL()
    for (const p of item.query_params || []) {
      paramRows.push({
        id: uid(),
        key: p.key,
        value: p.value === "[REDACTED]" ? "" : p.value,
        enabled: p.enabled,
      });
    }
  }

  // Only append disabled params when URL() parsing succeeded (fallback already included them)
  if (parsedOk) {
    for (const p of item.query_params || []) {
      if (!p.enabled && p.key.trim()) {
        paramRows.push({
          id: uid(),
          key: p.key,
          value: p.value === "[REDACTED]" ? "" : p.value,
          enabled: false,
        });
      }
    }
  }

  paramRows.push(createEmptyRow());
  return { baseUrl, paramRows };
}

export interface TokenSyncResponseResult {
  appliedCount: number;
  rule: TokenSyncRule | null;
  matchedCandidate: DetectedToken | null;
}

interface RequestBuilderState {
  currentWorkspaceId: string | null;
  tabsByWorkspace: Record<string, RequestTab[]>;
  activeTabByWorkspace: Record<string, string>;
  closedTabsByWorkspace: Record<string, RequestTab[]>;
  tokenSyncRulesByWorkspace: Record<string, Record<string, TokenSyncRule>>;
  tokenSyncRules: Record<string, TokenSyncRule>;
  tabs: RequestTab[];
  activeTabId: string;
  setWorkspace: (workspaceId: string) => void;
  removeWorkspace: (workspaceId: string) => void;
  createTab: (overrides?: Partial<RequestTab>) => string;
  closeTab: (id: string) => RequestTab | null;
  reopenLastClosedTab: () => RequestTab | null;
  duplicateTab: (id: string) => void;
  setActiveTab: (id: string) => void;
  updateTab: (tabId: string, patch: Partial<RequestTab>) => void;
  updateActiveTab: (patch: Partial<RequestTab>) => void;
  applyTokenToTabs: (
    tabIds: string[],
    token: string,
    options?: { prefix?: string; sourceCollectionId?: string | null }
  ) => number;
  setTokenSyncRule: (input: {
    sourceTabId: string;
    candidateId: string;
    candidatePath: string;
    prefix?: string;
    excludedTabIds?: string[];
    lastToken?: string;
  }) => TokenSyncRule | null;
  clearTokenSyncRule: (collectionId: string | null) => void;
  excludeTabFromTokenSync: (tabId: string) => void;
  includeTabInTokenSync: (tabId: string) => boolean;
  syncTokenFromSourceResponse: (
    sourceTabId: string,
    detectedTokens: DetectedToken[]
  ) => TokenSyncResponseResult;
  setTabResponse: (tabId: string, response: ExecutionResponse | null) => void;
  loadFromHistory: (item: HistoryDetailItem) => void;
  openSavedRequest: (req: SavedApiRequest) => void;
  hydrateSavedTab: (tabId: string, req: SavedApiRequest) => void;
  markTabSaved: (
    tabId: string,
    saved: SavedApiRequest,
    options?: { keepDirty?: boolean }
  ) => void;
  syncRenamedRequest: (savedRequestId: string, name: string) => void;
  syncMovedRequest: (savedRequestId: string, folderId: string | null) => void;
  unlinkDeletedRequest: (savedRequestId: string) => void;
  unlinkDeletedFolder: (folderId: string) => void;
  unlinkDeletedFolders: (folderIds: string[]) => void;
  unlinkDeletedCollection: (collectionId: string) => void;
}

const initialTab = createDefaultTab();
const initialPersisted = loadPersistedTabs();

export const useRequestStore = create<RequestBuilderState>((set, get) => ({
  currentWorkspaceId: null,
  tabsByWorkspace: initialPersisted.tabsByWorkspace,
  activeTabByWorkspace: initialPersisted.activeTabByWorkspace,
  closedTabsByWorkspace: {},
  tokenSyncRulesByWorkspace: initialPersisted.tokenSyncRulesByWorkspace,
  tokenSyncRules: {},
  tabs: [initialTab],
  activeTabId: initialTab.id,

  setWorkspace: (workspaceId) => {
    const state = get();
    if (state.currentWorkspaceId === workspaceId) return;

    const nextTabsByWs = { ...state.tabsByWorkspace };
    const nextActiveByWs = { ...state.activeTabByWorkspace };
    const nextRulesByWs = { ...state.tokenSyncRulesByWorkspace };

    if (state.currentWorkspaceId) {
      nextTabsByWs[state.currentWorkspaceId] = state.tabs;
      nextActiveByWs[state.currentWorkspaceId] = state.activeTabId;
      nextRulesByWs[state.currentWorkspaceId] = state.tokenSyncRules;
    } else {
      if (!nextTabsByWs[workspaceId] || nextTabsByWs[workspaceId].length === 0) {
        // First workspace initialization adopts the initial tab only if target workspace has no saved tabs
        nextTabsByWs[workspaceId] = state.tabs;
        nextActiveByWs[workspaceId] = state.activeTabId;
      }
      if (!nextRulesByWs[workspaceId] && Object.keys(state.tokenSyncRules).length > 0) {
        nextRulesByWs[workspaceId] = state.tokenSyncRules;
      }
    }

    let restoredTabs = nextTabsByWs[workspaceId];
    let restoredActiveId = nextActiveByWs[workspaceId];
    if (!restoredTabs || restoredTabs.length === 0) {
      const fresh = createDefaultTab();
      restoredTabs = [fresh];
      restoredActiveId = fresh.id;
    }

    const validActiveId = restoredTabs.some((t) => t.id === restoredActiveId)
      ? restoredActiveId
      : restoredTabs[0].id;
    const restoredRules = nextRulesByWs[workspaceId] ?? {};

    set({
      currentWorkspaceId: workspaceId,
      tabsByWorkspace: nextTabsByWs,
      activeTabByWorkspace: nextActiveByWs,
      tokenSyncRulesByWorkspace: nextRulesByWs,
      tokenSyncRules: restoredRules,
      tabs: restoredTabs,
      activeTabId: validActiveId,
    });
  },

  removeWorkspace: (workspaceId) =>
    set((state) => {
      const nextTabsByWs = { ...state.tabsByWorkspace };
      const nextActiveByWs = { ...state.activeTabByWorkspace };
      const nextClosedByWs = { ...state.closedTabsByWorkspace };
      const nextRulesByWs = { ...state.tokenSyncRulesByWorkspace };
      delete nextTabsByWs[workspaceId];
      delete nextActiveByWs[workspaceId];
      delete nextClosedByWs[workspaceId];
      delete nextRulesByWs[workspaceId];
      if (state.currentWorkspaceId === workspaceId) {
        const fresh = createDefaultTab();
        return {
          currentWorkspaceId: null,
          tabsByWorkspace: nextTabsByWs,
          activeTabByWorkspace: nextActiveByWs,
          closedTabsByWorkspace: nextClosedByWs,
          tokenSyncRulesByWorkspace: nextRulesByWs,
          tokenSyncRules: {},
          tabs: [fresh],
          activeTabId: fresh.id,
        };
      }
      return {
        tabsByWorkspace: nextTabsByWs,
        activeTabByWorkspace: nextActiveByWs,
        closedTabsByWorkspace: nextClosedByWs,
        tokenSyncRulesByWorkspace: nextRulesByWs,
      };
    }),

  createTab: (overrides) => {
    let next = createDefaultTab(overrides);
    const shouldInheritSessionToken =
      overrides?.authType === undefined && overrides?.authConfig === undefined;

    if (shouldInheritSessionToken) {
      const scopeKey = getTokenScopeKey(next.collectionId ?? null);
      const rule = get().tokenSyncRules[scopeKey];
      if (
        rule?.lastToken &&
        !isRuleSourceTab(rule, next) &&
        !isTabExcludedFromRule(rule, next)
      ) {
        next = applyTokenToTab(next, rule.lastToken, rule.prefix);
      }
    }

    set((state) => ({
      tabs: [...state.tabs, next],
      activeTabId: next.id,
    }));
    return next.id;
  },

  closeTab: (id) => {
    const {
      tabs,
      activeTabId,
      currentWorkspaceId,
      closedTabsByWorkspace,
      tokenSyncRules,
      tokenSyncRulesByWorkspace,
    } = get();
    const target = tabs.find((t) => t.id === id) ?? null;
    const wsKey = currentWorkspaceId ?? "__default__";

    const nextClosedByWs = { ...closedTabsByWorkspace };
    if (target && !isTabBlank(target)) {
      const prevStack = nextClosedByWs[wsKey] ?? [];
      nextClosedByWs[wsKey] = [target, ...prevStack].slice(0, MAX_CLOSED_TABS_PER_WS);
    }

    let nextRules = tokenSyncRules;
    let nextRulesByWs = tokenSyncRulesByWorkspace;
    if (target) {
      const scopeKey = getTokenScopeKey(target.collectionId ?? null);
      const rule = tokenSyncRules[scopeKey];
      if (rule) {
        if (isRuleSourceTab(rule, target) && !target.savedRequestId) {
          // Unsaved source tab was closed; clear its unsaved-scope rule so no ghost rule remains
          const updatedRules = { ...tokenSyncRules };
          delete updatedRules[scopeKey];
          nextRules = updatedRules;
          if (currentWorkspaceId) {
            nextRulesByWs = { ...tokenSyncRulesByWorkspace, [currentWorkspaceId]: updatedRules };
          }
        } else if (rule.excludedTabIds.includes(target.id)) {
          const updatedRule: TokenSyncRule = {
            ...rule,
            excludedTabIds: rule.excludedTabIds.filter((tid) => tid !== target.id),
            excludedSavedRequestIds: target.savedRequestId
              ? uniqueStrings([...rule.excludedSavedRequestIds, target.savedRequestId])
              : rule.excludedSavedRequestIds,
          };
          const updatedRules = { ...tokenSyncRules, [scopeKey]: updatedRule };
          nextRules = updatedRules;
          if (currentWorkspaceId) {
            nextRulesByWs = { ...tokenSyncRulesByWorkspace, [currentWorkspaceId]: updatedRules };
          }
        }
      }
    }

    if (tabs.length === 1) {
      const fresh = createDefaultTab();
      set({
        tabs: [fresh],
        activeTabId: fresh.id,
        closedTabsByWorkspace: nextClosedByWs,
        tokenSyncRules: nextRules,
        tokenSyncRulesByWorkspace: nextRulesByWs,
      });
      return target && !isTabBlank(target) ? target : null;
    }
    const idx = tabs.findIndex((t) => t.id === id);
    const remaining = tabs.filter((t) => t.id !== id);
    const nextActive =
      activeTabId === id ? remaining[Math.max(0, idx - 1)].id : activeTabId;
    set({
      tabs: remaining,
      activeTabId: nextActive,
      closedTabsByWorkspace: nextClosedByWs,
      tokenSyncRules: nextRules,
      tokenSyncRulesByWorkspace: nextRulesByWs,
    });
    return target && !isTabBlank(target) ? target : null;
  },

  reopenLastClosedTab: () => {
    const {
      tabs,
      currentWorkspaceId,
      closedTabsByWorkspace,
      tokenSyncRules,
      tokenSyncRulesByWorkspace,
    } = get();
    const wsKey = currentWorkspaceId ?? "__default__";
    const stack = closedTabsByWorkspace[wsKey] ?? [];
    if (stack.length === 0) return null;

    const [rawRestored, ...rest] = stack;
    // If a saved request tab is already open again, just focus it
    if (rawRestored.savedRequestId) {
      const existing = tabs.find((t) => t.savedRequestId === rawRestored.savedRequestId);
      if (existing) {
        set({
          activeTabId: existing.id,
          closedTabsByWorkspace: { ...closedTabsByWorkspace, [wsKey]: rest },
        });
        return existing;
      }
    }

    let restored = rawRestored;
    let nextRules = tokenSyncRules;
    let nextRulesByWs = tokenSyncRulesByWorkspace;
    const scopeKey = getTokenScopeKey(restored.collectionId ?? null);
    const rule = tokenSyncRules[scopeKey];
    if (rule) {
      if (isRuleSourceTab(rule, restored)) {
        const updatedRule: TokenSyncRule = {
          ...rule,
          sourceTabId: restored.id,
          sourceTabTitle: restored.title,
        };
        nextRules = { ...tokenSyncRules, [scopeKey]: updatedRule };
        if (currentWorkspaceId) {
          nextRulesByWs = { ...tokenSyncRulesByWorkspace, [currentWorkspaceId]: nextRules };
        }
      } else if (rule.lastToken && !isTabExcludedFromRule(rule, restored)) {
        restored = applyTokenToTab(restored, rule.lastToken, rule.prefix);
      }
    }

    // Replace a single blank default tab instead of leaving an empty orphan behind
    const nextTabs =
      tabs.length === 1 && isTabBlank(tabs[0]) ? [restored] : [...tabs, restored];
    set({
      tabs: nextTabs,
      activeTabId: restored.id,
      closedTabsByWorkspace: { ...closedTabsByWorkspace, [wsKey]: rest },
      tokenSyncRules: nextRules,
      tokenSyncRulesByWorkspace: nextRulesByWs,
    });
    return restored;
  },

  duplicateTab: (id) => {
    const source = get().tabs.find((t) => t.id === id);
    if (!source) return;
    const copy: RequestTab = {
      ...source,
      id: uid(),
      savedRequestId: null,
      title: `${source.title} (copy)`,
      hasCustomTitle: true,
      isDirty: true,
      queryParams: source.queryParams.map((r) => ({ ...r, id: uid() })),
      headers: source.headers.map((r) => ({ ...r, id: uid() })),
      bodyForm: source.bodyForm.map((r) => ({ ...r, id: uid() })),
      authConfig: stripMaskedAuthSecrets(source.authConfig),
      assertions: (source.assertions || []).map((a) => ({ ...a, id: uid() })),
      extractors: (source.extractors || []).map((e) => ({ ...e, id: uid() })),
      response: null,
    };
    set((state) => ({
      tabs: [...state.tabs, copy],
      activeTabId: copy.id,
    }));
  },

  setActiveTab: (id) => set({ activeTabId: id }),

  updateTab: (tabId, patch) => {
    set((state) => {
      let updatedSourceTitle: string | null = null;
      const tabUpdates = mapTabsEverywhere(state, (tab) => {
        if (tab.id !== tabId) return tab;
        const updated: RequestTab = { ...tab, ...patch };
        if (patch.title !== undefined) {
          updated.hasCustomTitle = true;
          updatedSourceTitle = updated.title;
        } else if (patch.url !== undefined && !tab.hasCustomTitle) {
          updated.title = deriveTitleFromUrl(patch.url);
          updatedSourceTitle = updated.title;
        }
        if (patch.isDirty === undefined && tab.savedRequestId) {
          updated.isDirty = true;
        }
        return updated;
      });

      if (updatedSourceTitle === null) {
        return tabUpdates;
      }

      const nextTitle = updatedSourceTitle;
      const ruleUpdates = mapRulesEverywhere(state, (rules) => {
        let changed = false;
        const next: Record<string, TokenSyncRule> = {};
        for (const [scopeKey, rule] of Object.entries(rules)) {
          if (rule.sourceTabId === tabId && rule.sourceTabTitle !== nextTitle) {
            next[scopeKey] = { ...rule, sourceTabTitle: nextTitle };
            changed = true;
          } else {
            next[scopeKey] = rule;
          }
        }
        return changed ? next : rules;
      });

      return { ...tabUpdates, ...ruleUpdates };
    });
  },

  updateActiveTab: (patch) => {
    const { activeTabId, updateTab } = get();
    updateTab(activeTabId, patch);
  },

  applyTokenToTabs: (tabIds, token, options) => {
    const cleanToken = token.trim();
    if (!cleanToken || tabIds.length === 0) return 0;

    const prefix = (options?.prefix ?? "Bearer").trim() || "Bearer";
    const expectedCollectionId = options?.sourceCollectionId ?? null;
    const idSet = new Set(tabIds);
    const updatedIds = new Set<string>();

    set((state) =>
      mapTabsEverywhere(state, (tab) => {
        if (!idSet.has(tab.id)) return tab;
        // Collection-strict guard: tabs in a different collection (or mismatched saved/unsaved scope) are never modified
        if ((tab.collectionId ?? null) !== expectedCollectionId) return tab;
        updatedIds.add(tab.id);
        return applyTokenToTab(tab, cleanToken, prefix);
      })
    );

    return updatedIds.size;
  },

  setTokenSyncRule: ({
    sourceTabId,
    candidateId,
    candidatePath,
    prefix,
    excludedTabIds = [],
    lastToken,
  }) => {
    const state = get();
    const sourceTab = state.tabs.find((t) => t.id === sourceTabId);
    if (!sourceTab || !candidateId.trim()) return null;

    const collectionId = sourceTab.collectionId ?? null;
    const scopeKey = getTokenScopeKey(collectionId);
    const cleanPrefix = (prefix ?? "Bearer").trim() || "Bearer";
    const cleanLastToken = lastToken?.trim() || undefined;

    const openScopeOtherTabs = state.tabs.filter(
      (t) => t.id !== sourceTab.id && (t.collectionId ?? null) === collectionId
    );
    const openOtherTabIdSet = new Set(openScopeOtherTabs.map((t) => t.id));
    const openOtherSavedIdSet = new Set(
      openScopeOtherTabs
        .map((t) => t.savedRequestId)
        .filter((sid): sid is string => Boolean(sid))
    );

    const excludedOpenTabIds = uniqueStrings(
      excludedTabIds.filter((id) => id !== sourceTab.id && openOtherTabIdSet.has(id))
    );
    const excludedOpenTabIdSet = new Set(excludedOpenTabIds);

    const excludedOpenSavedIds = openScopeOtherTabs
      .filter((t) => excludedOpenTabIdSet.has(t.id) && t.savedRequestId)
      .map((t) => t.savedRequestId as string);

    // Preserve exclusions for closed saved requests from the existing rule in the same scope
    const prevRule = state.tokenSyncRules[scopeKey];
    const preservedClosedExcludedSavedIds = (prevRule?.excludedSavedRequestIds ?? []).filter(
      (sid) => !openOtherSavedIdSet.has(sid) && sid !== sourceTab.savedRequestId
    );

    const nextRule: TokenSyncRule = {
      collectionId,
      sourceTabId: sourceTab.id,
      sourceSavedRequestId: sourceTab.savedRequestId ?? null,
      sourceTabTitle: sourceTab.title,
      candidateId: candidateId.trim(),
      candidatePath: candidatePath.trim() || candidateId.trim(),
      prefix: cleanPrefix,
      excludedTabIds: excludedOpenTabIds,
      excludedSavedRequestIds: uniqueStrings([
        ...preservedClosedExcludedSavedIds,
        ...excludedOpenSavedIds,
      ]),
      ...(cleanLastToken !== undefined
        ? { lastToken: cleanLastToken }
        : prevRule && isRuleSourceTab(prevRule, sourceTab) && prevRule.lastToken
          ? { lastToken: prevRule.lastToken }
          : {}),
    };

    set((curr) => {
      const nextRules = { ...curr.tokenSyncRules, [scopeKey]: nextRule };
      const nextRulesByWs = curr.currentWorkspaceId
        ? { ...curr.tokenSyncRulesByWorkspace, [curr.currentWorkspaceId]: nextRules }
        : curr.tokenSyncRulesByWorkspace;
      return {
        tokenSyncRules: nextRules,
        tokenSyncRulesByWorkspace: nextRulesByWs,
      };
    });

    return nextRule;
  },

  clearTokenSyncRule: (collectionId) => {
    const scopeKey = getTokenScopeKey(collectionId);
    set((curr) => {
      if (!curr.tokenSyncRules[scopeKey]) return curr;
      const nextRules = { ...curr.tokenSyncRules };
      delete nextRules[scopeKey];
      const nextRulesByWs = curr.currentWorkspaceId
        ? { ...curr.tokenSyncRulesByWorkspace, [curr.currentWorkspaceId]: nextRules }
        : curr.tokenSyncRulesByWorkspace;
      return {
        tokenSyncRules: nextRules,
        tokenSyncRulesByWorkspace: nextRulesByWs,
      };
    });
  },

  excludeTabFromTokenSync: (tabId) => {
    const state = get();
    const target = state.tabs.find((t) => t.id === tabId);
    if (!target) return;
    const scopeKey = getTokenScopeKey(target.collectionId ?? null);
    const rule = state.tokenSyncRules[scopeKey];
    if (!rule || isRuleSourceTab(rule, target)) return;

    const updatedRule: TokenSyncRule = {
      ...rule,
      excludedTabIds: uniqueStrings([...rule.excludedTabIds, target.id]),
      excludedSavedRequestIds: target.savedRequestId
        ? uniqueStrings([...rule.excludedSavedRequestIds, target.savedRequestId])
        : rule.excludedSavedRequestIds,
    };

    set((curr) => {
      const nextRules = { ...curr.tokenSyncRules, [scopeKey]: updatedRule };
      const nextRulesByWs = curr.currentWorkspaceId
        ? { ...curr.tokenSyncRulesByWorkspace, [curr.currentWorkspaceId]: nextRules }
        : curr.tokenSyncRulesByWorkspace;

      const syncedToken = rule.lastToken?.trim();
      const tabUpdates = mapTabsEverywhere(curr, (tab) => {
        if (tab.id !== target.id || (tab.collectionId ?? null) !== rule.collectionId) {
          return tab;
        }
        if (tab.authType === "bearer") {
          const currentToken = (tab.authConfig.token ?? "").trim();
          if ((syncedToken && currentToken === syncedToken) || currentToken === "") {
            return {
              ...tab,
              authType: "none",
              authConfig: {},
              ...(tab.savedRequestId ? { isDirty: true } : {}),
            };
          }
        } else if (
          tab.authType === "oauth2" &&
          syncedToken &&
          (tab.authConfig.access_token ?? "").trim() === syncedToken
        ) {
          return {
            ...tab,
            authConfig: {
              ...tab.authConfig,
              access_token: "",
            },
            ...(tab.savedRequestId ? { isDirty: true } : {}),
          };
        }
        return tab;
      });

      return {
        ...tabUpdates,
        tokenSyncRules: nextRules,
        tokenSyncRulesByWorkspace: nextRulesByWs,
      };
    });
  },

  includeTabInTokenSync: (tabId) => {
    const state = get();
    const target = state.tabs.find((t) => t.id === tabId);
    if (!target) return false;
    const scopeKey = getTokenScopeKey(target.collectionId ?? null);
    const rule = state.tokenSyncRules[scopeKey];
    if (!rule || isRuleSourceTab(rule, target)) return false;

    const updatedRule: TokenSyncRule = {
      ...rule,
      excludedTabIds: rule.excludedTabIds.filter((id) => id !== target.id),
      excludedSavedRequestIds: target.savedRequestId
        ? rule.excludedSavedRequestIds.filter((sid) => sid !== target.savedRequestId)
        : rule.excludedSavedRequestIds,
    };

    let appliedSessionToken = false;
    set((curr) => {
      const nextRules = { ...curr.tokenSyncRules, [scopeKey]: updatedRule };
      const nextRulesByWs = curr.currentWorkspaceId
        ? { ...curr.tokenSyncRulesByWorkspace, [curr.currentWorkspaceId]: nextRules }
        : curr.tokenSyncRulesByWorkspace;

      if (updatedRule.lastToken) {
        appliedSessionToken = true;
        const tabUpdates = mapTabsEverywhere(curr, (tab) =>
          tab.id === target.id && (tab.collectionId ?? null) === updatedRule.collectionId
            ? applyTokenToTab(tab, updatedRule.lastToken!, updatedRule.prefix)
            : tab
        );
        return {
          ...tabUpdates,
          tokenSyncRules: nextRules,
          tokenSyncRulesByWorkspace: nextRulesByWs,
        };
      }

      return {
        tokenSyncRules: nextRules,
        tokenSyncRulesByWorkspace: nextRulesByWs,
      };
    });

    return appliedSessionToken;
  },

  syncTokenFromSourceResponse: (sourceTabId, detectedTokens) => {
    const state = get();

    // Locate the workspace that owns sourceTabId (supports in-flight requests completing after switching workspaces)
    let ownerWsId: string | null = null;
    let sourceTab: RequestTab | undefined = state.tabs.find((t) => t.id === sourceTabId);
    let isCurrentWs = Boolean(sourceTab);

    if (sourceTab) {
      ownerWsId = state.currentWorkspaceId;
    } else {
      for (const [wsId, wsTabs] of Object.entries(state.tabsByWorkspace)) {
        const found = wsTabs.find((t) => t.id === sourceTabId);
        if (found) {
          sourceTab = found;
          ownerWsId = wsId;
          isCurrentWs = wsId === state.currentWorkspaceId;
          break;
        }
      }
    }

    if (!sourceTab) {
      return { appliedCount: 0, rule: null, matchedCandidate: null };
    }

    const wsRules = isCurrentWs
      ? state.tokenSyncRules
      : ownerWsId
        ? state.tokenSyncRulesByWorkspace[ownerWsId] ?? {}
        : {};
    const scopeKey = getTokenScopeKey(sourceTab.collectionId ?? null);
    const rule = wsRules[scopeKey];

    if (!rule || !isRuleSourceTab(rule, sourceTab)) {
      return { appliedCount: 0, rule: null, matchedCandidate: null };
    }

    const matched = detectedTokens.find((cand) => cand.id === rule.candidateId) ?? null;
    if (!matched || !matched.token.trim()) {
      return { appliedCount: 0, rule, matchedCandidate: null };
    }

    const cleanToken = matched.token.trim();
    const updatedRule: TokenSyncRule = {
      ...rule,
      sourceTabId: sourceTab.id,
      sourceSavedRequestId: sourceTab.savedRequestId ?? rule.sourceSavedRequestId,
      sourceTabTitle: sourceTab.title,
      candidatePath: matched.path,
      lastToken: cleanToken,
    };

    let appliedCount = 0;

    set((curr) => {
      const targetTabs = isCurrentWs
        ? curr.tabs
        : ownerWsId
          ? curr.tabsByWorkspace[ownerWsId] ?? []
          : [];

      const nextWsTabs = targetTabs.map((tab) => {
        if (tab.id === sourceTab.id) return tab;
        if ((tab.collectionId ?? null) !== updatedRule.collectionId) return tab;
        if (isTabExcludedFromRule(updatedRule, tab)) return tab;
        appliedCount += 1;
        return applyTokenToTab(tab, cleanToken, updatedRule.prefix);
      });

      const currentWsRules = isCurrentWs
        ? curr.tokenSyncRules
        : ownerWsId
          ? curr.tokenSyncRulesByWorkspace[ownerWsId] ?? {}
          : {};
      const nextWsRules = { ...currentWsRules, [scopeKey]: updatedRule };

      if (isCurrentWs) {
        return {
          tabs: nextWsTabs,
          tabsByWorkspace: curr.currentWorkspaceId
            ? { ...curr.tabsByWorkspace, [curr.currentWorkspaceId]: nextWsTabs }
            : curr.tabsByWorkspace,
          tokenSyncRules: nextWsRules,
          tokenSyncRulesByWorkspace: curr.currentWorkspaceId
            ? { ...curr.tokenSyncRulesByWorkspace, [curr.currentWorkspaceId]: nextWsRules }
            : curr.tokenSyncRulesByWorkspace,
        };
      }

      if (ownerWsId) {
        return {
          tabsByWorkspace: { ...curr.tabsByWorkspace, [ownerWsId]: nextWsTabs },
          tokenSyncRulesByWorkspace: {
            ...curr.tokenSyncRulesByWorkspace,
            [ownerWsId]: nextWsRules,
          },
        };
      }

      return curr;
    });

    return { appliedCount, rule: updatedRule, matchedCandidate: matched };
  },

  setTabResponse: (tabId, response) =>
    set((state) =>
      mapTabsEverywhere(state, (t) => (t.id === tabId ? { ...t, response } : t))
    ),

  openSavedRequest: (req) => {
    const state = get();
    const existing = state.tabs.find((t) => t.savedRequestId === req.id);
    if (existing) {
      set({ activeTabId: existing.id });
      return;
    }

    const toRows = (
      items: { key: string; value: string; enabled: boolean; field_type?: "text" | "file" }[]
    ) => {
      const rows: KeyValueRow[] = (items || []).map((item) => ({
        id: uid(),
        key: item.key,
        value: item.field_type === "file" ? "" : item.value,
        enabled: item.enabled,
        ...(item.field_type === "file" ? { fieldType: "file" as const, file: null } : {}),
      }));
      rows.push(createEmptyRow());
      return rows;
    };

    let next = createDefaultTab({
      savedRequestId: req.id,
      collectionId: req.collection,
      folderId: req.folder,
      title: req.name,
      description: req.description,
      hasCustomTitle: true,
      isDirty: false,
      method: req.method,
      url: req.url,
      queryParams: toRows(req.query_params),
      headers: toRows(req.headers),
      bodyType: req.body_type,
      bodyRaw: req.body_raw || "",
      bodyForm: toRows(req.body_form),
      bodyRawContentType: req.body_raw_content_type || "text/plain",
      authType: req.auth_type,
      authConfig: { ...(req.auth_config || {}) },
      assertions: (req.assertions || []).map((a) => ({ ...a, id: a.id || uid() })),
      extractors: (req.extractors || []).map((e) => ({ ...e, id: e.id || uid() })),
      timeoutMs: req.timeout_ms,
      followRedirects: req.follow_redirects,
      verifySsl: req.verify_ssl,
      response: null,
    });

    const scopeKey = getTokenScopeKey(req.collection);
    const rule = state.tokenSyncRules[scopeKey];
    let reconnectedRule: TokenSyncRule | null = null;

    if (rule) {
      if (isRuleSourceTab(rule, next)) {
        // Reopened the saved source tab: reconnect the rule to its new tab ID
        reconnectedRule = {
          ...rule,
          sourceTabId: next.id,
          sourceTabTitle: next.title,
        };
      } else if (rule.lastToken && !isTabExcludedFromRule(rule, next)) {
        // Session token inheritance for newly opened tabs in this collection
        next = applyTokenToTab(next, rule.lastToken, rule.prefix);
      }
    }

    set((curr) => {
      if (reconnectedRule) {
        const nextRules = { ...curr.tokenSyncRules, [scopeKey]: reconnectedRule };
        const nextRulesByWs = curr.currentWorkspaceId
          ? { ...curr.tokenSyncRulesByWorkspace, [curr.currentWorkspaceId]: nextRules }
          : curr.tokenSyncRulesByWorkspace;
        return {
          tabs: [...curr.tabs, next],
          activeTabId: next.id,
          tokenSyncRules: nextRules,
          tokenSyncRulesByWorkspace: nextRulesByWs,
        };
      }
      return {
        tabs: [...curr.tabs, next],
        activeTabId: next.id,
      };
    });
  },

  hydrateSavedTab: (tabId, req) =>
    set((state) =>
      mapTabsEverywhere(state, (tab) => {
        if (tab.id !== tabId || tab.savedRequestId !== req.id || tab.isDirty) return tab;
        const toRows = (
          items: { key: string; value: string; enabled: boolean; field_type?: "text" | "file" }[]
        ) => {
          const rows: KeyValueRow[] = (items || []).map((item) => ({
            id: uid(),
            key: item.key,
            value: item.field_type === "file" ? "" : item.value,
            enabled: item.enabled,
            ...(item.field_type === "file" ? { fieldType: "file" as const, file: null } : {}),
          }));
          rows.push(createEmptyRow());
          return rows;
        };
        return {
          ...tab,
          collectionId: req.collection,
          folderId: req.folder,
          title: req.name,
          description: req.description,
          hasCustomTitle: true,
          isDirty: false,
          method: req.method,
          url: req.url,
          queryParams: toRows(req.query_params),
          headers: toRows(req.headers),
          bodyType: req.body_type,
          bodyRaw: req.body_raw || "",
          bodyForm: toRows(req.body_form),
          bodyRawContentType: req.body_raw_content_type || "text/plain",
          authType: req.auth_type,
          authConfig: { ...(req.auth_config || {}) },
          assertions: (req.assertions || []).map((a) => ({ ...a, id: a.id || uid() })),
          extractors: (req.extractors || []).map((e) => ({ ...e, id: e.id || uid() })),
          timeoutMs: req.timeout_ms,
          followRedirects: req.follow_redirects,
          verifySsl: req.verify_ssl,
        };
      })
    ),

  markTabSaved: (tabId, saved, options) =>
    set((state) => {
      let prevCollectionId: string | null | undefined;
      let ownerWorkspaceId: string | null = null;
      if (state.tabs.some((t) => t.id === tabId)) {
        ownerWorkspaceId = state.currentWorkspaceId;
      } else {
        for (const [wsId, wsTabs] of Object.entries(state.tabsByWorkspace)) {
          if (wsTabs.some((t) => t.id === tabId)) {
            ownerWorkspaceId = wsId;
            break;
          }
        }
      }
      const ownerRules =
        ownerWorkspaceId && ownerWorkspaceId !== state.currentWorkspaceId
          ? state.tokenSyncRulesByWorkspace[ownerWorkspaceId] ?? {}
          : state.tokenSyncRules;
      const targetScopeRule = ownerRules[getTokenScopeKey(saved.collection)];

      const tabUpdates = mapTabsEverywhere(state, (tab) => {
        if (tab.id !== tabId) return tab;
        prevCollectionId = tab.collectionId ?? null;
        const mergedAuth: RequestTab["authConfig"] = { ...(saved.auth_config || {}) };
        for (const key of AUTH_SECRET_KEYS) {
          const currentVal = tab.authConfig?.[key];
          if (mergedAuth[key] === MASKED_PLACEHOLDER && currentVal && currentVal !== MASKED_PLACEHOLDER) {
            mergedAuth[key] = currentVal;
          }
        }
        let updated: RequestTab = {
          ...tab,
          savedRequestId: saved.id,
          collectionId: saved.collection,
          folderId: saved.folder,
          title: saved.name,
          description: saved.description,
          hasCustomTitle: true,
          isDirty: options?.keepDirty ? true : false,
          authConfig: mergedAuth,
        };

        const movedIntoCollection = prevCollectionId !== saved.collection;
        const hasExplicitAuth =
          (updated.authType !== "none" &&
            !(updated.authType === "bearer" && !(updated.authConfig.token ?? "").trim())) ||
          updated.headers.some((h) => h.enabled && h.key.trim().toLowerCase() === "authorization");

        if (
          movedIntoCollection &&
          !hasExplicitAuth &&
          targetScopeRule?.lastToken &&
          !isRuleSourceTab(targetScopeRule, updated) &&
          !isTabExcludedFromRule(targetScopeRule, updated)
        ) {
          updated = applyTokenToTab(updated, targetScopeRule.lastToken, targetScopeRule.prefix);
        }

        return updated;
      });

      const ruleUpdates = mapRulesEverywhere(state, (rules) => {
        let changed = false;
        const next: Record<string, TokenSyncRule> = {};
        for (const [scopeKey, rule] of Object.entries(rules)) {
          // If this tab was the source in a previous collection scope and moved to a new collection, drop the stale rule
          if (
            rule.sourceTabId === tabId &&
            prevCollectionId !== undefined &&
            prevCollectionId !== saved.collection
          ) {
            changed = true;
            continue;
          }
          if (rule.sourceTabId === tabId) {
            next[scopeKey] = {
              ...rule,
              sourceSavedRequestId: saved.id,
              sourceTabTitle: saved.name,
            };
            changed = true;
          } else if (rule.excludedTabIds.includes(tabId)) {
            if (rule.collectionId === saved.collection) {
              next[scopeKey] = {
                ...rule,
                excludedSavedRequestIds: uniqueStrings([...rule.excludedSavedRequestIds, saved.id]),
              };
            } else {
              next[scopeKey] = {
                ...rule,
                excludedTabIds: rule.excludedTabIds.filter((id) => id !== tabId),
              };
            }
            changed = true;
          } else {
            next[scopeKey] = rule;
          }
        }
        return changed ? next : rules;
      });

      return { ...tabUpdates, ...ruleUpdates };
    }),

  syncRenamedRequest: (savedRequestId, name) =>
    set((state) => ({
      ...mapTabsEverywhere(state, (tab) =>
        tab.savedRequestId === savedRequestId
          ? { ...tab, title: name, hasCustomTitle: true }
          : tab
      ),
      ...mapRulesEverywhere(state, (rules) => {
        let changed = false;
        const next: Record<string, TokenSyncRule> = {};
        for (const [scopeKey, rule] of Object.entries(rules)) {
          if (rule.sourceSavedRequestId === savedRequestId && rule.sourceTabTitle !== name) {
            next[scopeKey] = { ...rule, sourceTabTitle: name };
            changed = true;
          } else {
            next[scopeKey] = rule;
          }
        }
        return changed ? next : rules;
      }),
    })),

  syncMovedRequest: (savedRequestId, folderId) =>
    set((state) =>
      mapTabsEverywhere(state, (tab) =>
        tab.savedRequestId === savedRequestId ? { ...tab, folderId } : tab
      )
    ),

  unlinkDeletedRequest: (savedRequestId) =>
    set((state) => ({
      ...mapTabsEverywhere(state, (tab) =>
        tab.savedRequestId === savedRequestId
          ? {
              ...tab,
              savedRequestId: null,
              collectionId: null,
              folderId: null,
              authConfig: stripMaskedAuthSecrets(tab.authConfig),
              isDirty: true,
            }
          : tab
      ),
      ...mapRulesEverywhere(state, (rules) => {
        let changed = false;
        const next: Record<string, TokenSyncRule> = {};
        for (const [scopeKey, rule] of Object.entries(rules)) {
          if (rule.sourceSavedRequestId === savedRequestId) {
            changed = true;
            continue;
          }
          if (rule.excludedSavedRequestIds.includes(savedRequestId)) {
            next[scopeKey] = {
              ...rule,
              excludedSavedRequestIds: rule.excludedSavedRequestIds.filter(
                (sid) => sid !== savedRequestId
              ),
            };
            changed = true;
          } else {
            next[scopeKey] = rule;
          }
        }
        return changed ? next : rules;
      }),
    })),

  unlinkDeletedFolder: (folderId) => {
    get().unlinkDeletedFolders([folderId]);
  },

  unlinkDeletedFolders: (folderIds) => {
    const idSet = new Set(folderIds);
    set((state) => {
      const removedSavedIds = new Set<string>();
      const tabUpdates = mapTabsEverywhere(state, (tab) => {
        if (tab.folderId && idSet.has(tab.folderId)) {
          if (tab.savedRequestId) removedSavedIds.add(tab.savedRequestId);
          return {
            ...tab,
            savedRequestId: null,
            folderId: null,
            authConfig: stripMaskedAuthSecrets(tab.authConfig),
            isDirty: true,
          };
        }
        return tab;
      });
      if (removedSavedIds.size === 0) return tabUpdates;
      const ruleUpdates = mapRulesEverywhere(state, (rules) => {
        let changed = false;
        const next: Record<string, TokenSyncRule> = {};
        for (const [scopeKey, rule] of Object.entries(rules)) {
          let updated = rule;
          if (rule.sourceSavedRequestId && removedSavedIds.has(rule.sourceSavedRequestId)) {
            updated = { ...updated, sourceSavedRequestId: null };
            changed = true;
          }
          if (rule.excludedSavedRequestIds.some((sid) => removedSavedIds.has(sid))) {
            updated = {
              ...updated,
              excludedSavedRequestIds: updated.excludedSavedRequestIds.filter(
                (sid) => !removedSavedIds.has(sid)
              ),
            };
            changed = true;
          }
          next[scopeKey] = updated;
        }
        return changed ? next : rules;
      });
      return { ...tabUpdates, ...ruleUpdates };
    });
  },

  unlinkDeletedCollection: (collectionId) =>
    set((state) => {
      const deletedScopeKey = getTokenScopeKey(collectionId);
      return {
        ...mapTabsEverywhere(state, (tab) =>
          tab.collectionId === collectionId
            ? {
                ...tab,
                savedRequestId: null,
                collectionId: null,
                folderId: null,
                authConfig: stripMaskedAuthSecrets(tab.authConfig),
                isDirty: true,
              }
            : tab
        ),
        ...mapRulesEverywhere(state, (rules) => {
          if (!rules[deletedScopeKey]) return rules;
          const next = { ...rules };
          delete next[deletedScopeKey];
          return next;
        }),
      };
    }),

  loadFromHistory: (item) => {
    let rawContentType = "text/plain";
    const autoContentTypeByBody: Record<string, string> = {
      json: "application/json",
      urlencoded: "application/x-www-form-urlencoded",
    };
    const headerRows: KeyValueRow[] = [];
    for (const [key, value] of Object.entries(item.request_headers || {})) {
      if (value === "[REDACTED]") continue;
      if (key.toLowerCase() === "content-type") {
        if (item.body_type === "raw" && value.trim()) {
          rawContentType = value.trim();
          continue;
        }
        const expectedAuto = autoContentTypeByBody[item.body_type];
        if (expectedAuto && value.toLowerCase().startsWith(expectedAuto)) {
          continue;
        }
        if (item.body_type === "form_data" && value.toLowerCase().startsWith("multipart/form-data")) {
          continue;
        }
      }
      headerRows.push({ id: uid(), key, value, enabled: true });
    }
    headerRows.push(createEmptyRow());

    const { baseUrl, paramRows } = splitUrlAndParamsForHistory(item);
    const bodyFormRows = parseHistoryFormBody(item);

    const response: ExecutionResponse = {
      history_id: item.id,
      method: item.method,
      url: item.url,
      final_url: item.url,
      status_code: item.status_code,
      status_text: item.status_text,
      response_headers: item.response_headers || {},
      response_body: item.response_body || "",
      response_body_truncated: item.response_body_truncated,
      response_content_type: item.response_content_type || "",
      is_json: (item.response_content_type || "").toLowerCase().includes("json"),
      response_size_bytes: item.response_size_bytes,
      response_headers_size_bytes: 0,
      response_time_ms: item.response_time_ms,
      redirect_count: 0,
      is_error: item.is_error,
      error_message: item.error_message || "",
    };

    const next = createDefaultTab({
      title: deriveTitleFromUrl(baseUrl),
      hasCustomTitle: false,
      method: item.method,
      url: baseUrl,
      queryParams: paramRows,
      headers: headerRows,
      bodyType: item.body_type,
      bodyRaw: item.body_type === "json" || item.body_type === "raw" ? item.request_body : "",
      bodyForm: bodyFormRows,
      bodyRawContentType: rawContentType,
      authType: item.auth_type,
      response,
    });

    set((state) => ({
      tabs: [...state.tabs, next],
      activeTabId: next.id,
    }));
  },
}));

useRequestStore.subscribe((state, prev) => {
  if (
    state.tabs !== prev.tabs ||
    state.activeTabId !== prev.activeTabId ||
    state.currentWorkspaceId !== prev.currentWorkspaceId ||
    state.tabsByWorkspace !== prev.tabsByWorkspace ||
    state.tokenSyncRules !== prev.tokenSyncRules ||
    state.tokenSyncRulesByWorkspace !== prev.tokenSyncRulesByWorkspace
  ) {
    savePersistedTabs(state);
  }
});

