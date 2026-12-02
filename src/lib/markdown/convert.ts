import type { PdfLike } from "../compare/extract";
import { pageTextFromItems } from "./extract";
import { pageLines } from "./layout";
import { buildBlocks, dropHeadersFooters } from "./structure";
import type { Block, Conversion, Line, PageText } from "./types";

/** Fewer characters than this in the whole output: treated as a scan without a text layer. */
export const MIN_CHARS = 20;

/** Blocks and counts from the lines of every page (page i at index i). */
export function finishConversion(pages: Line[][]): Conversion {
  const blocks: Block[] = buildBlocks(dropHeadersFooters(pages, pages.length));
  let chars = 0;
  let words = 0;
  for (const b of blocks) {
    chars += b.text.replace(/\s+/g, "").length;
    words += b.text.split(/\s+/).filter(Boolean).length;
  }
  return {
    blocks,
    pages: pages.length,
    words,
    headings: blocks.filter((b) => b.kind === "heading").length,
    empty: chars < MIN_CHARS,
  };
}

/** The whole pipeline on pages already in memory (tests, small inputs). */
export function convertPages(pages: PageText[]): Conversion {
  return finishConversion(pages.map((p, i) => pageLines(p, i)));
}

export interface ConvertOptions {
  /** Called after each page with pages done and the total. */
  onProgress?: (done: number, total: number) => void;
  /** Stops between pages (rejects with an AbortError). */
  signal?: AbortSignal;
  /** Hands the main thread back between pages; a macrotask by default. */
  yieldToUi?: () => Promise<void>;
}

const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function aborted(): Error {
  const e = new Error("Conversion cancelled");
  e.name = "AbortError";
  return e;
}

/**
 * Read the text of every page of a pdf.js document and lay it out. One page is handled at a time, and
 * the UI gets the thread back between pages, so a 500-page document never freezes the page.
 */
export async function convertDocument(doc: PdfLike, { onProgress, signal, yieldToUi = macrotask }: ConvertOptions = {}): Promise<Conversion> {
  const lines: Line[][] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    if (signal?.aborted) throw aborted();
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const view = page.view as [number, number, number, number];
    lines.push(pageLines(pageTextFromItems(content.items, { view, rotate: page.rotate }), n - 1));
    onProgress?.(n, doc.numPages);
    await yieldToUi();
  }
  if (signal?.aborted) throw aborted();
  return finishConversion(lines);
}
