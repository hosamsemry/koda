import { html } from "@codemirror/lang-html";
import { json } from "@codemirror/lang-json";
import { xml } from "@codemirror/lang-xml";
import { oneDark } from "@codemirror/theme-one-dark";
import CodeMirror from "@uiw/react-codemirror";
import { useMemo } from "react";

interface CodeEditorProps {
  value: string;
  language?: "json" | "xml" | "html" | "text";
  readOnly?: boolean;
  height?: string;
  placeholder?: string;
  onChange?: (val: string) => void;
}

export function CodeEditor({
  value,
  language = "json",
  readOnly = false,
  height = "100%",
  placeholder,
  onChange,
}: CodeEditorProps) {
  const extensions = useMemo(() => {
    if (language === "json") return [json()];
    if (language === "xml") return [xml()];
    if (language === "html") return [html()];
    return [];
  }, [language]);

  return (
    <div className="h-full w-full overflow-hidden rounded-lg border border-slate-800 bg-[#282c34] text-xs">
      <CodeMirror
        value={value}
        height={height}
        className="h-full"
        theme={oneDark}
        extensions={extensions}
        editable={!readOnly}
        readOnly={readOnly}
        placeholder={placeholder}
        basicSetup={{
          lineNumbers: true,
          foldGutter: true,
          highlightActiveLine: !readOnly,
          bracketMatching: true,
          autocompletion: !readOnly,
        }}
        onChange={(val) => onChange?.(val)}
      />
    </div>
  );
}
