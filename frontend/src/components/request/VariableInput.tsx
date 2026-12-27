import { Lock } from "lucide-react";
import {
  forwardRef,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type FocusEvent,
  type KeyboardEvent,
} from "react";

import type { ResolvedVariableEntry } from "../../lib/variablePreview";

interface VariableInputProps {
  value: string;
  onChange: (value: string) => void;
  resolvedVariables: Record<string, ResolvedVariableEntry>;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  onPaste?: (e: ClipboardEvent<HTMLInputElement>) => void;
  onBlur?: (e: FocusEvent<HTMLInputElement>) => void;
}

interface ActiveTrigger {
  startIndex: number;
  cursorIndex: number;
  query: string;
}

function findVariableTrigger(text: string, cursor: number): ActiveTrigger | null {
  const before = text.slice(0, cursor);
  const match = /\{\{([A-Za-z0-9_.-]*)$/.exec(before);
  if (!match) return null;
  return {
    startIndex: match.index,
    cursorIndex: cursor,
    query: match[1],
  };
}

export const VariableInput = forwardRef<HTMLInputElement, VariableInputProps>(function VariableInput(
  {
    value,
    onChange,
    resolvedVariables,
    placeholder,
    ariaLabel,
    className,
    onPaste,
    onBlur,
  },
  forwardedRef
) {
  const innerRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(forwardedRef, () => innerRef.current as HTMLInputElement);

  const [trigger, setTrigger] = useState<ActiveTrigger | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const allVariables = useMemo(() => {
    return Object.values(resolvedVariables).sort((a, b) => a.key.localeCompare(b.key));
  }, [resolvedVariables]);

  const suggestions = useMemo(() => {
    if (!trigger) return [];
    const q = trigger.query.toLowerCase();
    if (!q) return allVariables.slice(0, 8);
    return allVariables
      .filter((v) => v.key.toLowerCase().includes(q))
      .sort((a, b) => {
        const aStarts = a.key.toLowerCase().startsWith(q) ? 0 : 1;
        const bStarts = b.key.toLowerCase().startsWith(q) ? 0 : 1;
        return aStarts - bStarts || a.key.localeCompare(b.key);
      })
      .slice(0, 8);
  }, [trigger, allVariables]);

  const isOpen = Boolean(trigger && suggestions.length > 0);
  const clampedIndex = Math.min(selectedIndex, Math.max(0, suggestions.length - 1));

  function refreshTrigger(nextVal: string, cursor: number | null) {
    if (cursor === null) {
      setTrigger(null);
      return;
    }
    const found = findVariableTrigger(nextVal, cursor);
    setTrigger(found);
    if (found) setSelectedIndex(0);
  }

  function applySuggestion(entry: ResolvedVariableEntry) {
    if (!trigger) return;
    const before = value.slice(0, trigger.startIndex);
    const afterRaw = value.slice(trigger.cursorIndex);
    const after = afterRaw.startsWith("}}") ? afterRaw.slice(2) : afterRaw;
    const inserted = `{{${entry.key}}}`;
    const nextValue = `${before}${inserted}${after}`;
    const nextCursor = before.length + inserted.length;
    onChange(nextValue);
    setTrigger(null);
    window.requestAnimationFrame(() => {
      if (innerRef.current) {
        innerRef.current.focus();
        innerRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (!isOpen) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      const target = suggestions[clampedIndex];
      if (target) applySuggestion(target);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setTrigger(null);
    }
  }

  return (
    <div className="relative min-w-0 flex-1">
      <input
        ref={innerRef}
        type="text"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          refreshTrigger(e.target.value, e.target.selectionStart);
        }}
        onKeyDown={handleKeyDown}
        onKeyUp={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Escape") return;
          refreshTrigger(e.currentTarget.value, e.currentTarget.selectionStart);
        }}
        onClick={(e) => refreshTrigger(e.currentTarget.value, e.currentTarget.selectionStart)}
        onPaste={onPaste}
        onBlur={(e) => {
          setTrigger(null);
          onBlur?.(e);
        }}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={isOpen}
        className={className}
      />

      {isOpen && (
        <div
          role="listbox"
          aria-label="Variable suggestions"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-700 bg-slate-900 p-1 shadow-2xl"
        >
          {suggestions.map((entry, idx) => {
            const active = idx === clampedIndex;
            return (
              <button
                key={entry.key}
                type="button"
                role="option"
                aria-selected={active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applySuggestion(entry);
                }}
                onMouseEnter={() => setSelectedIndex(idx)}
                className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs ${
                  active
                    ? "bg-emerald-500/15 text-emerald-200"
                    : "text-slate-200 hover:bg-slate-800"
                }`}
              >
                <div className="flex min-w-0 items-center gap-1.5 font-mono">
                  {entry.isSecret && <Lock className="h-3 w-3 shrink-0 text-amber-400" />}
                  <span className="truncate font-semibold">{`{{${entry.key}}}`}</span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="max-w-36 truncate font-mono text-[10px] text-slate-400">
                    {entry.isSecret ? "••••••••" : entry.value || "(empty)"}
                  </span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                    {entry.scopeLabel}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});
