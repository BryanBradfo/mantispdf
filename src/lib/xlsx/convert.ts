import { pageTextFromItems, visibleSize } from "../markdown/extract";
import { pageLines } from "../markdown/layout";
import { joinLine } from "../markdown/structure";
import type { Line, TextPiece } from "../markdown/types";
import { figureRegions } from "../docx/convert";
import { fontInfo } from "../docx/fonts";
import { readGraphics, type OperatorListLike } from "../docx/graphics";
import { findTables, type Table } from "../docx/tables";
import { findRuleTables } from "./rules";
import { MIN_TEXT_SIZE, findTextGrids, withoutLineNumbers } from "./grid";
import { cellValue, cleanText, columnRule, joinCellLines, decideDateOrder, decideMark, looksNumeric, type DateOrder, type DecimalMark } from "./values";
import { sheetNames, sheetToCsv, writeXlsx, type Merge, type SheetCell, type SheetModel } from "./writer";

/**
 * PDF to Excel. Tables come from three detectors: ruled grids and rule-bounded (booktabs) tables
 * from the Word export (`docx/tables.ts`), and text aligned in columns without any rule
 * (`grid.ts`). A table that goes on over a page break (same columns, header repeated or not) is
 * joined into one. Cells become numbers, dates or text (`values.ts`), and the workbook is written
 * by `writer.ts`, one sheet per table, per page, or one for everything.
 */

interface ObjStore {
  get(id: string, callback: (data: unknown) => void): unknown;
}

export interface XlsxPageLike {
  view: number[];
  rotate: number;
  getTextContent(): Promise<{ items: ReadonlyArray<object> }>;
  getOperatorList(): Promise<OperatorListLike>;
  commonObjs: ObjStore;
  cleanup?(): void;
}

export interface XlsxDocLike {
  numPages: number;
  getPage(n: number): Promise<XlsxPageLike>;
}

export type SheetLayout = "table" | "page" | "single";

/** Sheet names and title rows, in the language of the page. */
export interface SheetLabels {
  /** "Page 3, table 2". */
  table: (page: number, index: number) => string;
  /** "Page 3". */
  page: (page: number) => string;
  /** The one sheet of "Everything on one sheet". */
  single: string;
  /** The sheet of text outside tables (one sheet per table). */
  text: string;
}

export interface XlsxOptions {
  /** pdf.js `OPS` (passed in so this module does not import pdf.js). */
  OPS: Record<string, number>;
  layout?: SheetLayout;
  /** Lines outside tables in column A, in reading order (default false). */
  includeText?: boolean;
  /** Numbers and dates as real values (default true); off, every cell is text. */
  numbers?: boolean;
  /** Language of the page: settles "03/04/2026" (fr: day first) when the document does not. */
  locale?: "en" | "fr";
  labels: SheetLabels;
  /** Workbook title (document properties). */
  title?: string;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  yieldToUi?: () => Promise<void>;
}

export interface CsvFile {
  name: string;
  text: string;
}

export interface XlsxResult {
  /** The .xlsx file; empty when there is nothing to write (a scan, or no table with text left out). */
  bytes: Uint8Array;
  /** One CSV per sheet, named after it. */
  csv: CsvFile[];
  pages: number;
  tables: number;
  /** Rows of all tables (header rows included). */
  rows: number;
  sheets: number;
  /** The first table's first rows (as written in the PDF), its row count, and whether its first row is a header. */
  preview: { rows: string[][]; total: number; header: boolean } | null;
  /** No text came out (a scan). */
  empty: boolean;
  /** Text, but no table was found. */
  noTables: boolean;
}

/** A table row: one text per column, which cells are bold, its baseline and font size. */
export interface XRow {
  cells: string[];
  bold: boolean[];
  /** Baselines of its first and last lines (a ruled row can hold several). */
  top: number;
  y: number;
  size: number;
}

/** One table, whatever found it. */
export interface XTable {
  page: number;
  /** Last page it runs over (joined tables). */
  lastPage: number;
  y0: number;
  y1: number;
  ncols: number;
  /** Gutters between columns, for the page-break join: [left, right] (a rule: both equal). */
  gutters: [number, number][];
  rows: XRow[];
  merges: Merge[];
  /** The first row is a header. */
  header: boolean;
  /** What found it: a ruled grid, horizontal rules only (booktabs), or text in columns. */
  kind: "grid" | "rules" | "text";
}

/** A ruled grid has text in at least this share of its cells (chart frames have far less). */
export const MIN_GRID_FILL = 0.35;
/** The preview shows this many rows. */
export const PREVIEW_ROWS = 20;
/** Gutters of two tables on consecutive pages this close (share of the page width) are the same columns. */
export const JOIN_TOLERANCE = 0.02;
/** Two tables on a page this close (x font size) with the same columns are one (a header between rules over a body without). */
export const STACK_GAP = 2.6;
/** Header lines under the first one (a header set over two or three lines) are this close (x font size). */
export const HEADER_LINE_GAP = 1.6;

const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function aborted(): Error {
  const e = new Error("Conversion cancelled");
  e.name = "AbortError";
  return e;
}

function getObject(store: ObjStore, id: string, ms: number): Promise<unknown> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    try {
      store.get(id, (data) => {
        clearTimeout(timer);
        resolve(data);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/** The text of a few pieces read like a little page, its lines joined. */
function piecesText(pieces: TextPiece[], size: { width: number; height: number }, page: number): string {
  if (!pieces.length) return "";
  const lines = pageLines({ width: size.width, height: size.height, pieces }, page);
  let text = "";
  lines.forEach((l, i) => (text = i ? joinLine(text, lines[i - 1], l.text) : l.text));
  return cleanText(text);
}

/**
 * The first row is a header when it is styled apart (bold over a non-bold body, or another size), or
 * when it is all text above columns of numbers or dates.
 */
export function hasHeader(rows: { cells: string[]; bold: boolean[] }[]): boolean {
  if (rows.length < 2) return false;
  const [first, ...body] = rows;
  const filled = first.cells.map((c, k) => (c ? k : -1)).filter((k) => k >= 0);
  if (!filled.length || filled.some((k) => looksNumeric(first.cells[k]))) return false;
  const boldFirst = filled.every((k) => first.bold[k]);
  const bodyCells = body.flatMap((r) => r.cells.map((c, k) => (c ? r.bold[k] : null)).filter((b) => b !== null));
  if (boldFirst && bodyCells.filter(Boolean).length < 0.5 * bodyCells.length) return true;
  // All text above a column whose body is mostly numbers or dates.
  const ncols = first.cells.length;
  return Array.from({ length: ncols }, (_, k) => k).some((k) => {
    const cells = body.map((r) => r.cells[k]).filter(Boolean);
    return cells.length >= 2 && cells.filter(looksNumeric).length >= 0.6 * cells.length;
  });
}

/** A ruled or booktabs table as rows of text, merged cells kept. */
function fromRuled(t: Table, page: number, size: { width: number; height: number }, isBold: (p: TextPiece) => boolean): XTable {
  const ncols = t.cols.length - 1;
  const rows: XRow[] = Array.from({ length: t.rows }, () => ({ cells: Array<string>(ncols).fill(""), bold: Array<boolean>(ncols).fill(false), top: 0, y: 0, size: 0 }));
  const merges: Merge[] = [];
  const rowPieces: TextPiece[][] = rows.map(() => []);
  for (const c of t.cells) {
    const pieces = c.pieces.filter((p) => p.str.trim());
    rows[c.row].cells[c.col] = piecesText(pieces, size, page);
    rows[c.row].bold[c.col] = pieces.length > 0 && pieces.every(isBold);
    rowPieces[c.row].push(...pieces);
    if (c.span > 1) merges.push({ row: c.row, col: c.col, span: c.span });
  }
  rows.forEach((r, i) => {
    r.top = Math.min(...rowPieces[i].map((p) => p.y));
    r.y = Math.max(...rowPieces[i].map((p) => p.y));
    r.size = median(rowPieces[i].map((p) => p.size));
  });
  // Rows left empty (a blank band between rules) say nothing.
  const keep = rows.map((r) => r.cells.some(Boolean));
  const index = keep.map((_, i) => keep.slice(0, i).filter(Boolean).length);
  const kept = rows.filter((_, i) => keep[i]);
  return {
    page,
    lastPage: page,
    y0: t.y0,
    y1: t.y1,
    ncols,
    gutters: t.cols.slice(1, -1).map((x) => [x, x] as [number, number]),
    rows: kept,
    merges: merges.filter((m) => keep[m.row]).map((m) => ({ ...m, row: index[m.row] })),
    header: hasHeader(kept),
    kind: t.ruled ? "grid" : "rules",
  };
}

const median = (v: number[]) => {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};

/** Merges after removing rows `from` to `to` (excluded) of a table: those on the removed rows go. */
const shiftMerges = (merges: Merge[], from: number, to: number) =>
  merges.filter((m) => m.row < from || m.row >= to).map((m) => (m.row >= to ? { ...m, row: m.row - (to - from) } : m));

/** Cells of `extra` added to `row`, column by column (a space between). */
function foldInto(row: XRow, extra: XRow) {
  extra.cells.forEach((c, k) => {
    if (!c) return;
    row.bold[k] = row.cells[k] ? row.bold[k] && extra.bold[k] : extra.bold[k];
    row.cells[k] = joinCellLines(row.cells[k], c);
  });
  row.y = Math.max(row.y, extra.y);
}

/**
 * A header set over two to four lines ("Res." over "level") becomes one header row: lines right under
 * the header row with no number or date, closer than 1.6 em, until two lines in a row have text in
 * the first column or a line fills every column (the body).
 */
export function foldHeaderLines(t: XTable): void {
  if (!t.header || t.ncols < 2) return;
  let k = 1;
  while (k < Math.min(4, t.rows.length - 1)) {
    const r = t.rows[k];
    const gap = r.top - t.rows[k - 1].y;
    // Two lines in a row with text in the first column: the body has begun.
    // A line that fills every column is a body row too (header lines under the first are sparse).
    const body = (!!r.cells[0] && !!t.rows[k - 1].cells[0]) || r.cells.every(Boolean);
    if (body || r.cells.some(looksNumeric) || !(gap > 0 && gap <= HEADER_LINE_GAP * r.size) || t.merges.some((m) => m.row === k)) break;
    k++;
  }
  if (k === 1) return;
  for (const r of t.rows.slice(1, k)) foldInto(t.rows[0], r);
  t.rows.splice(1, k - 1);
  t.merges = shiftMerges(t.merges, 1, k);
}

/**
 * Lines of a rule-bounded table that only carry on the text of the row above (a wrapped cell): empty in
 * the first column, no number or date, text only in columns the row above fills, at most half of
 * them, closer than 1.5 em; or a line where every cell goes on (lowercase start, or a word cut by a
 * hyphen above), as in a question and answer table. Ruled grids keep each cell's lines together already, and text grids fold
 * their wrapped lines when they are found.
 */
export function foldWrappedLines(t: XTable): void {
  if (t.kind !== "rules" || t.ncols < 2) return;
  const out: XRow[] = [];
  const at = new Map<number, number>();
  t.rows.forEach((r, i) => {
    const prev = out[out.length - 1];
    const filled = r.cells.map((c, k) => (c ? k : -1)).filter((k) => k >= 0);
    const close = !!prev && !(t.header && out.length === 1) && r.top - prev.y > 0 && r.top - prev.y <= 1.5 * r.size && !t.merges.some((m) => m.row === i);
    // A few cells carrying on the text above...
    const some =
      !r.cells[0] && filled.length > 0 && filled.length <= Math.max(1, Math.floor((t.ncols - 1) / 2)) && filled.every((k) => prev?.cells[k] && !looksNumeric(r.cells[k]));
    // ...or every cell of the line visibly going on (a question and its answer wrapping side by side,
    // or the end of a question alone):
    // each starts in lowercase or follows a word cut by a hyphen.
    const all =
      filled.length >= 1 &&
      filled.every((k) => prev?.cells[k] && !looksNumeric(r.cells[k]) && (/^\p{Ll}/u.test(r.cells[k]) || /\p{L}-$/u.test(prev.cells[k])));
    const wrapped = close && (some || all);
    if (wrapped) foldInto(prev, r);
    else {
      at.set(i, out.length);
      out.push(r);
    }
  });
  t.merges = t.merges.filter((m) => at.has(m.row)).map((m) => ({ ...m, row: at.get(m.row)! }));
  t.rows = out;
}

/** Merges that would now hide text (folding put some in a column a merge covers) are dropped. */
export function dropHidingMerges(t: XTable): void {
  t.merges = t.merges.filter((m) => !t.rows[m.row]?.cells.slice(m.col + 1, m.col + m.span).some(Boolean));
}

/** Every cell of the table is text (no number, no date): a header set apart from its body, for instance. */
const allText = (t: XTable) => t.rows.every((r) => !r.cells.some(looksNumeric));

const gutterDistance = (a: [number, number], b: [number, number]) => Math.max(0, b[0] - a[1], a[0] - b[1]);
const sameRow = (a: string[], b: string[]) => a.length === b.length && a.every((c, i) => cleanText(c).toLowerCase() === cleanText(b[i]).toLowerCase());

/**
 * Tables that go on over a page break, joined: the last table of a page and the first of the next
 * with the same number of columns, gutters within 2 % of the page width, and either the same header
 * (the repeat is dropped) or no header on the second part.
 */
export function joinAcrossPages(tables: XTable[], widths: number[]): XTable[] {
  const out: XTable[] = [];
  for (const t of tables) {
    const prev = out[out.length - 1];
    // Tables come in page order, top down: `prev` is the last one of its page.
    const firstOnPage = !tables.some((x) => x.page === t.page && x.y0 < t.y0);
    const w = widths[t.page] ?? 600;
    const fits =
      prev &&
      firstOnPage &&
      t.page === prev.lastPage + 1 &&
      t.ncols === prev.ncols &&
      t.gutters.every((g, i) => gutterDistance(g, prev.gutters[i]) <= JOIN_TOLERANCE * w) &&
      (!t.header || (prev.header && sameRow(t.rows[0].cells, prev.rows[0].cells)));
    if (!fits) {
      out.push({ ...t, rows: [...t.rows], merges: [...t.merges] });
      continue;
    }
    const drop = t.header ? 1 : 0;
    const offset = prev.rows.length - drop;
    prev.rows.push(...t.rows.slice(drop));
    prev.merges.push(...t.merges.filter((m) => m.row >= drop).map((m) => ({ ...m, row: m.row + offset })));
    prev.lastPage = t.page;
    prev.y1 = t.y1;
  }
  return out;
}

interface PageContent {
  tables: XTable[];
  /** Lines outside tables, in reading order. */
  lines: Line[];
}

/** Columns that line up: the same count and gutters within 2 % of the page width. */
const sameColumns = (a: XTable, b: XTable, width: number) =>
  a.ncols === b.ncols && a.gutters.every((g, i) => gutterDistance(g, b.gutters[i]) <= JOIN_TOLERANCE * width);

/**
 * A header's column gaps sit over the body's columns one for one: each between the middles of the two
 * body columns it separates (header text is centred or right-aligned, so its gaps are not the body's).
 */
function headerOver(header: XTable, body: XTable): boolean {
  if (header.ncols !== body.ncols) return false;
  const g = body.gutters;
  const middle = (k: number) => (k <= 0 ? -Infinity : k >= body.ncols - 1 ? Infinity : (g[k - 1][1] + g[k][0]) / 2);
  return header.gutters.every(([lo, hi], i) => (lo + hi) / 2 > middle(i) && (lo + hi) / 2 < middle(i + 1));
}

/**
 * Tables right above one another on a page with the same columns are one: a header between rules
 * over a body left without its closing rule (a long table that goes on over the page), for instance.
 * An upper part with no number or date is a header: its lines become one header row.
 */
export function joinStacked(tables: XTable[], width: number): XTable[] {
  const out: XTable[] = [];
  for (const t of [...tables].sort((a, b) => a.y0 - b.y0)) {
    const prev = out[out.length - 1];
    const size = prev ? median(prev.rows.map((r) => r.size)) || 10 : 10;
    const headerPart = prev && allText(prev) && prev.rows.length <= 4;
    const fits =
      prev &&
      t.page === prev.page &&
      t.y0 - prev.y1 <= STACK_GAP * size &&
      (sameColumns(prev, t, width) || (headerPart && headerOver(prev, t))) &&
      (!t.header || (prev.header && sameRow(t.rows[0].cells, prev.rows[0].cells)) || headerPart);
    if (!fits) {
      out.push(t);
      continue;
    }
    if (headerPart && prev.rows.length > 1) {
      for (const r of prev.rows.slice(1)) foldInto(prev.rows[0], r);
      prev.rows.splice(1);
      prev.merges = shiftMerges(prev.merges, 1, Infinity);
    }
    if (headerPart) prev.header = true;
    const drop = t.header && prev.header && sameRow(t.rows[0].cells, prev.rows[0].cells) ? 1 : 0;
    const offset = prev.rows.length - drop;
    prev.rows.push(...t.rows.slice(drop));
    prev.merges.push(...t.merges.filter((m) => m.row >= drop).map((m) => ({ ...m, row: m.row + offset })));
    // The lower part's gutters are the body's (text in columns is more telling than a header's gaps).
    if (headerPart) prev.gutters = t.gutters;
    prev.y1 = t.y1;
    if (headerPart) prev.kind = t.kind;
  }
  return out;
}

/** Read every page: its tables and the lines left outside them. */
export async function readPages(doc: XlsxDocLike, opts: XlsxOptions): Promise<{ pages: PageContent[]; widths: number[]; chars: number }> {
  const { OPS, onProgress, signal, yieldToUi = macrotask } = opts;
  const bold = new Map<string, boolean>();
  const pages: PageContent[] = [];
  const widths: number[] = [];
  let chars = 0;
  for (let n = 1; n <= doc.numPages; n++) {
    if (signal?.aborted) throw aborted();
    const page = await doc.getPage(n);
    const geometry = { view: page.view as [number, number, number, number], rotate: page.rotate };
    const size = visibleSize(geometry);
    widths.push(size.width);
    const content = await page.getTextContent();
    const ops = await page.getOperatorList();
    const graphics = readGraphics(ops, OPS, geometry);
    // Fonts are loaded once the operator list is built; their PostScript names say bold.
    for (const it of content.items as ReadonlyArray<{ fontName?: string }>) {
      if (!it.fontName || bold.has(it.fontName)) continue;
      const font = (await getObject(page.commonObjs, it.fontName, 1000)) as { name?: string } | null;
      bold.set(it.fontName, fontInfo(font?.name).bold);
    }
    const isBold = (p: TextPiece) => !!p.font && !!bold.get(p.font);
    const text = pageTextFromItems(content.items, geometry);
    chars += text.pieces.reduce((s, p) => s + p.str.replace(/\s+/g, "").length, 0);

    // Charts and diagrams: their gridlines are no ruled table, their labels (axis ticks, legends) no text table.
    const figures = figureRegions(graphics.art, graphics.images, size);
    const inFigure = (p: TextPiece) =>
      figures.some((f) => p.x + p.width / 2 >= f.x0 && p.x + p.width / 2 <= f.x1 && p.y - 0.3 * p.size >= f.y0 && p.y - 0.3 * p.size <= f.y1);
    const figureShare = (r: { x0: number; y0: number; x1: number; y1: number }) => {
      const area = Math.max(1e-6, (r.x1 - r.x0) * (r.y1 - r.y0));
      return figures.reduce((s, f) => s + Math.max(0, Math.min(r.x1, f.x1) - Math.max(r.x0, f.x0)) * Math.max(0, Math.min(r.y1, f.y1) - Math.max(r.y0, f.y0)), 0) / area;
    };
    const filledShare = (t: Table) => t.cells.filter((c) => c.pieces.some((p) => p.str.trim())).length / Math.max(1, t.cells.length);
    // A ruled grid with text in under a third of its cells is the frame and gridlines of a chart: its
    // labels are no table either.
    const all = findTables(text.pieces, graphics.segments, graphics.fills, size, findRuleTables).tables;
    const charts = all.filter((t) => t.ruled && filledShare(t) < MIN_GRID_FILL);
    const found = all.filter((t) => figureShare(t) < 0.5 && !charts.includes(t));
    figures.push(...charts.map((t) => ({ x0: t.x0 - 4, y0: t.y0 - 4, x1: t.x1 + 4, y1: t.y1 + 4 })));
    const taken = new Set<TextPiece>(found.flatMap((t) => t.cells.flatMap((c) => c.pieces)));
    const tables = found
      .map((t) => fromRuled(t, n - 1, size, isBold))
      .filter((t) => t.rows.length >= 2 && t.ncols >= 2 && median(t.rows.map((r) => r.size)) >= MIN_TEXT_SIZE);
    const rest = text.pieces.filter((p) => !taken.has(p));
    for (const g of findTextGrids(withoutLineNumbers(rest, size.width).filter((p) => !inFigure(p)), isBold)) {
      const rows = g.rows.map((r) => ({ cells: r.cells, bold: r.cells.map(() => r.bold), top: r.y, y: r.y, size: r.size }));
      tables.push({ page: n - 1, lastPage: n - 1, y0: g.y0, y1: g.y1, ncols: g.gutters.length + 1, gutters: g.gutters, rows, merges: [], header: hasHeader(rows), kind: "text" });
      g.pieces.forEach((p) => taken.add(p));
    }
    for (const t of tables) {
      foldHeaderLines(t);
      foldWrappedLines(t);
    }
    const joined = joinStacked(tables, size.width);
    for (const t of joined) t.header ||= hasHeader(t.rows);
    const lines = opts.includeText ? pageLines({ ...text, pieces: text.pieces.filter((p) => !taken.has(p)) }, n - 1) : [];
    pages.push({ tables: joined, lines });
    page.cleanup?.();
    onProgress?.(n, doc.numPages);
    await yieldToUi();
  }
  return { pages, widths, chars };
}

/** How every table column reads its cells: decided per column, then by the document, then by the language. */
function rules(tables: XTable[], locale: "en" | "fr") {
  const body = (t: XTable, k: number) => t.rows.slice(t.header ? 1 : 0).map((r) => r.cells[k]).filter(Boolean);
  const all = tables.flatMap((t) => Array.from({ length: t.ncols }, (_, k) => body(t, k))).flat();
  // No decimal mark anywhere in the document: none is guessed ("1,234" stays text), only day order
  // falls back on the page language.
  const fallback: { mark: DecimalMark | null; order: DateOrder } = {
    mark: decideMark(all),
    order: decideDateOrder(all) ?? (locale === "fr" ? "dmy" : "mdy"),
  };
  return new Map(tables.map((t) => [t, Array.from({ length: t.ncols }, (_, k) => columnRule(body(t, k), fallback))]));
}

/** Rows of a table as sheet cells, from `row0` on a sheet. */
function tableCells(t: XTable, colRules: ReturnType<typeof columnRule>[] | null): (SheetCell | null)[][] {
  return t.rows.map((r, i) =>
    r.cells.map((text, k) => {
      const head = t.header && i === 0;
      if (!text && !head) return null;
      return { value: cellValue(text, head ? null : (colRules?.[k] ?? null)), bold: head || r.bold[k] };
    }),
  );
}

/** Convert a PDF's tables into a workbook (and one CSV per sheet). */
export async function pdfToXlsx(doc: XlsxDocLike, opts: XlsxOptions): Promise<XlsxResult> {
  const { layout = "table", includeText = false, numbers = true, locale = "en", labels, signal } = opts;
  const { pages, widths, chars } = await readPages(doc, opts);
  if (signal?.aborted) throw aborted();
  const empty = chars < 20;
  const perPage = pages.map((p) => p.tables);
  const tables = layout === "page" ? perPage.flat() : joinAcrossPages(perPage.flat(), widths);
  tables.forEach(dropHidingMerges);
  const colRules = numbers ? rules(tables, locale) : null;
  // "Page N, table M": M counts the tables that start on page N.
  const indexOnPage = new Map(tables.map((t) => [t, tables.filter((x) => x.page === t.page && x.y0 < t.y0).length + 1]));
  const title = (t: XTable) => labels.table(t.page + 1, indexOnPage.get(t)!);

  const sheets: SheetModel[] = [];
  const textRow = (l: Line): (SheetCell | null)[] => [{ value: { kind: "text", text: cleanText(l.text) } }];
  if (layout === "table") {
    for (const t of tables)
      sheets.push({ name: title(t), rows: tableCells(t, colRules?.get(t) ?? null), merges: t.merges, freezeRows: t.header ? 1 : 0 });
    if (includeText) {
      const rows = pages.flatMap((p) => p.lines.map(textRow));
      if (rows.length) sheets.push({ name: labels.text, rows, freeText: new Set(rows.map((_, i) => i)) });
    }
  } else {
    // Tables (each under a bold title row, then an empty row) and text lines in reading order.
    const stacks: { name: string; sheet: SheetModel }[] = [];
    const sheetFor = (page: number) => {
      const name = layout === "page" ? labels.page(page + 1) : labels.single;
      let s = stacks.find((x) => x.name === name);
      if (!s) stacks.push((s = { name, sheet: { name, rows: [], merges: [], freeText: new Set() } }));
      return s.sheet;
    };
    const placed = new Set<XTable>();
    const putTable = (sheet: SheetModel, t: XTable) => {
      placed.add(t);
      if (sheet.rows.length) sheet.rows.push([]);
      sheet.freeText!.add(sheet.rows.length);
      sheet.rows.push([{ value: { kind: "text", text: title(t) }, bold: true }]);
      const at = sheet.rows.length;
      sheet.rows.push(...tableCells(t, colRules?.get(t) ?? null));
      sheet.merges!.push(...t.merges.map((m) => ({ ...m, row: m.row + at })));
      sheet.rows.push([]);
    };
    pages.forEach((p, i) => {
      const mine = tables.filter((t) => t.page === i);
      for (const l of p.lines) {
        for (const t of mine) if (!placed.has(t) && t.y0 < l.y - l.size) putTable(sheetFor(i), t);
        const sheet = sheetFor(i);
        sheet.freeText!.add(sheet.rows.length);
        sheet.rows.push(textRow(l));
      }
      for (const t of mine) if (!placed.has(t)) putTable(sheetFor(i), t);
    });
    for (const { sheet } of stacks) {
      while (sheet.rows.length && !sheet.rows[sheet.rows.length - 1].length) sheet.rows.pop();
      if (sheet.rows.length) sheets.push(sheet);
    }
  }

  const first = tables[0];
  const preview = first ? { rows: first.rows.slice(0, PREVIEW_ROWS).map((r) => r.cells), total: first.rows.length, header: first.header } : null;
  const stats = { pages: doc.numPages, tables: tables.length, rows: tables.reduce((s, t) => s + t.rows.length, 0), preview, empty, noTables: !empty && !tables.length };
  if (empty || !sheets.length) return { ...stats, bytes: new Uint8Array(0), csv: [], sheets: 0 };
  const bytes = await writeXlsx(sheets, opts.title);
  if (signal?.aborted) throw aborted();
  const names = sheetNames(sheets.map((s) => s.name));
  return { ...stats, bytes, csv: sheets.map((s, i) => ({ name: names[i], text: sheetToCsv(s) })), sheets: sheets.length };
}
