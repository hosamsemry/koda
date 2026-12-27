import { AlertTriangle, Lock } from "lucide-react";
import { useMemo, useState } from "react";

import {
  extractTabVariableNames,
  parseTemplateSegments,
  type ResolvedVariableEntry,
} from "../../lib/variablePreview";
import type { RequestTab } from "../../types/execution";

interface VariablePreviewBarProps {
  tab: RequestTab;
  resolvedVariables: Record<string, ResolvedVariableEntry>;
  onDefineVariable?: (name: string) => void;
}

export function VariablePreviewBar({
  tab,
  resolvedVariables,
  onDefineVariable,
}: VariablePreviewBarProps) {
  const [hoveredVar, setHoveredVar] = useState<string | null>(null);

  const variableNames = useMemo(() => extractTabVariableNames(tab), [tab]);
  const urlSegments = useMemo(() => parseTemplateSegments(tab.url), [tab.url]);
  const urlHasVariables = useMemo(
    () => urlSegments.some((seg) => seg.type === "variable"),
    [urlSegments]
  );

  if (variableNames.length === 0) return null;

  return (
    <div
      aria-label="Variable Resolution Preview"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-slate-800 bg-slate-900/30 px-3 py-1.5 text-[11px]"
    >
      {/* Resolved URL inline preview when URL uses {{variables}} */}
      {urlHasVariables && (
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          <span className="shrink-0 text-[10px] font-medium tracking-wide text-slate-500 uppercase">
            URL Preview
          </span>
          <div className="min-w-0 truncate font-mono text-[11px] text-slate-300">
            {urlSegments.map((seg, idx) => {
              if (seg.type === "text") {
                return <span key={idx}>{seg.text}</span>;
              }
              const entry = Object.prototype.hasOwnProperty.call(resolvedVariables, seg.name)
                ? resolvedVariables[seg.name]
                : undefined;
              if (!entry) {
                return (
                  <span
                    key={idx}
                    title={`Unresolved variable: ${seg.raw}`}
                    className="rounded bg-amber-500/15 px-1 text-amber-300 ring-1 ring-amber-500/30"
                  >
                    {seg.raw}
                  </span>
                );
              }
              return (
                <span
                  key={idx}
                  title={
                    entry.isSecret
                      ? `${seg.raw} • Secret (${entry.scopeLabel})`
                      : `${seg.raw} = ${entry.value} (${entry.scopeLabel})`
                  }
                  className="rounded bg-emerald-500/10 px-1 text-emerald-300"
                >
                  {entry.isSecret ? "••••••••" : entry.value || "(empty)"}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Interactive variable chips with hover/focus popover */}
      <div className="flex flex-wrap items-center gap-1.5">
        {variableNames.map((name) => {
          const entry = Object.prototype.hasOwnProperty.call(resolvedVariables, name)
            ? resolvedVariables[name]
            : undefined;
          const isOpen = hoveredVar === name;
          return (
            <div
              key={name}
              className="relative"
              onMouseEnter={() => setHoveredVar(name)}
              onMouseLeave={() => setHoveredVar((curr) => (curr === name ? null : curr))}
              onFocus={() => setHoveredVar(name)}
              onBlur={() => setHoveredVar((curr) => (curr === name ? null : curr))}
            >
              <button
                type="button"
                onClick={() => {
                  if (!entry && onDefineVariable) {
                    onDefineVariable(name);
                  }
                }}
                title={
                  !entry && onDefineVariable
                    ? `Click to define {{${name}}}`
                    : undefined
                }
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                  entry
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                    : "cursor-pointer border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                }`}
                aria-label={
                  entry
                    ? `Variable ${name} resolved from ${entry.scopeLabel}`
                    : `Variable ${name} unresolved`
                }
              >
                {entry ? (
                  entry.isSecret ? (
                    <Lock className="h-2.5 w-2.5 shrink-0" />
                  ) : null
                ) : (
                  <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                )}
                <span>{`{{${name}}}`}</span>
              </button>

              {isOpen && (
                <div
                  role="tooltip"
                  className="absolute right-0 z-40 mt-1.5 w-64 rounded-lg border border-slate-700 bg-slate-900 p-2.5 text-left shadow-2xl"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[11px] font-semibold text-slate-100">
                      {`{{${name}}}`}
                    </span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-medium ${
                        entry
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-amber-500/15 text-amber-300"
                      }`}
                    >
                      {entry ? entry.scopeLabel : "Unresolved"}
                    </span>
                  </div>
                  <div className="mt-1.5 break-all font-mono text-[11px]">
                    {entry ? (
                      entry.isSecret ? (
                        <span className="inline-flex items-center gap-1 text-slate-400">
                          <Lock className="h-3 w-3 text-emerald-400" />
                          •••••••• (encrypted secret)
                        </span>
                      ) : (
                        <span className="text-slate-200">
                          {entry.value || <em className="text-slate-500">(empty string)</em>}
                        </span>
                      )
                    ) : (
                      <span className="font-sans text-[11px] text-amber-200/90">
                        Not defined in Global, Collection, or the active Environment.
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
