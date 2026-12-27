import { ChevronLeft, ChevronRight, Clock, RotateCcw, Search, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import {
  fetchHistoryDetail,
  useClearHistory,
  useDeleteHistoryItem,
  useRequestHistory,
} from "../../hooks/useExecution";
import { extractApiError } from "../../lib/api";
import { formatDuration, methodTextClass, statusBadgeClass } from "../../lib/format";
import { useRequestStore } from "../../store/useRequestStore";
import { HTTP_METHODS, type HistoryListItem } from "../../types/execution";
import { ConfirmModal } from "../common/Dialogs";

interface HistoryPanelProps {
  workspaceId: string | null;
}

export function HistoryPanel({ workspaceId }: HistoryPanelProps) {
  const [search, setSearch] = useState("");
  const [method, setMethod] = useState("");
  const [statusClass, setStatusClass] = useState("");
  const [page, setPage] = useState(1);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  useEffect(() => {
    setSearch("");
    setMethod("");
    setStatusClass("");
    setPage(1);
    setLoadError(null);
  }, [workspaceId]);

  const { data, isLoading } = useRequestHistory({
    workspace: workspaceId ?? undefined,
    search,
    method: method || undefined,
    status_class: statusClass || undefined,
    page,
  });

  const deleteItem = useDeleteHistoryItem();
  const clearHistory = useClearHistory();
  const loadFromHistory = useRequestStore((s) => s.loadFromHistory);

  const items = data?.results ?? [];
  const totalCount = data?.count ?? 0;

  async function handleSelect(item: HistoryListItem) {
    const originatingWorkspaceId = workspaceId;
    setLoadingId(item.id);
    setLoadError(null);
    try {
      const detail = await fetchHistoryDetail(item.id);
      if (useRequestStore.getState().currentWorkspaceId !== originatingWorkspaceId) {
        return;
      }
      loadFromHistory(detail);
    } catch (err) {
      if (useRequestStore.getState().currentWorkspaceId === originatingWorkspaceId) {
        setLoadError(extractApiError(err));
      }
    } finally {
      setLoadingId(null);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 border-b border-slate-800 p-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Filter URL..."
            className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pr-2.5 pl-8 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <select
            value={method}
            onChange={(e) => {
              setMethod(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by method"
            className="flex-1 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-slate-300 focus:border-emerald-500 focus:outline-none"
          >
            <option value="">All Methods</option>
            {HTTP_METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <select
            value={statusClass}
            onChange={(e) => {
              setStatusClass(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by status"
            className="flex-1 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-slate-300 focus:border-emerald-500 focus:outline-none"
          >
            <option value="">All Status</option>
            <option value="2xx">2xx OK</option>
            <option value="3xx">3xx Redirect</option>
            <option value="4xx">4xx Client</option>
            <option value="5xx">5xx Server</option>
            <option value="error">Network Err</option>
          </select>

          {workspaceId && totalCount > 0 && (
            <button
              type="button"
              onClick={() => setConfirmClearOpen(true)}
              disabled={clearHistory.isPending}
              title="Clear all workspace history"
              className="rounded-md border border-slate-800 p-1 text-slate-500 hover:border-rose-500/40 hover:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 divide-y divide-slate-800/60 overflow-y-auto">
        {loadError && (
          <div className="bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">{loadError}</div>
        )}
        {isLoading ? (
          <div className="p-4 text-center text-xs text-slate-500">Loading history...</div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 p-6 text-center">
            <Clock className="h-5 w-5 text-slate-600" />
            <p className="text-xs text-slate-500">No requests executed yet.</p>
          </div>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              onClick={() => handleSelect(item)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") handleSelect(item);
              }}
              className={`group flex cursor-pointer flex-col gap-1 px-3 py-2.5 transition-colors hover:bg-slate-800/50 ${
                loadingId === item.id ? "opacity-60" : ""
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className={`font-mono text-[10px] font-bold ${methodTextClass(item.method)}`}>
                    {item.method}
                  </span>
                  <span
                    className={`rounded border px-1 py-0.2 font-mono text-[10px] ${statusBadgeClass(
                      item.status_code,
                      item.is_error
                    )}`}
                  >
                    {item.status_code ?? "ERR"}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[10px] text-slate-500">
                    {formatDuration(item.response_time_ms)}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLoadError(null);
                      deleteItem.mutate(item.id, {
                        onError: (err) => setLoadError(extractApiError(err)),
                      });
                    }}
                    title="Delete entry"
                    className="rounded p-0.5 text-slate-600 opacity-0 hover:bg-slate-700 hover:text-rose-400 group-hover:opacity-100"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-1">
                <span className="truncate font-mono text-[11px] text-slate-300" title={item.url}>
                  {item.url.replace(/^https?:\/\//i, "")}
                </span>
                <RotateCcw className="h-3 w-3 shrink-0 text-slate-600 opacity-0 group-hover:opacity-100" />
              </div>
            </div>
          ))
        )}
      </div>

      {(data?.previous || data?.next) && (
        <div className="flex items-center justify-between border-t border-slate-800 px-3 py-2 text-[11px] text-slate-400">
          <button
            type="button"
            disabled={!data?.previous}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 rounded border border-slate-800 px-2 py-0.5 hover:bg-slate-800 disabled:opacity-40"
          >
            <ChevronLeft className="h-3 w-3" />
            Prev
          </button>
          <span className="font-mono text-[10px]">
            Page {page} · {totalCount}
          </span>
          <button
            type="button"
            disabled={!data?.next}
            onClick={() => setPage((p) => p + 1)}
            className="inline-flex items-center gap-1 rounded border border-slate-800 px-2 py-0.5 hover:bg-slate-800 disabled:opacity-40"
          >
            Next
            <ChevronRight className="h-3 w-3" />
          </button>
        </div>
      )}

      <ConfirmModal
        open={confirmClearOpen}
        title="Clear All Workspace History"
        message="Permanently delete ALL request history entries in this workspace (not just currently filtered items)?"
        confirmLabel="Clear All"
        onClose={() => setConfirmClearOpen(false)}
        onConfirm={async () => {
          if (!workspaceId) return;
          await clearHistory.mutateAsync(workspaceId);
          setPage(1);
        }}
      />
    </div>
  );
}
