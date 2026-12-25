import {
  BookOpen,
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  FileText,
  FolderOpen,
  Loader2,
  Lock,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { extractApiError } from "../../lib/api";
import {
  downloadCollectionDocs,
  useCollectionDocs,
  useDeleteRequestExample,
} from "../../hooks/useDocs";
import {
  copyToClipboard,
  methodBadgeClass,
  statusBadgeClass,
  tryFormatJson,
} from "../../lib/format";
import type { DocsExportFormat, FolderDoc, RequestDoc } from "../../types/docs";
import { ConfirmModal } from "../common/Dialogs";

interface DocsViewerProps {
  collectionId: string | null;
}

function collectTocItems(
  requests: RequestDoc[],
  folders: FolderDoc[],
  prefix = ""
): Array<{ id: string; method: RequestDoc["method"]; name: string; folderPath: string }> {
  const items: Array<{
    id: string;
    method: RequestDoc["method"];
    name: string;
    folderPath: string;
  }> = [];

  for (const r of requests) {
    items.push({ id: r.id, method: r.method, name: r.name, folderPath: prefix });
  }
  for (const f of folders) {
    const nextPrefix = prefix ? `${prefix} / ${f.name}` : f.name;
    items.push(...collectTocItems(f.requests, f.folders, nextPrefix));
  }
  return items;
}

function RequestDocCard({
  req,
  onDeleteExample,
}: {
  req: RequestDoc;
  onDeleteExample: (id: string, name: string) => void;
}) {
  const [copiedCurl, setCopiedCurl] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const enabledParams = req.query_params.filter((p) => p.enabled);
  const enabledHeaders = req.headers.filter((h) => h.enabled);
  const enabledForm = req.body_form.filter((f) => f.enabled);

  async function handleCopyCurl() {
    const ok = await copyToClipboard(req.curl);
    if (ok) {
      setCopiedCurl(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedCurl(false), 1600);
    }
  }

  return (
    <section
      id={`doc-req-${req.id}`}
      className="rounded-xl border border-slate-800 bg-slate-900/60 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={`shrink-0 rounded border px-2 py-0.5 font-mono text-[11px] font-bold ${methodBadgeClass(req.method)}`}
          >
            {req.method}
          </span>
          <h3 className="truncate text-sm font-semibold text-slate-100">{req.name}</h3>
        </div>
        {req.auth_type !== "none" && (
          <span className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-slate-300 uppercase">
            <Lock className="h-3 w-3 text-emerald-400" />
            {req.auth_type}
          </span>
        )}
      </div>

      <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs break-all text-sky-300">
        {req.url || "(unset URL)"}
      </div>

      {req.description && (
        <p className="mt-3 text-xs leading-relaxed text-slate-400">{req.description}</p>
      )}

      {enabledParams.length > 0 && (
        <div className="mt-4">
          <h4 className="mb-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            Query Parameters
          </h4>
          <div className="overflow-hidden rounded-lg border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-[10px] text-slate-400 uppercase">
                <tr>
                  <th className="px-3 py-1.5 font-medium">Key</th>
                  <th className="px-3 py-1.5 font-medium">Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 font-mono text-[11px]">
                {enabledParams.map((p, idx) => (
                  <tr key={`${p.key}-${idx}`}>
                    <td className="px-3 py-1.5 text-emerald-300">{p.key}</td>
                    <td className="px-3 py-1.5 text-slate-300">{p.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {enabledHeaders.length > 0 && (
        <div className="mt-4">
          <h4 className="mb-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            Headers
          </h4>
          <div className="overflow-hidden rounded-lg border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-[10px] text-slate-400 uppercase">
                <tr>
                  <th className="px-3 py-1.5 font-medium">Header</th>
                  <th className="px-3 py-1.5 font-medium">Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 font-mono text-[11px]">
                {enabledHeaders.map((h, idx) => (
                  <tr key={`${h.key}-${idx}`}>
                    <td className="px-3 py-1.5 text-emerald-300">{h.key}</td>
                    <td className="px-3 py-1.5 text-slate-300">{h.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(req.body_type === "json" || req.body_type === "raw") && req.body_raw && (
        <div className="mt-4">
          <h4 className="mb-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            Request Body ({req.body_type})
          </h4>
          <pre className="max-h-64 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-200">
            {tryFormatJson(req.body_raw).formatted}
          </pre>
        </div>
      )}

      {(req.body_type === "urlencoded" || req.body_type === "form_data") &&
        enabledForm.length > 0 && (
          <div className="mt-4">
            <h4 className="mb-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              Request Body ({req.body_type})
            </h4>
            <div className="overflow-hidden rounded-lg border border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-[10px] text-slate-400 uppercase">
                  <tr>
                    <th className="px-3 py-1.5 font-medium">Field</th>
                    <th className="px-3 py-1.5 font-medium">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 font-mono text-[11px]">
                  {enabledForm.map((f, idx) => (
                    <tr key={`${f.key}-${idx}`}>
                      <td className="px-3 py-1.5 text-emerald-300">{f.key}</td>
                      <td className="px-3 py-1.5 text-slate-300">{f.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

      <div className="mt-4">
        <div className="mb-1.5 flex items-center justify-between">
          <h4 className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            cURL
          </h4>
          <button
            type="button"
            onClick={handleCopyCurl}
            className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-300 hover:border-slate-700 hover:text-slate-100"
          >
            {copiedCurl ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            {copiedCurl ? "Copied" : "Copy cURL"}
          </button>
        </div>
        <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-300">
          {req.curl}
        </pre>
      </div>

      {req.examples.length > 0 && (
        <div className="mt-5 space-y-3 border-t border-slate-800 pt-4">
          <h4 className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
            Saved Examples ({req.examples.length})
          </h4>
          {req.examples.map((ex) => (
            <div
              key={ex.id}
              className="rounded-lg border border-slate-800 bg-slate-950/80 p-3.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-slate-200">{ex.name}</span>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${statusBadgeClass(
                      ex.response_status,
                      false
                    )}`}
                  >
                    HTTP {ex.response_status}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteExample(ex.id, ex.name)}
                  className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                  title="Delete example"
                  aria-label={`Delete example ${ex.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <pre className="mt-2 max-h-64 overflow-auto rounded border border-slate-800/80 bg-slate-950 p-2.5 font-mono text-[11px] text-slate-200">
                {ex.response_body ? tryFormatJson(ex.response_body).formatted : "(empty response)"}
              </pre>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function FolderDocSection({
  folder,
  depth = 0,
  onDeleteExample,
}: {
  folder: FolderDoc;
  depth?: number;
  onDeleteExample: (id: string, name: string) => void;
}) {
  return (
    <div className={depth > 0 ? "mt-5 border-l border-slate-800 pl-4" : "mt-7"}>
      <div className="mb-3 flex items-center gap-2 border-b border-slate-800 pb-2">
        <FolderOpen className="h-4 w-4 text-emerald-400" />
        <h2 className="text-base font-semibold text-emerald-300">{folder.name}</h2>
      </div>
      {folder.description && (
        <p className="mb-4 text-xs leading-relaxed text-slate-400">{folder.description}</p>
      )}
      <div className="space-y-4">
        {folder.requests.map((r) => (
          <RequestDocCard key={r.id} req={r} onDeleteExample={onDeleteExample} />
        ))}
      </div>
      {folder.folders.map((sub) => (
        <FolderDocSection
          key={sub.id}
          folder={sub}
          depth={depth + 1}
          onDeleteExample={onDeleteExample}
        />
      ))}
    </div>
  );
}

export function DocsViewer({ collectionId }: DocsViewerProps) {
  const { data: doc, isLoading, isError, error } = useCollectionDocs(collectionId);
  const deleteExample = useDeleteRequestExample();
  const [exporting, setExporting] = useState<DocsExportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [pendingDeleteExample, setPendingDeleteExample] = useState<{
    id: string;
    name: string;
  } | null>(null);

  useEffect(() => {
    setExportError(null);
  }, [collectionId]);

  const toc = useMemo(() => {
    if (!doc) return [];
    return collectTocItems(doc.requests, doc.folders);
  }, [doc]);

  async function handleExport(format: DocsExportFormat) {
    if (!doc) return;
    setExportError(null);
    setExporting(format);
    try {
      await downloadCollectionDocs(doc.id, doc.name, format);
    } catch (err) {
      setExportError(extractApiError(err));
    } finally {
      setExporting(null);
    }
  }

  async function handleConfirmDeleteExample() {
    if (!pendingDeleteExample) return;
    await deleteExample.mutateAsync(pendingDeleteExample.id);
    setPendingDeleteExample(null);
  }

  if (!collectionId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
        <BookOpen className="h-8 w-8 text-slate-600" />
        <h2 className="text-sm font-semibold text-slate-300">Select a Collection</h2>
        <p className="max-w-sm text-xs text-slate-500">
          Pick a collection on the left to inspect its auto-generated documentation, saved response
          examples, or export Markdown, HTML, and OpenAPI 3.0 specs.
        </p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
        Generating API documentation...
      </div>
    );
  }

  if (isError || !doc) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="max-w-md rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
          Failed to load documentation: {error ? extractApiError(error) : "Collection not found."}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-950">
      {/* Sticky Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/60 px-6 py-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-emerald-400" />
            <h1 className="truncate text-base font-semibold text-slate-100">{doc.name}</h1>
            <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300">
              {doc.total_requests} endpoint{doc.total_requests === 1 ? "" : "s"}
            </span>
          </div>
          {doc.description && (
            <p className="mt-1 text-xs text-slate-400">{doc.description}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleExport("markdown")}
            disabled={exporting !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-emerald-500/50 hover:bg-slate-800 disabled:opacity-50"
          >
            {exporting === "markdown" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            ) : (
              <FileText className="h-3.5 w-3.5 text-emerald-400" />
            )}
            Markdown
          </button>
          <button
            type="button"
            onClick={() => handleExport("html")}
            disabled={exporting !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-emerald-500/50 hover:bg-slate-800 disabled:opacity-50"
          >
            {exporting === "html" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            ) : (
              <Code2 className="h-3.5 w-3.5 text-sky-400" />
            )}
            HTML
          </button>
          <button
            type="button"
            onClick={() => handleExport("openapi")}
            disabled={exporting !== null}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            {exporting === "openapi" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            OpenAPI 3.0
          </button>
        </div>
      </div>

      {exportError && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-6 py-2 text-xs text-rose-300">
          Export failed: {exportError}
        </div>
      )}

      {/* Content + Right Outline */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-4xl">
            {doc.variables.length > 0 && (
              <div className="mb-6 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
                <h2 className="mb-2 text-xs font-semibold tracking-wider text-slate-300 uppercase">
                  Collection Variables
                </h2>
                <div className="overflow-hidden rounded-lg border border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-950 text-[10px] text-slate-400 uppercase">
                      <tr>
                        <th className="px-3 py-1.5 font-medium">Key</th>
                        <th className="px-3 py-1.5 font-medium">Value</th>
                        <th className="px-3 py-1.5 font-medium">Secret</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80 font-mono text-[11px]">
                      {doc.variables.map((v) => (
                        <tr key={v.key} className={v.enabled ? "" : "opacity-50"}>
                          <td className="px-3 py-1.5 text-emerald-300">
                            {`{{${v.key}}}`}
                            {!v.enabled && (
                              <span className="ml-1.5 rounded bg-slate-800 px-1 py-0.2 text-[9px] text-slate-400">
                                disabled
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-1.5 text-slate-300">{v.value}</td>
                          <td className="px-3 py-1.5 text-slate-400">
                            {v.is_secret ? "Masked" : "Plain"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {doc.total_requests === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 py-14 text-center">
                <FileCode2 className="h-7 w-7 text-slate-600" />
                <p className="mt-2 text-xs font-medium text-slate-400">
                  This collection has no saved requests yet.
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Save requests to this collection to populate live documentation and examples.
                </p>
              </div>
            ) : (
              <>
                <div className="space-y-4">
                  {doc.requests.map((r) => (
                    <RequestDocCard
                      key={r.id}
                      req={r}
                      onDeleteExample={(id, name) => setPendingDeleteExample({ id, name })}
                    />
                  ))}
                </div>
                {doc.folders.map((folder) => (
                  <FolderDocSection
                    key={folder.id}
                    folder={folder}
                    onDeleteExample={(id, name) => setPendingDeleteExample({ id, name })}
                  />
                ))}
              </>
            )}
          </div>
        </div>

        {/* On-this-page TOC */}
        {toc.length > 0 && (
          <aside className="hidden w-60 shrink-0 overflow-y-auto border-l border-slate-800 bg-slate-900/30 p-4 xl:block">
            <h3 className="mb-2.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              Endpoints
            </h3>
            <ul className="space-y-1.5">
              {toc.map((item) => (
                <li key={item.id}>
                  <a
                    href={`#doc-req-${item.id}`}
                    className="flex items-center gap-1.5 rounded px-1.5 py-1 text-xs text-slate-400 hover:bg-slate-800/70 hover:text-slate-100"
                  >
                    <span
                      className={`shrink-0 rounded border px-1 py-0.2 font-mono text-[9px] font-bold ${methodBadgeClass(item.method)}`}
                    >
                      {item.method}
                    </span>
                    <span className="truncate">{item.name}</span>
                  </a>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>

      <ConfirmModal
        open={Boolean(pendingDeleteExample)}
        title="Delete Saved Example"
        message={
          pendingDeleteExample
            ? `Delete example "${pendingDeleteExample.name}" from this endpoint's documentation?`
            : ""
        }
        confirmLabel="Delete"
        onClose={() => setPendingDeleteExample(null)}
        onConfirm={handleConfirmDeleteExample}
      />
    </div>
  );
}
