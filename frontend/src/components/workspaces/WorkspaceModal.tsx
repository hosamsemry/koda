import { Trash2, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import { extractApiError } from "../../lib/api";
import type { Workspace, WorkspacePayload } from "../../types/workspace";

interface WorkspaceModalProps {
  open: boolean;
  mode: "create" | "edit";
  workspace?: Workspace | null;
  canDelete?: boolean;
  isSubmitting?: boolean;
  isDeleting?: boolean;
  onClose: () => void;
  onSubmit: (payload: WorkspacePayload) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}

export function WorkspaceModal({
  open,
  mode,
  workspace,
  canDelete = false,
  isSubmitting = false,
  isDeleting = false,
  onClose,
  onSubmit,
  onDelete,
}: WorkspaceModalProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [retentionDays, setRetentionDays] = useState(30);
  const [timeoutMs, setTimeoutMs] = useState(30000);
  const [isDefault, setIsDefault] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (mode === "edit" && workspace) {
      setName(workspace.name);
      setDescription(workspace.description);
      setRetentionDays(workspace.history_retention_days);
      setTimeoutMs(workspace.default_timeout_ms);
      setIsDefault(workspace.is_default);
    } else {
      setName("");
      setDescription("");
      setRetentionDays(30);
      setTimeoutMs(30000);
      setIsDefault(false);
    }
  }, [open, mode, workspace]);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Workspace name is required.");
      return;
    }
    try {
      await onSubmit({
        name: trimmed,
        description: description.trim(),
        history_retention_days: retentionDays,
        default_timeout_ms: timeoutMs,
        is_default: isDefault,
      });
      onClose();
    } catch (err) {
      setError(extractApiError(err));
    }
  }

  async function handleDelete() {
    if (!workspace || !onDelete) return;
    setError(null);
    try {
      await onDelete(workspace.id);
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
      aria-labelledby="workspace-modal-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <h2 id="workspace-modal-title" className="text-sm font-semibold text-slate-100">
            {mode === "create" ? "Create Local Workspace" : "Workspace Settings"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="ws-name" className="mb-1.5 block text-xs font-medium text-slate-300">
              Name
            </label>
            <input
              id="ws-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Payments Microservices"
              maxLength={120}
              required
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="ws-desc" className="mb-1.5 block text-xs font-medium text-slate-300">
              Description
            </label>
            <textarea
              id="ws-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional notes for this workspace"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="ws-retention"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                History Retention (days)
              </label>
              <input
                id="ws-retention"
                type="number"
                min={1}
                max={365}
                value={retentionDays}
                onChange={(e) => setRetentionDays(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="ws-timeout"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Default Timeout (ms)
              </label>
              <input
                id="ws-timeout"
                type="number"
                min={1000}
                max={120000}
                step={1000}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={isDefault}
              disabled={mode === "edit" && Boolean(workspace?.is_default) && !canDelete}
              onChange={(e) => setIsDefault(e.target.checked)}
              className="h-4 w-4 rounded border-slate-700 bg-slate-950 accent-emerald-500 disabled:opacity-50"
            />
            Set as default workspace on launch
          </label>

          <div className="flex items-center justify-between border-t border-slate-800 pt-4">
            {mode === "edit" && canDelete && onDelete ? (
              <button
                type="button"
                onClick={handleDelete}
                disabled={isDeleting || isSubmitting}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {isDeleting ? "Deleting..." : "Delete"}
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting || isDeleting}
                className="rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {isSubmitting ? "Saving..." : mode === "create" ? "Create Workspace" : "Save"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
