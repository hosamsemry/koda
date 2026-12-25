import { FileCode2, Upload, X } from "lucide-react";
import { type ChangeEvent, type FormEvent, useEffect, useState } from "react";

import { extractApiError } from "../../lib/api";
import { useImportOpenApi } from "../../hooks/useDocs";

interface ImportOpenApiModalProps {
  open: boolean;
  workspaceId: string | null;
  onClose: () => void;
  onImported?: (collection: { id: string; name: string }) => void;
}

export function ImportOpenApiModal({
  open,
  workspaceId,
  onClose,
  onImported,
}: ImportOpenApiModalProps) {
  const importOpenApi = useImportOpenApi();
  const [rawSpec, setRawSpec] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRawSpec("");
    setFileName(null);
    setError(null);
  }, [open]);

  if (!open) return null;

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setFileName(file.name);
    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setRawSpec(reader.result);
      }
    };
    reader.onerror = () => {
      setError("Failed to read file.");
    };
    reader.readAsText(file);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!workspaceId) return;
    const trimmed = rawSpec.trim();
    if (!trimmed) {
      setError("Paste an OpenAPI 3.x JSON/YAML spec or choose a file.");
      return;
    }

    setError(null);
    try {
      let specPayload: string | Record<string, unknown> = trimmed;
      if (trimmed.startsWith("{")) {
        try {
          specPayload = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          // Fall back to sending raw string so backend YAML parser can report syntax errors cleanly.
          specPayload = trimmed;
        }
      }
      const created = await importOpenApi.mutateAsync({
        workspace_id: workspaceId,
        spec: specPayload,
      });
      setRawSpec("");
      setFileName(null);
      onImported?.(created);
      onClose();
    } catch (err) {
      setError(extractApiError(err));
    }
  }

  function handleClose() {
    setError(null);
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Import OpenAPI Specification"
        className="w-full max-w-xl rounded-xl border border-slate-800 bg-slate-900 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FileCode2 className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-100">Import OpenAPI 3.x Spec</h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close modal"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <p className="text-xs leading-relaxed text-slate-400">
            Upload or paste an <strong className="text-slate-200">OpenAPI 3.0 / 3.1</strong>{" "}
            document (JSON or YAML). Endpoints are grouped into folders by tag, with sample bodies,
            auth schemes, and response examples generated automatically.
          </p>

          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-700 bg-slate-950/60 px-4 py-3 text-xs text-slate-300 hover:border-emerald-500/60 hover:text-emerald-200">
            <Upload className="h-4 w-4 text-emerald-400" />
            <span>{fileName ? `Loaded: ${fileName}` : "Choose .json, .yaml, or .yml file"}</span>
            <input
              type="file"
              accept=".json,.yaml,.yml,application/json,text/yaml,application/x-yaml"
              onChange={handleFileChange}
              className="hidden"
            />
          </label>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              OpenAPI JSON or YAML
            </label>
            <textarea
              rows={9}
              value={rawSpec}
              onChange={(e) => setRawSpec(e.target.value)}
              placeholder={`openapi: "3.0.3"\ninfo:\n  title: Pet Store API\n  version: "1.0.0"\nservers:\n  - url: https://api.example.com\npaths:\n  /pets:\n    get:\n      summary: List pets`}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 placeholder-slate-600 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={importOpenApi.isPending || !workspaceId}
              className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {importOpenApi.isPending ? "Importing..." : "Import OpenAPI"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
