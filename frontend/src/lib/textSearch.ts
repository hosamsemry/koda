export interface TextSearchMatch {
  from: number;
  to: number;
}

/**
 * Find all non-overlapping, case-insensitive occurrences of `query` (trimmed) in `text`.
 */
export function findTextMatches(text: string, query: string): TextSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle || !text) return [];

  const haystack = text.toLowerCase();
  const matches: TextSearchMatch[] = [];
  let pos = 0;

  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    matches.push({ from: pos, to: pos + needle.length });
    pos += needle.length;
  }

  return matches;
}

/**
 * Advance or rewind the active match index with wrap-around.
 */
export function stepMatchIndex(current: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return -1;
  const safeCurrent = current >= 0 && current < total ? current : 0;
  return (safeCurrent + delta + total) % total;
}
