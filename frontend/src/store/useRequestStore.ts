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
      activeTabId === id ? remaining[Math.max(0, idx - 1)].id : activeTabId;
    set({ tabs: remaining, activeTabId: nextActive });
  },

  duplicateTab: (id) => {
    const source = get().tabs.find((t) => t.id === id);
    if (!source) return;
    const copy: RequestTab = {
      ...source,
      id: uid(),
      title: `${source.title} (copy)`,
      hasCustomTitle: true,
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
        const updated: RequestTab = { ...tab, ...patch };
        if (patch.title !== undefined) {
          updated.hasCustomTitle = true;
        } else if (patch.url !== undefined && !tab.hasCustomTitle) {
          updated.title = deriveTitleFromUrl(patch.url);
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
