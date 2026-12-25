import { ArrowRight, Lock, Plus, Trash2, Unlock } from "lucide-react";

import type {
  AssertionOperator,
  AssertionRule,
  AssertionTarget,
  ExtractorSource,
  VariableExtractorRule,
} from "../../types/testing";

interface TestsPanelProps {
  assertions: AssertionRule[];
  extractors: VariableExtractorRule[];
  onChangeAssertions: (next: AssertionRule[]) => void;
  onChangeExtractors: (next: VariableExtractorRule[]) => void;
}

const TARGET_OPTIONS: { value: AssertionTarget; label: string; needsProperty: boolean; propHint: string }[] = [
  { value: "status_code", label: "Status Code", needsProperty: false, propHint: "—" },
  { value: "json_path", label: "JSON Path", needsProperty: true, propHint: "$.data.id" },
  { value: "header", label: "Header", needsProperty: true, propHint: "content-type" },
  { value: "response_time", label: "Response Time (ms)", needsProperty: false, propHint: "—" },
  { value: "body", label: "Body", needsProperty: false, propHint: "—" },
];

const OPERATOR_OPTIONS: { value: AssertionOperator; label: string; needsExpected: boolean }[] = [
  { value: "eq", label: "equals", needsExpected: true },
  { value: "neq", label: "not equals", needsExpected: true },
  { value: "lt", label: "<", needsExpected: true },
  { value: "lte", label: "<=", needsExpected: true },
  { value: "gt", label: ">", needsExpected: true },
  { value: "gte", label: ">=", needsExpected: true },
  { value: "contains", label: "contains", needsExpected: true },
  { value: "not_contains", label: "not contains", needsExpected: true },
  { value: "exists", label: "exists", needsExpected: false },
  { value: "not_exists", label: "not exists", needsExpected: false },
  { value: "regex", label: "matches regex", needsExpected: true },
  { value: "type_is", label: "type is", needsExpected: true },
];

const SOURCE_OPTIONS: { value: ExtractorSource; label: string; exprHint: string }[] = [
  { value: "json_path", label: "JSON Path", exprHint: "$.access_token" },
  { value: "header", label: "Header", exprHint: "X-Request-Id" },
  { value: "status_code", label: "Status Code", exprHint: "—" },
  { value: "regex", label: "Body Regex", exprHint: '"token":"([^"]+)"' },
];

function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function TestsPanel({
  assertions,
  extractors,
  onChangeAssertions,
  onChangeExtractors,
}: TestsPanelProps) {
  function addAssertion() {
    onChangeAssertions([
      ...assertions,
      {
        id: uid(),
        target: "status_code",
        property: "",
        operator: "eq",
        expected_value: "200",
        enabled: true,
      },
    ]);
  }

  function updateAssertion(id: string, patch: Partial<AssertionRule>) {
    onChangeAssertions(assertions.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  }

  function removeAssertion(id: string) {
    onChangeAssertions(assertions.filter((a) => a.id !== id));
  }

  function addExtractor() {
    onChangeExtractors([
      ...extractors,
      {
        id: uid(),
        source: "json_path",
        expression: "$.id",
        target_variable: "extracted_id",
        is_secret: false,
        enabled: true,
      },
    ]);
  }

  function updateExtractor(id: string, patch: Partial<VariableExtractorRule>) {
    onChangeExtractors(extractors.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  }

  function removeExtractor(id: string) {
    onChangeExtractors(extractors.filter((e) => e.id !== id));
  }

  const selectClass =
    "rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none";
  const inputClass =
    "w-full rounded border border-slate-800 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 placeholder-slate-600 focus:border-emerald-500 focus:outline-none";

  return (
    <div className="space-y-5 p-4">
      {/* Assertions Section */}
      <section>
        <div className="mb-2 flex items-center justify-between">
          <div>
            <h3 className="text-xs font-semibold text-slate-200">Response Assertions</h3>
            <p className="text-[11px] text-slate-500">
              Evaluated on every Send and inside Test Suites. Save the request to persist rules.
            </p>
          </div>
          <button
            type="button"
            onClick={addAssertion}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-emerald-300 hover:bg-slate-800"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Assertion
          </button>
        </div>

        {assertions.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 px-4 py-4 text-center text-xs text-slate-500">
            No assertions yet. Click &ldquo;Add Assertion&rdquo; to validate status codes, JSON
            fields, headers, or latency.
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800">
            {assertions.map((rule) => {
              const targetMeta =
                TARGET_OPTIONS.find((t) => t.value === rule.target) ?? TARGET_OPTIONS[0];
              const opMeta =
                OPERATOR_OPTIONS.find((o) => o.value === rule.operator) ?? OPERATOR_OPTIONS[0];
              return (
                <div
                  key={rule.id}
                  className="grid grid-cols-[24px_135px_1fr_115px_1fr_28px] items-center gap-2 px-2.5 py-2"
                >
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    onChange={(e) => updateAssertion(rule.id, { enabled: e.target.checked })}
                    className="h-3.5 w-3.5 accent-emerald-500"
                    aria-label="Enable assertion"
                  />
                  <select
                    value={rule.target}
                    onChange={(e) =>
                      updateAssertion(rule.id, { target: e.target.value as AssertionTarget })
                    }
                    className={selectClass}
                  >
                    {TARGET_OPTIONS.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={rule.property}
                    disabled={!targetMeta.needsProperty}
                    onChange={(e) => updateAssertion(rule.id, { property: e.target.value })}
                    placeholder={targetMeta.propHint}
                    className={`${inputClass} disabled:opacity-40`}
                  />
                  <select
                    value={rule.operator}
                    onChange={(e) =>
                      updateAssertion(rule.id, { operator: e.target.value as AssertionOperator })
                    }
                    className={selectClass}
                  >
                    {OPERATOR_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={rule.expected_value}
                    disabled={!opMeta.needsExpected}
                    onChange={(e) => updateAssertion(rule.id, { expected_value: e.target.value })}
                    placeholder={
                      rule.operator === "type_is"
                        ? "string | number | array | object"
                        : "Expected value"
                    }
                    className={`${inputClass} disabled:opacity-40`}
                  />
                  <button
                    type="button"
                    onClick={() => removeAssertion(rule.id)}
                    aria-label="Remove assertion"
                    className="flex h-6 w-6 items-center justify-center rounded text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Variable Extractors (Chaining) Section */}
      <section>
        <div className="mb-2 flex items-center justify-between">
          <div>
            <h3 className="text-xs font-semibold text-slate-200">
              Chained Variable Extractors
            </h3>
            <p className="text-[11px] text-slate-500">
              Extract values from this response into runtime{" "}
              <code className="font-mono text-emerald-300">{"{{variables}}"}</code> for subsequent
              steps in a Test Suite.
            </p>
          </div>
          <button
            type="button"
            onClick={addExtractor}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-sky-300 hover:bg-slate-800"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Extractor
          </button>
        </div>

        {extractors.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 px-4 py-4 text-center text-xs text-slate-500">
            No extractors defined. Add one to chain tokens or IDs between Test Suite steps.
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800">
            {extractors.map((ext) => {
              const sourceMeta =
                SOURCE_OPTIONS.find((s) => s.value === ext.source) ?? SOURCE_OPTIONS[0];
              return (
                <div
                  key={ext.id}
                  className="grid grid-cols-[24px_120px_1fr_18px_1fr_72px_28px] items-center gap-2 px-2.5 py-2"
                >
                  <input
                    type="checkbox"
                    checked={ext.enabled}
                    onChange={(e) => updateExtractor(ext.id, { enabled: e.target.checked })}
                    className="h-3.5 w-3.5 accent-emerald-500"
                    aria-label="Enable extractor"
                  />
                  <select
                    value={ext.source}
                    onChange={(e) =>
                      updateExtractor(ext.id, { source: e.target.value as ExtractorSource })
                    }
                    className={selectClass}
                  >
                    {SOURCE_OPTIONS.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={ext.expression}
                    disabled={ext.source === "status_code"}
                    onChange={(e) => updateExtractor(ext.id, { expression: e.target.value })}
                    placeholder={sourceMeta.exprHint}
                    className={`${inputClass} disabled:opacity-40`}
                  />
                  <ArrowRight className="h-3.5 w-3.5 text-slate-600" />
                  <input
                    type="text"
                    value={ext.target_variable}
                    onChange={(e) => updateExtractor(ext.id, { target_variable: e.target.value })}
                    placeholder="variable_name"
                    className={inputClass}
                  />
                  <button
                    type="button"
                    onClick={() => updateExtractor(ext.id, { is_secret: !ext.is_secret })}
                    title={
                      ext.is_secret
                        ? "Secret: redacted from history and reports"
                        : "Plain runtime variable"
                    }
                    className={`inline-flex items-center justify-center gap-1 rounded px-2 py-1 text-[10px] font-medium ${
                      ext.is_secret
                        ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30"
                        : "bg-slate-800 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {ext.is_secret ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                    {ext.is_secret ? "Secret" : "Plain"}
                  </button>
                  <button
                    type="button"
                    onClick={() => removeExtractor(ext.id)}
                    aria-label="Remove extractor"
                    className="flex h-6 w-6 items-center justify-center rounded text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
