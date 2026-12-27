import { Eye, EyeOff, Lock, Plus, Trash2, Unlock, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { useScopedVariables, useSyncScopedVariables } from "../../hooks/useEnvironments";
import { extractApiError } from "../../lib/api";
import type { ScopedVariable, VariableScope } from "../../types/collections";

const MASKED_PLACEHOLDER = "••••••••";

interface VariableTableModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  workspaceId: string | null;
  scope: VariableScope;
  collectionId?: string | null;
  environmentId?: string | null;
  onClose: () => void;
}

interface EditableVarRow extends ScopedVariable {
  _localId: string;
  _hasSavedSecret?: boolean;
}

function emptyVarRow(): EditableVarRow {
  return {
    _localId: Math.random().toString(36).slice(2, 10),
    key: "",
    value: "",
    is_secret: false,
    enabled: true,
  };
}

export function VariableTableModal({
  open,
  title,
  subtitle,
  workspaceId,
  scope,
  collectionId,
  environmentId,
  onClose,
}: VariableTableModalProps) {
  const {
    data: fetchedVars,
    isLoading,
    isFetching,
    isError,
    error: fetchError,
  } = useScopedVariables({
    workspaceId,
    scope,
    collectionId,
    environmentId,
    enabled: open,
  });
  const syncVars = useSyncScopedVariables();

  const [rows, setRows] = useState<EditableVarRow[]>([emptyVarRow()]);
  const [revealValues, setRevealValues] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const hydratedSessionRef = useRef(false);

  // Reset local editor rows whenever the modal closes or switches target scope/entity
  useEffect(() => {
    hydratedSessionRef.current = false;
    setHydrated(false);
    setRows([emptyVarRow()]);
    setRevealValues(false);
    setError(null);
  }, [open, workspaceId, scope, collectionId, environmentId]);

  useEffect(() => {
    if (!open || hydratedSessionRef.current) return;
    if (fetchedVars && !isFetching) {
      hydratedSessionRef.current = true;
      setHydrated(true);
      const mapped: EditableVarRow[] = fetchedVars.map((v) => ({
        ...v,
        _localId: v.id || Math.random().toString(36).slice(2, 10),
        _hasSavedSecret: v.is_secret && v.value === MASKED_PLACEHOLDER,
      }));
      mapped.push(emptyVarRow());
      setRows(mapped);
    }
  }, [open, workspaceId, scope, collectionId, environmentId, fetchedVars, isFetching]);

  if (!open) return null;

  const isLoadingVars = isLoading || (!hydrated && isFetching);
  const isSaveDisabled =
    syncVars.isPending || isLoading || isError || (!hydrated && isFetching) || !hydrated;
  const displayError = error ?? (isError ? extractApiError(fetchError) : null);

  function updateRow(localId: string, patch: Partial<EditableVarRow>) {
    setRows((prev) => {
      const next = prev.map((r) => (r._localId === localId ? { ...r, ...patch } : r));
      const last = next[next.length - 1];
      if (last && (last.key.trim() !== "" || last.value.trim() !== "")) {
        next.push(emptyVarRow());
      }
      return next;
    });
  }

  function removeRow(localId: string) {
    setRows((prev) => {
      const next = prev.filter((r) => r._localId !== localId);
      return next.length > 0 ? next : [emptyVarRow()];
    });
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!workspaceId || isSaveDisabled) return;
    setError(null);

    const payloadVars: ScopedVariable[] = rows
      .filter((r) => r.key.trim() !== "")
      .map(({ id, key, value, is_secret, enabled, _hasSavedSecret }) => ({
        ...(id ? { id } : {}),
        key: key.trim(),
        value: is_secret && _hasSavedSecret && value === "" ? MASKED_PLACEHOLDER : value,
        is_secret,
        enabled,
      }));

    try {
      await syncVars.mutateAsync({
        workspace_id: workspaceId,
        scope,
        collection_id: scope === "collection" ? collectionId : null,
        environment_id: scope === "environment" ? environmentId : null,
        variables: payloadVars,
      });
      onClose();
    } catch (err) {
      setError(extractApiError(err));
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRevealValues((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              title="Toggle visibility of newly typed secret inputs"
            >
              {revealValues ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {revealValues ? "Mask inputs" : "Show inputs"}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              aria-label="Close variables modal"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSave} className="flex min-h-0 flex-1 flex-col">
          {displayError && (
            <div className="mx-5 mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {displayError}
            </div>
          )}

          <div className="mx-5 mt-3 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-400">
            Use <code className="font-mono text-emerald-300">{"{{variable_name}}"}</code> in URLs,
            params, headers, auth, or bodies. Secret variables are encrypted with Fernet at rest
            and stay masked (<code className="font-mono">••••••••</code>) unless you enter a new
            value.
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
            {isLoadingVars ? (
              <div className="py-8 text-center text-xs text-slate-500">Loading variables...</div>
            ) : isError ? (
              <div className="py-8 text-center text-xs text-rose-300">
                Could not load existing variables. Close and reopen to retry before saving.
              </div>
            ) : (
              <div className="overflow-hidden rounded-lg border border-slate-800">
                <div className="grid grid-cols-[28px_1fr_1.4fr_76px_32px] items-center gap-2 border-b border-slate-800 bg-slate-950/80 px-3 py-2 text-[11px] font-medium text-slate-400">
                  <span />
                  <span>Variable Key</span>
                  <span>Value</span>
                  <span className="text-center">Secret</span>
                  <span />
                </div>

                <div className="divide-y divide-slate-800/70">
                  {rows.map((row) => (
                    <div
                      key={row._localId}
                      className="grid grid-cols-[28px_1fr_1.4fr_76px_32px] items-center gap-2 px-3 py-1.5 hover:bg-slate-800/30"
                    >
                      <input
                        type="checkbox"
                        checked={row.enabled}
                        onChange={(e) => updateRow(row._localId, { enabled: e.target.checked })}
                        className="h-3.5 w-3.5 rounded accent-emerald-500"
                        aria-label="Enable variable"
                      />
                      <input
                        type="text"
                        value={row.key}
                        onChange={(e) => updateRow(row._localId, { key: e.target.value })}
                        placeholder="base_url"
                        className="w-full rounded border border-transparent bg-transparent px-2 py-1 font-mono text-xs text-slate-100 placeholder-slate-600 hover:border-slate-700 focus:border-emerald-500 focus:bg-slate-950 focus:outline-none"
                      />
                      <input
                        type={row.is_secret && !revealValues ? "password" : "text"}
                        value={row.value === MASKED_PLACEHOLDER ? "" : row.value}
                        onChange={(e) =>
                          updateRow(row._localId, {
                            value: e.target.value,
                            _hasSavedSecret: e.target.value === "" ? row._hasSavedSecret : false,
                          })
                        }
                        placeholder={
                          row.is_secret && row._hasSavedSecret
                            ? "•••••••• (saved — type to replace)"
                            : row.is_secret
                              ? "Enter secret value..."
                              : "Value"
                        }
                        className="w-full rounded border border-transparent bg-transparent px-2 py-1 font-mono text-xs text-slate-100 placeholder-slate-600 hover:border-slate-700 focus:border-emerald-500 focus:bg-slate-950 focus:outline-none"
                      />
                      <div className="flex justify-center">
                        <button
                          type="button"
                          onClick={() => {
                            const nextIsSecret = !row.is_secret;
                            updateRow(row._localId, {
                              is_secret: nextIsSecret,
                              ...(row.value === MASKED_PLACEHOLDER ? { value: "" } : {}),
                            });
                          }}
                          title={row.is_secret ? "Encrypted secret" : "Plain variable"}
                          className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] font-medium ${
                            row.is_secret
                              ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30"
                              : "bg-slate-800 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {row.is_secret ? (
                            <Lock className="h-3 w-3" />
                          ) : (
                            <Unlock className="h-3 w-3" />
                          )}
                          {row.is_secret ? "Secret" : "Plain"}
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeRow(row._localId)}
                        className="flex h-6 w-6 items-center justify-center rounded text-slate-600 hover:bg-slate-800 hover:text-rose-400"
                        aria-label="Remove variable"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="border-t border-slate-800 px-3 py-2">
                  <button
                    type="button"
                    onClick={() => setRows((prev) => [...prev, emptyVarRow()])}
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add variable
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-800 px-5 py-3.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaveDisabled}
              className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {syncVars.isPending ? "Saving..." : "Save Variables"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
