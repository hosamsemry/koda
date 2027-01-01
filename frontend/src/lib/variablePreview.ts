import type { ScopedVariable } from "../types/collections";
import type { RequestTab } from "../types/execution";
import { sanitizeAuthConfig } from "./format";

export const VARIABLE_TOKEN_REGEX = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;

const MASKED_SECRET = "••••••••";

export interface ResolvedVariableEntry {
  key: string;
  value: string;
  isSecret: boolean;
  scope: "global" | "collection" | "environment";
  scopeLabel: string;
}

export type TemplateSegment =
  | { type: "text"; text: string }
  | { type: "variable"; raw: string; name: string };

export function buildResolvedVariableMap(params: {
  globalVars?: ScopedVariable[];
  collectionVars?: ScopedVariable[];
  environmentVars?: ScopedVariable[];
  environmentName?: string | null;
}): Record<string, ResolvedVariableEntry> {
  const map: Record<string, ResolvedVariableEntry> = Object.create(null);

  const apply = (
    list: ScopedVariable[] | undefined,
    scope: ResolvedVariableEntry["scope"],
    scopeLabel: string
  ) => {
    if (!list) return;
    for (const v of list) {
      if (!v.enabled) continue;
      const key = v.key.trim();
      if (!key) continue;
      map[key] = {
        key,
        value: v.is_secret ? MASKED_SECRET : v.value,
        isSecret: Boolean(v.is_secret),
        scope,
        scopeLabel,
      };
    }
  };

  // Match backend precedence strictly: Global < Collection < Environment
  apply(params.globalVars, "global", "Global");
  apply(params.collectionVars, "collection", "Collection");
  apply(
    params.environmentVars,
    "environment",
    params.environmentName ? `Env: ${params.environmentName}` : "Environment"
  );

  return map;
}

export function parseTemplateSegments(text: string): TemplateSegment[] {
  if (!text || !text.includes("{{")) {
    return text ? [{ type: "text", text }] : [];
  }
  const segments: TemplateSegment[] = [];
  const regex = new RegExp(VARIABLE_TOKEN_REGEX.source, "g");
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: "text", text: text.slice(lastIndex, match.index) });
    }
    segments.push({
      type: "variable",
      raw: match[0],
      name: match[1],
    });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: "text", text: text.slice(lastIndex) });
  }
  return segments;
}

function collectVariablesFromText(text: string | undefined, seen: Set<string>, out: string[]) {
  if (!text || !text.includes("{{")) return;
  const regex = new RegExp(VARIABLE_TOKEN_REGEX.source, "g");
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const name = match[1];
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
}

export function extractTabVariableNames(tab: RequestTab): string[] {
  const seen = new Set<string>();
  const names: string[] = [];

  collectVariablesFromText(tab.url, seen, names);

  for (const row of tab.queryParams) {
    if (!row.enabled) continue;
    collectVariablesFromText(row.key, seen, names);
    collectVariablesFromText(row.value, seen, names);
  }

  for (const row of tab.headers) {
    if (!row.enabled) continue;
    collectVariablesFromText(row.key, seen, names);
    collectVariablesFromText(row.value, seen, names);
  }

  if (tab.authType !== "none") {
    for (const val of Object.values(sanitizeAuthConfig(tab.authType, tab.authConfig))) {
      if (typeof val === "string") {
        collectVariablesFromText(val, seen, names);
      }
    }
  }

  if (tab.bodyType === "json" || tab.bodyType === "raw") {
    collectVariablesFromText(tab.bodyRaw, seen, names);
  } else if (tab.bodyType === "form_data" || tab.bodyType === "urlencoded") {
    for (const row of tab.bodyForm) {
      if (!row.enabled) continue;
      collectVariablesFromText(row.key, seen, names);
      if (row.fieldType !== "file") {
        collectVariablesFromText(row.value, seen, names);
      }
    }
  }

  return names;
}
