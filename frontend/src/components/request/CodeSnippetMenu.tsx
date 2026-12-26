import { Check, ChevronDown, Code2, Copy } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  buildCodeSnippet,
  SNIPPET_OPTIONS,
  type SnippetLanguage,
} from "../../lib/codeSnippets";
import { copyToClipboard } from "../../lib/format";
import type { RequestTab } from "../../types/execution";

interface CodeSnippetMenuProps {
  tab: RequestTab;
}

export function CodeSnippetMenu({ tab }: CodeSnippetMenuProps) {
  const [open, setOpen] = useState(false);
  const [language, setLanguage] = useState<SnippetLanguage>("curl");
  const [copied, setCopied] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);

  const snippet = useMemo(() => buildCodeSnippet(tab, language), [tab, language]);
  const activeOption =
    SNIPPET_OPTIONS.find((opt) => opt.id === language) ?? SNIPPET_OPTIONS[0];

  useEffect(() => {
    setCopied(false);
  }, [tab.id, language]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  async function handleCopy() {
    const ok = await copyToClipboard(snippet);
    if (ok) {
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1600);
    }
  }

  return (
    <div className="relative" ref={containerRef}>
      <div className="inline-flex items-stretch overflow-hidden rounded-lg border border-slate-800 bg-slate-900 text-xs text-slate-300">
        <button
          type="button"
          onClick={handleCopy}
          title={`Copy as ${activeOption.label}`}
          className="inline-flex items-center gap-1.5 px-2.5 py-2 hover:bg-slate-800 hover:text-slate-100"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
          <span className="hidden sm:inline">
            {copied ? `Copied ${activeOption.shortLabel}` : activeOption.shortLabel}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label="Open code snippets"
          aria-expanded={open}
          title="Code snippets (cURL, fetch, axios, Python)"
          className="flex items-center border-l border-slate-800 px-1.5 py-2 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </div>

      {open && (
        <div
          role="region"
          aria-label="Code Snippet Preview"
          className="absolute right-0 z-40 mt-1.5 w-[28rem] max-w-[92vw] rounded-xl border border-slate-800 bg-slate-900 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
            <div className="flex items-center gap-1.5">
              <Code2 className="h-3.5 w-3.5 text-emerald-400" />
              <div className="flex items-center gap-1">
                {SNIPPET_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setLanguage(opt.id)}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                      language === opt.id
                        ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30"
                        : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                    }`}
                  >
                    {opt.shortLabel}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-emerald-500/50 hover:text-emerald-300"
            >
              {copied ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>

          <pre className="max-h-64 overflow-auto p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-slate-200">
            {snippet}
          </pre>
        </div>
      )}
    </div>
  );
}
