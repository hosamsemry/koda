export interface JsonPathResult {
  matched: boolean;
  count: number;
  formatted: string;
  error?: string;
}

type PathStep =
  | { type: "prop"; key: string }
  | { type: "index"; index: number }
  | { type: "wildcard" }
  | { type: "recursive"; key: string };

function tokenizeJsonPath(expr: string): PathStep[] | { error: string } {
  const trimmed = expr.trim();
  if (!trimmed) return [];
  if (trimmed === "$") return [];

  let i = trimmed.startsWith("$") ? 1 : 0;
  const steps: PathStep[] = [];

  while (i < trimmed.length) {
    if (trimmed[i] === "." && trimmed[i + 1] === ".") {
      i += 2;
      if (trimmed[i] === "*") {
        steps.push({ type: "recursive", key: "*" });
        i += 1;
        continue;
      }
      const start = i;
      while (i < trimmed.length && !".[]".includes(trimmed[i])) i += 1;
      const key = trimmed.slice(start, i).trim();
      if (!key) return { error: "Expected property name after '..'" };
      steps.push({ type: "recursive", key });
      continue;
    }

    if (trimmed[i] === ".") {
      i += 1;
      if (trimmed[i] === "*") {
        steps.push({ type: "wildcard" });
        i += 1;
        continue;
      }
      const start = i;
      while (i < trimmed.length && !".[]".includes(trimmed[i])) i += 1;
      const key = trimmed.slice(start, i).trim();
      if (!key) return { error: "Expected property name after '.'" };
      steps.push({ type: "prop", key });
      continue;
    }

    if (trimmed[i] === "[") {
      const closeIdx = trimmed.indexOf("]", i + 1);
      if (closeIdx < 0) return { error: "Unclosed '[' bracket" };
      const inner = trimmed.slice(i + 1, closeIdx).trim();
      i = closeIdx + 1;

      if (inner === "*") {
        steps.push({ type: "wildcard" });
      } else if (
        (inner.startsWith("'") && inner.endsWith("'")) ||
        (inner.startsWith('"') && inner.endsWith('"'))
      ) {
        steps.push({ type: "prop", key: inner.slice(1, -1) });
      } else if (/^-?\d+$/.test(inner)) {
        steps.push({ type: "index", index: Number(inner) });
      } else {
        return { error: `Unsupported bracket token '[${inner}]'` };
      }
      continue;
    }

    // Bare leading property (e.g. `data.items` without leading `$.`)
    const start = i;
    while (i < trimmed.length && !".[]".includes(trimmed[i])) i += 1;
    const key = trimmed.slice(start, i).trim();
    if (key) {
      steps.push({ type: "prop", key });
    } else {
      return { error: `Unexpected character '${trimmed[i]}'` };
    }
  }

  return steps;
}

function collectRecursive(node: unknown, key: string, out: unknown[]) {
  if (node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) {
      if (key === "*") out.push(item);
      collectRecursive(item, key, out);
    }
    return;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (key === "*" || k === key) {
      out.push(v);
    }
    collectRecursive(v, key, out);
  }
}

/**
 * Evaluates a JSONPath expression against a raw JSON string.
 * Supports dot notation (`$.a.b`), indices (`$.items[0]`, `[-1]`),
 * wildcards (`$.items[*].id`), quoted keys (`$['a.b']`), and recursive descent (`$..token`).
 */
export function evaluateJsonPath(rawJson: string, expression: string): JsonPathResult {
  let root: unknown;
  try {
    root = JSON.parse(rawJson);
  } catch {
    return { matched: false, count: 0, formatted: "", error: "Response body is not valid JSON" };
  }

  const steps = tokenizeJsonPath(expression);
  if (!Array.isArray(steps)) {
    return { matched: false, count: 0, formatted: "", error: steps.error };
  }

  let current: unknown[] = [root];
  for (const step of steps) {
    const next: unknown[] = [];
    for (const node of current) {
      if (node === null || typeof node !== "object") continue;

      if (step.type === "prop") {
        if (!Array.isArray(node) && Object.prototype.hasOwnProperty.call(node, step.key)) {
          next.push((node as Record<string, unknown>)[step.key]);
        }
      } else if (step.type === "index") {
        if (Array.isArray(node)) {
          const resolvedIdx = step.index < 0 ? node.length + step.index : step.index;
          if (resolvedIdx >= 0 && resolvedIdx < node.length) {
            next.push(node[resolvedIdx]);
          }
        }
      } else if (step.type === "wildcard") {
        if (Array.isArray(node)) {
          next.push(...node);
        } else {
          next.push(...Object.values(node as Record<string, unknown>));
        }
      } else if (step.type === "recursive") {
        collectRecursive(node, step.key, next);
      }
    }
    current = next;
  }

  if (current.length === 0) {
    return { matched: false, count: 0, formatted: "" };
  }

  const output = current.length === 1 ? current[0] : current;
  return {
    matched: true,
    count: current.length,
    formatted: JSON.stringify(output, null, 2),
  };
}
