import { create } from "zustand";

import type { SavedApiRequest } from "../types/collections";
import type {
  ExecutionResponse,
  HistoryDetailItem,
  KeyValueRow,
  RequestTab,
} from "../types/execution";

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
            const val = String((entry as { value?: unknown }).value ?? "");
            rows.push({
              id: uid(),
              key: String((entry as { key?: unknown }).key ?? ""),
              value: val === "[REDACTED]" ? "" : val,
              enabled: true,
            });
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
  if (tab.queryParams.some((r) => r.key.trim() || r.value.trim())) return false;
  if (tab.headers.some((r) => r.key.trim() || r.value.trim())) return false;
  if (tab.bodyForm.some((r) => r.key.trim() || r.value.trim())) return false;
  if (tab.authType !== "none") return false;
  return true;
}

function sanitizeTabForStorage(tab: RequestTab): RequestTab {
  const safeHeaders = tab.headers.map((h) =>
    SENSITIVE_HEADER_NAMES.has(h.key.trim().toLowerCase()) ? { ...h, value: "" } : h
  );
  return {
    ...tab,
    headers: safeHeaders,
    authConfig: stripAllAuthSecrets(tab.authConfig || {}),
    bodyRaw: tab.bodyRaw.length > MAX_PERSISTED_BODY_LEN ? "" : tab.bodyRaw,
    response: null,
  };
}

interface PersistedTabsSnapshot {
  tabsByWorkspace: Record<string, RequestTab[]>;
  activeTabByWorkspace: Record<string, string>;
}

function loadPersistedTabs(): PersistedTabsSnapshot {
  if (typeof window === "undefined") {
    return { tabsByWorkspace: {}, activeTabByWorkspace: {} };
  }
  try {
    const raw = window.localStorage.getItem(TABS_STORAGE_KEY);
    if (!raw) return { tabsByWorkspace: {}, activeTabByWorkspace: {} };
    const parsed = JSON.parse(raw) as Partial<PersistedTabsSnapshot>;
    if (!parsed || typeof parsed !== "object") {
      return { tabsByWorkspace: {}, activeTabByWorkspace: {} };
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
            bodyForm:
              Array.isArray(t?.bodyForm) && t.bodyForm.length > 0
                ? t.bodyForm
                : [createEmptyRow()],
          })
        );
      }
    }
    const activeTabByWorkspace =
      parsed.activeTabByWorkspace && typeof parsed.activeTabByWorkspace === "object"
        ? { ...parsed.activeTabByWorkspace }
        : {};
    return { tabsByWorkspace, activeTabByWorkspace };
  } catch {
    return { tabsByWorkspace: {}, activeTabByWorkspace: {} };
  }
}

function savePersistedTabs(state: Pick<RequestBuilderState, "currentWorkspaceId" | "tabs" | "activeTabId" | "tabsByWorkspace" | "activeTabByWorkspace">): void {
  if (typeof window === "undefined") return;
  try {
    const allByWs: Record<string, RequestTab[]> = { ...state.tabsByWorkspace };
    const activeByWs: Record<string, string> = { ...state.activeTabByWorkspace };
    if (state.currentWorkspaceId) {
      allByWs[state.currentWorkspaceId] = state.tabs;
      activeByWs[state.currentWorkspaceId] = state.activeTabId;
    }
    const sanitizedByWs: Record<string, RequestTab[]> = {};
    for (const [wsId, wsTabs] of Object.entries(allByWs)) {
      if (!Array.isArray(wsTabs) || wsTabs.length === 0) continue;
      // Don't persist a single blank default tab
      if (wsTabs.length === 1 && isTabBlank(wsTabs[0])) continue;
      sanitizedByWs[wsId] = wsTabs.slice(0, MAX_PERSISTED_TABS_PER_WS).map(sanitizeTabForStorage);
    }
    const payload: PersistedTabsSnapshot = {
      tabsByWorkspace: sanitizedByWs,
      activeTabByWorkspace: activeByWs,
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

interface RequestBuilderState {
  currentWorkspaceId: string | null;
  tabsByWorkspace: Record<string, RequestTab[]>;
  activeTabByWorkspace: Record<string, string>;
  closedTabsByWorkspace: Record<string, RequestTab[]>;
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
  tabs: [initialTab],
  activeTabId: initialTab.id,

  setWorkspace: (workspaceId) => {
    const state = get();
    if (state.currentWorkspaceId === workspaceId) return;

    const nextTabsByWs = { ...state.tabsByWorkspace };
    const nextActiveByWs = { ...state.activeTabByWorkspace };

    if (state.currentWorkspaceId) {
      nextTabsByWs[state.currentWorkspaceId] = state.tabs;
      nextActiveByWs[state.currentWorkspaceId] = state.activeTabId;
    } else if (!nextTabsByWs[workspaceId] || nextTabsByWs[workspaceId].length === 0) {
      // First workspace initialization adopts the initial tab only if target workspace has no saved tabs
      nextTabsByWs[workspaceId] = state.tabs;
      nextActiveByWs[workspaceId] = state.activeTabId;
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

    set({
      currentWorkspaceId: workspaceId,
      tabsByWorkspace: nextTabsByWs,
      activeTabByWorkspace: nextActiveByWs,
      tabs: restoredTabs,
      activeTabId: validActiveId,
    });
  },

  removeWorkspace: (workspaceId) =>
    set((state) => {
      const nextTabsByWs = { ...state.tabsByWorkspace };
      const nextActiveByWs = { ...state.activeTabByWorkspace };
      const nextClosedByWs = { ...state.closedTabsByWorkspace };
      delete nextTabsByWs[workspaceId];
      delete nextActiveByWs[workspaceId];
      delete nextClosedByWs[workspaceId];
      if (state.currentWorkspaceId === workspaceId) {
        const fresh = createDefaultTab();
        return {
          currentWorkspaceId: null,
          tabsByWorkspace: nextTabsByWs,
          activeTabByWorkspace: nextActiveByWs,
          closedTabsByWorkspace: nextClosedByWs,
          tabs: [fresh],
          activeTabId: fresh.id,
        };
      }
      return {
        tabsByWorkspace: nextTabsByWs,
        activeTabByWorkspace: nextActiveByWs,
        closedTabsByWorkspace: nextClosedByWs,
      };
    }),

  createTab: (overrides) => {
    const next = createDefaultTab(overrides);
    set((state) => ({
      tabs: [...state.tabs, next],
      activeTabId: next.id,
    }));
    return next.id;
  },

  closeTab: (id) => {
    const { tabs, activeTabId, currentWorkspaceId, closedTabsByWorkspace } = get();
    const target = tabs.find((t) => t.id === id) ?? null;
    const wsKey = currentWorkspaceId ?? "__default__";

    const nextClosedByWs = { ...closedTabsByWorkspace };
    if (target && !isTabBlank(target)) {
      const prevStack = nextClosedByWs[wsKey] ?? [];
      nextClosedByWs[wsKey] = [target, ...prevStack].slice(0, MAX_CLOSED_TABS_PER_WS);
    }

    if (tabs.length === 1) {
      const fresh = createDefaultTab();
      set({ tabs: [fresh], activeTabId: fresh.id, closedTabsByWorkspace: nextClosedByWs });
      return target && !isTabBlank(target) ? target : null;
    }
    const idx = tabs.findIndex((t) => t.id === id);
    const remaining = tabs.filter((t) => t.id !== id);
    const nextActive =
      activeTabId === id ? remaining[Math.max(0, idx - 1)].id : activeTabId;
    set({ tabs: remaining, activeTabId: nextActive, closedTabsByWorkspace: nextClosedByWs });
    return target && !isTabBlank(target) ? target : null;
  },

  reopenLastClosedTab: () => {
    const { tabs, currentWorkspaceId, closedTabsByWorkspace } = get();
    const wsKey = currentWorkspaceId ?? "__default__";
    const stack = closedTabsByWorkspace[wsKey] ?? [];
    if (stack.length === 0) return null;

    const [restored, ...rest] = stack;
    // If a saved request tab is already open again, just focus it
    if (restored.savedRequestId) {
      const existing = tabs.find((t) => t.savedRequestId === restored.savedRequestId);
      if (existing) {
        set({
          activeTabId: existing.id,
          closedTabsByWorkspace: { ...closedTabsByWorkspace, [wsKey]: rest },
        });
        return existing;
      }
    }

    // Replace a single blank default tab instead of leaving an empty orphan behind
    const nextTabs =
      tabs.length === 1 && isTabBlank(tabs[0]) ? [restored] : [...tabs, restored];
    set({
      tabs: nextTabs,
      activeTabId: restored.id,
      closedTabsByWorkspace: { ...closedTabsByWorkspace, [wsKey]: rest },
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
    set((state) =>
      mapTabsEverywhere(state, (tab) => {
        if (tab.id !== tabId) return tab;
        const updated: RequestTab = { ...tab, ...patch };
        if (patch.title !== undefined) {
          updated.hasCustomTitle = true;
        } else if (patch.url !== undefined && !tab.hasCustomTitle) {
          updated.title = deriveTitleFromUrl(patch.url);
        }
        if (patch.isDirty === undefined && tab.savedRequestId) {
          updated.isDirty = true;
        }
        return updated;
      })
    );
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
      })
    );

    return updatedIds.size;
  },

  setTabResponse: (tabId, response) =>
    set((state) =>
      mapTabsEverywhere(state, (t) => (t.id === tabId ? { ...t, response } : t))
    ),

  openSavedRequest: (req) => {
    const existing = get().tabs.find((t) => t.savedRequestId === req.id);
    if (existing) {
      set({ activeTabId: existing.id });
      return;
    }

    const toRows = (items: { key: string; value: string; enabled: boolean }[]) => {
      const rows: KeyValueRow[] = (items || []).map((item) => ({
        id: uid(),
        key: item.key,
        value: item.value,
        enabled: item.enabled,
      }));
      rows.push(createEmptyRow());
      return rows;
    };

    const next = createDefaultTab({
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

    set((state) => ({
      tabs: [...state.tabs, next],
      activeTabId: next.id,
    }));
  },

  hydrateSavedTab: (tabId, req) =>
    set((state) =>
      mapTabsEverywhere(state, (tab) => {
        if (tab.id !== tabId || tab.savedRequestId !== req.id || tab.isDirty) return tab;
        const toRows = (items: { key: string; value: string; enabled: boolean }[]) => {
          const rows: KeyValueRow[] = (items || []).map((item) => ({
            id: uid(),
            key: item.key,
            value: item.value,
            enabled: item.enabled,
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
    set((state) =>
      mapTabsEverywhere(state, (tab) => {
        if (tab.id !== tabId) return tab;
        const mergedAuth: RequestTab["authConfig"] = { ...(saved.auth_config || {}) };
        for (const key of AUTH_SECRET_KEYS) {
          const currentVal = tab.authConfig?.[key];
          if (mergedAuth[key] === MASKED_PLACEHOLDER && currentVal && currentVal !== MASKED_PLACEHOLDER) {
            mergedAuth[key] = currentVal;
          }
        }
        return {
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
      })
    ),

  syncRenamedRequest: (savedRequestId, name) =>
    set((state) =>
      mapTabsEverywhere(state, (tab) =>
        tab.savedRequestId === savedRequestId
          ? { ...tab, title: name, hasCustomTitle: true }
          : tab
      )
    ),

  syncMovedRequest: (savedRequestId, folderId) =>
    set((state) =>
      mapTabsEverywhere(state, (tab) =>
        tab.savedRequestId === savedRequestId ? { ...tab, folderId } : tab
      )
    ),

  unlinkDeletedRequest: (savedRequestId) =>
    set((state) =>
      mapTabsEverywhere(state, (tab) =>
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
      )
    ),

  unlinkDeletedFolder: (folderId) => {
    get().unlinkDeletedFolders([folderId]);
  },

  unlinkDeletedFolders: (folderIds) => {
    const idSet = new Set(folderIds);
    set((state) =>
      mapTabsEverywhere(state, (tab) =>
        tab.folderId && idSet.has(tab.folderId)
          ? {
              ...tab,
              savedRequestId: null,
              folderId: null,
              authConfig: stripMaskedAuthSecrets(tab.authConfig),
              isDirty: true,
            }
          : tab
      )
    );
  },

  unlinkDeletedCollection: (collectionId) =>
    set((state) =>
      mapTabsEverywhere(state, (tab) =>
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
      )
    ),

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
    state.tabsByWorkspace !== prev.tabsByWorkspace
  ) {
    savePersistedTabs(state);
  }
});

