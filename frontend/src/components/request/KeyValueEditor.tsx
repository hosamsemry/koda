import { Plus, Trash2 } from "lucide-react";

import { createEmptyRow } from "../../store/useRequestStore";
import type { KeyValueRow } from "../../types/execution";

interface KeyValueEditorProps {
  rows: KeyValueRow[];
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  onChange: (rows: KeyValueRow[]) => void;
}

export function KeyValueEditor({
  rows,
  keyPlaceholder = "Key",
  valuePlaceholder = "Value",
  onChange,
}: KeyValueEditorProps) {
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

  return (
    <div className="flex flex-col">
      <div className="grid grid-cols-[28px_1fr_1fr_32px] items-center gap-2 border-b border-slate-800 bg-slate-900/60 px-3 py-1.5 text-[11px] font-medium text-slate-400">
        <span />
        <span>Key</span>
        <span>Value</span>
        <span />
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
            <input
              type="text"
              value={row.value}
              onChange={(e) => updateRow(row.id, { value: e.target.value })}
              placeholder={valuePlaceholder}
              className="w-full rounded border border-transparent bg-transparent px-2 py-1 font-mono text-xs text-slate-100 placeholder-slate-600 hover:border-slate-800 focus:border-emerald-500/60 focus:bg-slate-950 focus:outline-none"
            />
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
