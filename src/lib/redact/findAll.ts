/**
 * Every match of a search, as the Redact tool finds it: the engine's exact glyph boxes, plus pdf.js
 * matches on the text the engine cannot read (kept only where they meet its unknown-text boxes).
 * Shared by the Redact page and the workflow step, so both mark the same areas.
 */
import type { Rect } from "./model";
import { filteredPages, keepFallback, searchEntries, type SearchEntry } from "./marking";
import { findMatches, type TextRun } from "./search";
import type { RedactSearchResultWire } from "./searchWire";
import type { SearchOptionsWire } from "./toJob";

/** The parts of a pdf.js page the fallback reads. */
export interface FallbackPage {
  getTextContent(): Promise<{ items: readonly ({ str: string; transform: number[]; width: number; hasEOL: boolean } | { type: string })[] }>;
  view: number[];
  rotate: number;
}

/** The parts of a pdf.js document the fallback reads (opened only when a page needs it). */
export interface FallbackDocument {
  getPage(n: number): Promise<FallbackPage>;
}

export interface FoundAll {
  entries: SearchEntry[];
  /** Pages the search could not fully cover. */
  coverage: { undecodable: number[]; unsearched: number[]; textless: number[] };
  truncated: boolean;
}

export async function findAll(
  bytes: Uint8Array,
  query: string,
  wholeWord: boolean,
  deps: {
    redactSearch: (bytes: Uint8Array, query: string, options: SearchOptionsWire) => Promise<RedactSearchResultWire>;
    openDoc: () => Promise<FallbackDocument>;
  },
): Promise<FoundAll> {
  // The engine finds every match with its exact glyph boxes (one rect per line) and context.
  const result = await deps.redactSearch(bytes, query, { wholeWord, caseSensitive: false });
  // Text the engine cannot read: pdf.js may still read it. Its matches mark whole items (its
  // per-character split is approximate), kept only where they meet the engine's unknown-text
  // boxes, so text the engine did read is never over-marked a line at a time.
  const fallback: { page: number; rects: Rect[] }[] = [];
  const unknownByPage = new Map(result.unknownBoxes.map((u) => [u.page, u.rects] as const));
  // Fail closed: only pages whose unknown boxes the engine reports as complete, and that it
  // fully searched, are filtered.
  const complete = filteredPages(result);
  if (result.undecodablePages.length > 0) {
    const doc = await deps.openDoc();
    for (const n of result.undecodablePages) {
      const unknown = unknownByPage.get(n) ?? [];
      const filtered = complete.has(n);
      if (filtered && unknown.length === 0) continue;
      const p = await doc.getPage(n);
      const content = await p.getTextContent();
      const runs: TextRun[] = [];
      for (const item of content.items) {
        if ("str" in item) runs.push({ str: item.str, transform: item.transform, width: item.width, hasEOL: item.hasEOL });
      }
      const view = p.view as [number, number, number, number];
      for (const m of findMatches(runs, { view, rotate: p.rotate }, query, { wholeWord })) {
        // Decided per match: a match meeting unknown text is kept with all its rects.
        if (keepFallback(m.rects, unknown, filtered)) fallback.push({ page: n, rects: m.rects });
      }
    }
  }
  return {
    entries: searchEntries(result.matches, fallback, query),
    coverage: { undecodable: result.undecodablePages, unsearched: result.unsearchedPages, textless: result.textlessPages },
    truncated: result.truncated,
  };
}
