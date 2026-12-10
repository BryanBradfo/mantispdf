import type { ToolId } from "./tools";

/**
 * Tool search for the Ctrl+K dialog: accent- and case-insensitive, on every title and keyword list
 * given (the current language and, once loaded, the other one). Ranking, best first: the query starts
 * a title, then starts a word of a title, then starts a keyword, then its letters appear in order in a
 * title. Ties keep the tool table order.
 */
export interface SearchEntry<Id extends string = ToolId> {
  id: Id;
  titles: readonly string[];
  /** Space-separated keyword lists (one per language). */
  keywords: readonly string[];
}

export function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

const words = (text: string) => normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** True when every letter of `needle` appears in `hay`, in order. */
function isSubsequence(needle: string, hay: string): boolean {
  let i = 0;
  for (const c of hay) if (c === needle[i]) i++;
  return i === needle.length;
}

export const RANK = { titlePrefix: 4, wordPrefix: 3, keyword: 2, subsequence: 1 } as const;

/** How well `entry` matches `query` (higher is better), or 0 for no match. An empty query matches nothing. */
export function scoreTool(entry: SearchEntry<string>, query: string): number {
  const q = normalize(query);
  if (!q) return 0;
  const tokens = q.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (tokens.length === 0) return 0;
  const titles = entry.titles.map(normalize);
  if (titles.some((t) => t.startsWith(q))) return RANK.titlePrefix;
  const titleWords = entry.titles.flatMap(words);
  const prefixes = (pool: string[]) => tokens.every((tok) => pool.some((w) => w.startsWith(tok)));
  if (prefixes(titleWords)) return RANK.wordPrefix;
  if (prefixes([...titleWords, ...entry.keywords.flatMap(words)])) return RANK.keyword;
  const compact = q.replace(/[^\p{L}\p{N}]/gu, "");
  if (compact.length >= 2 && titles.some((t) => isSubsequence(compact, t.replace(/[^\p{L}\p{N}]/gu, "")))) return RANK.subsequence;
  return 0;
}

/** The matching ids (tools, or the workflows' entries), best first (ties in table order). */
export function searchTools<Id extends string = ToolId>(entries: readonly SearchEntry<Id>[], query: string): Id[] {
  return entries
    .map((e, i) => ({ id: e.id, i, s: scoreTool(e, query) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((r) => r.id);
}
