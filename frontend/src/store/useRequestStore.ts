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

function splitUrlAndParamsForHistory(item: HistoryDetailItem): {
  baseUrl: string;
  paramRows: KeyValueRow[];
} {
  let baseUrl = item.url;
  const paramRows: KeyValueRow[] = [];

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

  // Preserve any disabled params that weren't part of the resolved URL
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

  paramRows.push(createEmptyRow());
  return { baseUrl, paramRows };
}

interface RequestBuilderState {
  currentWorkspaceId: string | null;
  tabsByWorkspace: Record<string, RequestTab[]>;
  activeTabByWorkspace: Record<string, string>;
  tabs: RequestTab[];
  activeTabId: string;
  setWorkspace: (workspaceId: string) => void;
  createTab: (overrides?: Partial<RequestTab>) => string;
  closeTab: (id: string) => void;
  duplicateTab: (id: string) => void;
  setActiveTab: (id: string) => void;
  updateActiveTab: (patch: Partial<RequestTab>) => void;
  setTabResponse: (tabId: string, response: ExecutionResponse | null) => void;
  loadFromHistory: (item: HistoryDetailItem) => void;
  openSavedRequest: (req: SavedApiRequest) => void;
  markTabSaved: (tabId: string, saved: SavedApiRequest) => void;
  syncRenamedRequest: (savedRequestId: string, name: string) => void;
  unlinkDeletedRequest: (savedRequestId: string) => void;
  unlinkDeletedFolder: (folderId: string) => void;
  unlinkDeletedCollection: (collectionId: string) => void;
}

const initialTab = createDefaultTab({
  title: "Health Check",
  url: "http://127.0.0.1:8000/api/v1/health/",
});

export const useRequestStore = create<RequestBuilderState>((set, get) => ({
  currentWorkspaceId: null,
  tabsByWorkspace: {},
  activeTabByWorkspace: {},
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
    } else {
      // First workspace initialization adopts the initial tab cleanly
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

    set({
      currentWorkspaceId: workspaceId,
      tabsByWorkspace: nextTabsByWs,
      activeTabByWorkspace: nextActiveByWs,
      tabs: restoredTabs,
      activeTabId: restoredActiveId || restoredTabs[0].id,
    });
  },

  createTab: (overrides) => {
    const next = createDefaultTab(overrides);
    set((state) => ({
      tabs: [...state.tabs, next],
      activeTabId: next.id,
    }));
    return next.id;
  },

  closeTab: (id) => {
    const { tabs, activeTabId } = get();
    if (tabs.length === 1) {
      const fresh = createDefaultTab();
      set({ tabs: [fresh], activeTabId: fresh.id });
      return;
    }
    const idx = tabs.findIndex((t) => t.id === id);
    const remaining = tabs.filter((t) => t.id !== id);
    const nextActive =
      activeTabId === id ? remaining[Math.max(0, idx - 1)].id : activeTabId;
    set({ tabs: remaining, activeTabId: nextActive });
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
      authConfig: { ...source.authConfig },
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

  updateActiveTab: (patch) => {
    const { activeTabId } = get();
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.id !== activeTabId) return tab;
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
      }),
    }));
  },

  setTabResponse: (tabId, response) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === tabId ? { ...t, response } : t)),
    })),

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

  markTabSaved: (tabId, saved) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === tabId
          ? {
              ...tab,
              savedRequestId: saved.id,
              collectionId: saved.collection,
              folderId: saved.folder,
              title: saved.name,
              description: saved.description,
              hasCustomTitle: true,
              isDirty: false,
              authConfig: { ...(saved.auth_config || {}) },
            }
          : tab
      ),
    })),

  syncRenamedRequest: (savedRequestId, name) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.savedRequestId === savedRequestId
          ? { ...tab, title: name, hasCustomTitle: true }
          : tab
      ),
    })),

  unlinkDeletedRequest: (savedRequestId) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.savedRequestId === savedRequestId
          ? { ...tab, savedRequestId: null, collectionId: null, folderId: null, isDirty: true }
          : tab
      ),
    })),

  unlinkDeletedFolder: (folderId) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.folderId === folderId
          ? { ...tab, savedRequestId: null, folderId: null, isDirty: true }
          : tab
      ),
    })),

  unlinkDeletedCollection: (collectionId) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.collectionId === collectionId
          ? { ...tab, savedRequestId: null, collectionId: null, folderId: null, isDirty: true }
          : tab
      ),
    })),

  loadFromHistory: (item) => {
    const headerRows: KeyValueRow[] = Object.entries(item.request_headers || {})
      .filter(([, val]) => val !== "[REDACTED]")
      .map(([key, value]) => ({ id: uid(), key, value, enabled: true }));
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
      authType: item.auth_type,
      response,
    });

    set((state) => ({
      tabs: [...state.tabs, next],
      activeTabId: next.id,
    }));
  },
}));
