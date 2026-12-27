import { FileText, Plus, Table2, Trash2 } from "lucide-react";
import { useState } from "react";

import type { ResolvedVariableEntry } from "../../lib/variablePreview";
import { createEmptyRow } from "../../store/useRequestStore";
import type { KeyValueRow } from "../../types/execution";
import { VariableInput } from "./VariableInput";

interface KeyValueEditorProps {
  rows: KeyValueRow[];
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  bulkSeparator?: ":" | "=";
  resolvedVariables?: Record<string, ResolvedVariableEntry>;
  onChange: (rows: KeyValueRow[]) => void;
}

export function rowsToBulkText(rows: KeyValueRow[], separator: ":" | "=" = ":"): string {
  const sep = separator === ":" ? ": " : "=";
  return rows
    .filter((r) => r.key.trim() !== "" || r.value.trim() !== "")
    .map((r) => {
      const line = `${r.key}${sep}${r.value}`;
      return r.enabled ? line : `# ${line}`;
    })
    .join("\n");
}

export function bulkTextToRows(
  text: string,
  separator: ":" | "=" = ":",
  existingRows: KeyValueRow[] = []
): KeyValueRow[] {
  const lines = text.split(/\r?\n/);
  const parsed: KeyValueRow[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    let enabled = true;
    let body = trimmed;
    if (body.startsWith("#")) {
      enabled = false;
      body = body.slice(1).trim();
    } else if (body.startsWith("//")) {
      enabled = false;
      body = body.slice(2).trim();
    }
    if (!body) continue;

    const primaryIdx = body.indexOf(separator);
    const fallbackSep = separator === ":" ? "=" : ":";
    const sepIdx = primaryIdx >= 0 ? primaryIdx : body.indexOf(fallbackSep);

    let key = body;
    let value = "";
    if (sepIdx >= 0) {
      key = body.slice(0, sepIdx).trim();
      value = body.slice(sepIdx + 1).trim();
    }

    const reused = existingRows[parsed.length];
    parsed.push({
      id: reused ? reused.id : createEmptyRow().id,
      key,
      value,
      enabled,
    });
  }

  parsed.push(createEmptyRow());
  return parsed;
}

export function KeyValueEditor({
  rows,
  keyPlaceholder = "Key",
  valuePlaceholder = "Value",
  bulkSeparator = ":",
  resolvedVariables,
  onChange,
}: KeyValueEditorProps) {
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkDraft, setBulkDraft] = useState("");

  function updateRow(id: string, patch: Partial<KeyValueRow>) {
    const next = rows.map((row) => (row.id === id ? { ...row, ...patch } : row));
    const last = next[next.length - 1];
    if (last && (last.key.trim() !== "" || last.value.trim() !== "")) {
      next.push(createEmptyRow());
    }
    onChange(next);
  }

  function removeRow(id: string) {
    const next = rows.filter((r) => r.id !== id);
    onChange(next.length > 0 ? next : [createEmptyRow()]);
  }

  function addRow() {
    onChange([...rows, createEmptyRow()]);
  }

  function enterBulkMode() {
    setBulkDraft(rowsToBulkText(rows, bulkSeparator));
    setBulkMode(true);
  }

  function exitBulkMode() {
    onChange(bulkTextToRows(bulkDraft, bulkSeparator, rows));
    setBulkMode(false);
  }

  function handleBulkChange(value: string) {
    setBulkDraft(value);
    onChange(bulkTextToRows(value, bulkSeparator, rows));
  }

  if (bulkMode) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/60 px-3 py-1.5 text-[11px] text-slate-400">
          <span>
            Bulk Edit — one entry per line (
            <code className="font-mono text-slate-300">
              {bulkSeparator === ":" ? "Key: Value" : "key=value"}
            </code>
            , prefix with <code className="font-mono text-slate-300">#</code> to disable)
          </span>
          <button
            type="button"
            onClick={exitBulkMode}
            className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-slate-800"
          >
            <Table2 className="h-3 w-3" />
            Key-Value
          </button>
        </div>
        <div className="min-h-0 flex-1 p-3">
          <textarea
            value={bulkDraft}
            onChange={(e) => handleBulkChange(e.target.value)}
            rows={8}
            aria-label="Bulk edit entries"
            placeholder={
              bulkSeparator === ":"
                ? "Authorization: Bearer {{token}}\nAccept: application/json\n# X-Debug: true"
                : "page=1\nlimit=25\n# debug=true"
            }
            className="h-full min-h-[160px] w-full resize-y rounded-lg border border-slate-800 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-100 placeholder-slate-600 focus:border-emerald-500 focus:outline-none"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <div className="grid grid-cols-[28px_1fr_1fr_auto] items-center gap-2 border-b border-slate-800 bg-slate-900/60 px-3 py-1.5 text-[11px] font-medium text-slate-400">
        <span />
        <span>Key</span>
        <span>Value</span>
        <button
          type="button"
          onClick={enterBulkMode}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-400 hover:bg-slate-800 hover:text-emerald-300"
          title="Switch to Bulk Edit text mode"
        >
          <FileText className="h-3 w-3" />
          Bulk Edit
        </button>
      </div>

      <div className="divide-y divide-slate-800/70">
        {rows.map((row) => (
          <div
            key={row.id}
            className="grid grid-cols-[28px_1fr_1fr_32px] items-center gap-2 px-3 py-1.5 hover:bg-slate-900/40"
          >
            <input
              type="checkbox"
              checked={row.enabled}
              onChange={(e) => updateRow(row.id, { enabled: e.target.checked })}
              aria-label="Enable row"
              className="h-3.5 w-3.5 rounded border-slate-700 bg-slate-950 accent-emerald-500"
            />
            <input
              type="text"
              value={row.key}
              onChange={(e) => updateRow(row.id, { key: e.target.value })}
              placeholder={keyPlaceholder}
              className="w-full rounded border border-transparent bg-transparent px-2 py-1 font-mono text-xs text-slate-100 placeholder-slate-600 hover:border-slate-800 focus:border-emerald-500/60 focus:bg-slate-950 focus:outline-none"
            />
            {resolvedVariables ? (
              <VariableInput
                value={row.value}
                onChange={(val) => updateRow(row.id, { value: val })}
                resolvedVariables={resolvedVariables}
                placeholder={valuePlaceholder}
                className="w-full rounded border border-transparent bg-transparent px-2 py-1 font-mono text-xs text-slate-100 placeholder-slate-600 hover:border-slate-800 focus:border-emerald-500/60 focus:bg-slate-950 focus:outline-none"
              />
            ) : (
              <input
                type="text"
                value={row.value}
                onChange={(e) => updateRow(row.id, { value: e.target.value })}
                placeholder={valuePlaceholder}
                className="w-full rounded border border-transparent bg-transparent px-2 py-1 font-mono text-xs text-slate-100 placeholder-slate-600 hover:border-slate-800 focus:border-emerald-500/60 focus:bg-slate-950 focus:outline-none"
              />
            )}
            <button
              type="button"
              onClick={() => removeRow(row.id)}
              className="flex h-6 w-6 items-center justify-center rounded text-slate-600 hover:bg-slate-800 hover:text-rose-400"
              aria-label="Remove row"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      <div className="border-t border-slate-800/70 px-3 py-2">
        <button
          type="button"
          onClick={addRow}
          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
        >
          <Plus className="h-3.5 w-3.5" />
          Add row
        </button>
      </div>
    </div>
  );
}
