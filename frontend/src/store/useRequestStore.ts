import { create } from "zustand";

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

export function createDefaultTab(overrides?: Partial<RequestTab>): RequestTab {
  return {
    id: uid(),
    title: "Untitled Request",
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
    timeoutMs: null,
    followRedirects: true,
    verifySsl: true,
    response: null,
    ...overrides,
  };
}

interface RequestBuilderState {
  tabs: RequestTab[];
  activeTabId: string;
  createTab: (overrides?: Partial<RequestTab>) => string;
  closeTab: (id: string) => void;
  duplicateTab: (id: string) => void;
  setActiveTab: (id: string) => void;
  updateActiveTab: (patch: Partial<RequestTab>) => void;
  setTabResponse: (tabId: string, response: ExecutionResponse | null) => void;
  loadFromHistory: (item: HistoryDetailItem) => void;
}

const initialTab = createDefaultTab({
  title: "Health Check",
  url: "http://127.0.0.1:8000/api/v1/health/",
});

export const useRequestStore = create<RequestBuilderState>((set, get) => ({
  tabs: [initialTab],
  activeTabId: initialTab.id,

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
      activeTabId === id
        ? remaining[Math.max(0, idx - 1)].id
        : activeTabId;
    set({ tabs: remaining, activeTabId: nextActive });
  },

  duplicateTab: (id) => {
    const source = get().tabs.find((t) => t.id === id);
    if (!source) return;
    const copy: RequestTab = {
      ...source,
      id: uid(),
      title: `${source.title} (copy)`,
      queryParams: source.queryParams.map((r) => ({ ...r, id: uid() })),
      headers: source.headers.map((r) => ({ ...r, id: uid() })),
      bodyForm: source.bodyForm.map((r) => ({ ...r, id: uid() })),
      authConfig: { ...source.authConfig },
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
        const updated = { ...tab, ...patch };
        if (patch.url !== undefined && tab.title === "Untitled Request") {
          const clean = patch.url.replace(/^https?:\/\//i, "").slice(0, 28);
          updated.title = clean || "Untitled Request";
        }
        return updated;
      }),
    }));
  },

  setTabResponse: (tabId, response) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === tabId ? { ...t, response } : t)),
    })),

  loadFromHistory: (item) => {
    const headerRows: KeyValueRow[] = Object.entries(item.request_headers || {})
      .filter(([, val]) => val !== "[REDACTED]")
      .map(([key, value]) => ({ id: uid(), key, value, enabled: true }));
    headerRows.push(createEmptyRow());

    const paramRows: KeyValueRow[] = (item.query_params || []).map((p) => ({
      id: uid(),
      key: p.key,
      value: p.value,
      enabled: p.enabled,
    }));
    paramRows.push(createEmptyRow());

    const shortTitle = item.url.replace(/^https?:\/\//i, "").slice(0, 28) || "History Request";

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
      title: shortTitle,
      method: item.method,
      url: item.url,
      queryParams: paramRows,
      headers: headerRows,
      bodyType: item.body_type,
      bodyRaw: item.body_type === "json" || item.body_type === "raw" ? item.request_body : "",
      authType: item.auth_type,
      response,
    });

    set((state) => ({
      tabs: [...state.tabs, next],
      activeTabId: next.id,
    }));
  },
}));
