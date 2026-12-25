import { Upload, X } from "lucide-react";
import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";

import { useImportCollection } from "../../hooks/useCollections";
import { extractApiError } from "../../lib/api";

interface ImportCollectionModalProps {
  open: boolean;
  workspaceId: string | null;
  onClose: () => void;
}

export function ImportCollectionModal({
  open,
  workspaceId,
  onClose,
}: ImportCollectionModalProps) {
  const [rawJson, setRawJson] = useState("");
  const [error, setError] = useState<string | null>(null);
  const importMutation = useImportCollection();

  useEffect(() => {
    if (!open) return;
    setRawJson("");
    setError(null);
  }, [open]);

  if (!open) return null;

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      setRawJson(text);
    } catch {
      setError("Failed to read file.");
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!workspaceId) return;
    setError(null);

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      setError("Invalid JSON. Please provide a valid Koda JSON or Postman Collection v2.1 file.");
      return;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      setError("Expected a JSON object.");
      return;
    }

    try {
      await importMutation.mutateAsync({
        workspace_id: workspaceId,
        payload: parsed as Record<string, unknown>,
      });
      setRawJson("");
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
      <div className="w-full max-w-xl rounded-xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">Import Collection</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Supports Postman Collection v2.0 / v2.1 and Koda native JSON exports.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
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

          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-700 bg-slate-950/60 px-4 py-4 text-xs text-slate-300 hover:border-emerald-500/50 hover:bg-slate-950">
            <Upload className="h-4 w-4 text-emerald-400" />
            <span>Choose a .json collection file</span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={handleFileChange}
              className="hidden"
            />
          </label>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Or paste raw JSON
            </label>
            <textarea
              rows={8}
              value={rawJson}
              onChange={(e) => setRawJson(e.target.value)}
              placeholder='{"info": {"name": "My API", "schema": "..."}, "item": [...]}'
              className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 placeholder-slate-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!rawJson.trim() || importMutation.isPending}
              className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {importMutation.isPending ? "Importing..." : "Import Collection"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
