import { html } from "@codemirror/lang-html";
import { json } from "@codemirror/lang-json";
import { xml } from "@codemirror/lang-xml";
import { oneDark } from "@codemirror/theme-one-dark";
import CodeMirror, {
  Decoration,
  EditorSelection,
  EditorView,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type DecorationSet,
} from "@uiw/react-codemirror";
import { useCallback, useEffect, useMemo, useRef } from "react";

import type { TextSearchMatch } from "../../lib/textSearch";
import { useAppStore } from "../../store/useAppStore";

interface SearchHighlightPayload {
  matches: TextSearchMatch[];
  activeIndex: number;
}

const setSearchHighlights = StateEffect.define<SearchHighlightPayload>();

const passiveMatchDecoration = Decoration.mark({
  class: "cm-koda-search-match",
  attributes: { "data-search-match": "match" },
});

const activeMatchDecoration = Decoration.mark({
  class: "cm-koda-search-match-active",
  attributes: { "data-search-match": "active" },
});

function buildSearchDecorations(
  docLength: number,
  matches: TextSearchMatch[],
  activeIndex: number
): DecorationSet {
  if (matches.length === 0 || docLength === 0) {
    return Decoration.none;
  }

  const builder = new RangeSetBuilder<Decoration>();
  let lastTo = 0;

  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i];
    const from = Math.max(lastTo, Math.min(match.from, docLength));
    const to = Math.max(from, Math.min(match.to, docLength));
    if (from < to) {
      builder.add(from, to, i === activeIndex ? activeMatchDecoration : passiveMatchDecoration);
      lastTo = to;
    }
  }

  return builder.finish();
}

const searchHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setSearchHighlights)) {
        return buildSearchDecorations(
          tr.state.doc.length,
          effect.value.matches,
          effect.value.activeIndex
        );
      }
    }
    if (tr.docChanged) {
      return decorations.map(tr.changes);
    }
    return decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const EMPTY_MATCHES: TextSearchMatch[] = [];

interface CodeEditorProps {
  value: string;
  language?: "json" | "xml" | "html" | "text";
  readOnly?: boolean;
  height?: string;
  placeholder?: string;
  onChange?: (val: string) => void;
  searchMatches?: TextSearchMatch[];
  activeMatchIndex?: number;
  scrollToActiveMatchKey?: number;
  disableBuiltInSearch?: boolean;
}

export function CodeEditor({
  value,
  language = "json",
  readOnly = false,
  height = "100%",
  placeholder,
  onChange,
  searchMatches = EMPTY_MATCHES,
  activeMatchIndex = -1,
  scrollToActiveMatchKey = 0,
  disableBuiltInSearch = false,
}: CodeEditorProps) {
  const theme = useAppStore((s) => s.theme);
  const viewRef = useRef<EditorView | null>(null);
  const searchStateRef = useRef({ searchMatches, activeMatchIndex });
  searchStateRef.current = { searchMatches, activeMatchIndex };

  const extensions = useMemo(() => {
    const langExts =
      language === "json"
        ? [json()]
        : language === "xml"
          ? [xml()]
          : language === "html"
            ? [html()]
            : [];
    return [...langExts, searchHighlightField];
  }, [language]);

  const basicSetup = useMemo(
    () => ({
      lineNumbers: true,
      foldGutter: true,
      highlightActiveLine: !readOnly,
      bracketMatching: true,
      autocompletion: !readOnly,
      searchKeymap: !disableBuiltInSearch,
    }),
    [readOnly, disableBuiltInSearch]
  );

  const applySearchHighlights = useCallback((view: EditorView | null, shouldScroll: boolean) => {
    if (!view) return;
    const { searchMatches: matches, activeMatchIndex: activeIdx } = searchStateRef.current;
    const docLength = view.state.doc.length;
    const effects: StateEffect<unknown>[] = [
      setSearchHighlights.of({ matches, activeIndex: activeIdx }),
    ];

    if (shouldScroll && activeIdx >= 0 && activeIdx < matches.length && docLength > 0) {
      const active = matches[activeIdx];
      const from = Math.max(0, Math.min(active.from, docLength));
      const to = Math.max(from, Math.min(active.to, docLength));
      if (from < to) {
        effects.push(EditorView.scrollIntoView(EditorSelection.range(from, to), { y: "center" }));
      }
    }

    view.dispatch({ effects });
  }, []);

  const handleCreateEditor = useCallback(
    (view: EditorView) => {
      viewRef.current = view;
      applySearchHighlights(view, true);
    },
    [applySearchHighlights]
  );

  useEffect(() => {
    return () => {
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    applySearchHighlights(viewRef.current, true);
  }, [value, searchMatches, activeMatchIndex, scrollToActiveMatchKey, applySearchHighlights]);

  return (
    <div className="h-full w-full overflow-hidden rounded-lg border border-slate-800 bg-[var(--koda-editor-bg)] text-xs">
      <CodeMirror
        value={value}
        height={height}
        className="h-full"
        theme={theme === "light" ? "light" : oneDark}
        extensions={extensions}
        editable={!readOnly}
        readOnly={readOnly}
        placeholder={placeholder}
        basicSetup={basicSetup}
        onCreateEditor={handleCreateEditor}
        onChange={onChange}
      />
    </div>
  );
}
