import { pageTextFromItems, visibleSize } from "../markdown/extract";
import { pageLines } from "../markdown/layout";
import { bodySize, buildBlocks, dropHeadersFooters, isPageNumber, joinLine, listMarker } from "../markdown/structure";
import type { Block, Line, StyleSpan, TextPiece } from "../markdown/types";
import { TIMES, fontInfo, lineHeightEm, type FontInfo } from "./fonts";
import { itemColors, readGraphics, type OperatorListLike, type Rect } from "./graphics";
import { hyphenatedCompounds, keepHyphenRule } from "./hyphens";
import { linkPieces, readLinks } from "./links";
import { encodePng, type RawKind } from "./png";
import { findTables, type Table } from "./tables";
import {
  writeDocx,
  type DocCell,
  type DocModel,
  type DocParagraph,
  type DocRun,
  type DocTable,
  type ListDef,
  type NumberFormat,
  type Section,
} from "./ooxml";

/**
 * PDF to Word. The Markdown pipeline gives the flow (lines, reading order, headings, paragraphs,
 * lists); this module adds what Word needs on top: fonts, weight, slant, size and colour of every run,
 * web links, paragraph geometry (alignment, indents, spacing), images and ruled tables placed in the
 * flow, page size and margins, optional page breaks, a page-number footer. Equations and complex
 * layouts are approximated (their text is kept, not their typesetting).
 */

interface ObjStore {
  get(id: string, callback: (data: unknown) => void): unknown;
}

export interface DocxPageLike {
  view: number[];
  rotate: number;
  getTextContent(): Promise<{ items: ReadonlyArray<object> }>;
  getOperatorList(): Promise<OperatorListLike>;
  /** Link annotations become hyperlinks when given. */
  getAnnotations?(): Promise<ReadonlyArray<object>>;
  objs: ObjStore;
  commonObjs: ObjStore & { has?(id: string): boolean };
  cleanup?(): void;
}

export interface DocxDocLike {
  numPages: number;
  getPage(n: number): Promise<DocxPageLike>;
}

export interface DocxOptions {
  /** pdf.js `OPS` (passed in so this module does not import pdf.js). */
  OPS: Record<string, number>;
  /** Line heights set exactly to the PDF's baseline distances (default true) rather than as a multiple of single. */
  exactLines?: boolean;
  /** A page break where the PDF started a new page (default false: the text flows on). */
  pageBreaks?: boolean;
  /** Pictures and vector figures (default true). */
  images?: boolean;
  /** Ruled tables as Word tables (default true); off, their text becomes paragraphs. */
  tables?: boolean;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  yieldToUi?: () => Promise<void>;
  /** File bytes for an image pdf.js handed over as an ImageBitmap (browsers); those images are skipped without it. */
  encodeBitmap?: (bitmap: unknown) => Promise<EncodedImage | null>;
  /**
   * PNG of a region of a page (visible space, points), rendered at `scale` px per point. Given, vector
   * figures (charts, diagrams) become pictures and the text inside them is dropped from the flow;
   * without it their labels come out as stray paragraphs.
   */
  renderRegion?: (page: DocxPageLike, region: Rect, scale: number) => Promise<Uint8Array | null>;
  /** Called once a page's figures are done: whatever `renderRegion` kept for that page can go. */
  releasePage?: (page: DocxPageLike) => void;
}

export interface EncodedImage {
  bytes: Uint8Array;
  ext: "png" | "jpeg";
}

export interface DocxResult {
  bytes: Uint8Array;
  pages: number;
  paragraphs: number;
  tables: number;
  images: number;
  /** No text came out (a scan): nothing worth a document. */
  empty: boolean;
}

interface PlacedImage extends Rect {
  page: number;
  media: number;
  column: Line["column"];
}

interface PlacedTable extends Table {
  page: number;
  column: Line["column"];
  /** Each cell's lines (laid out like a little page). */
  cellLines: Map<number, Line[]>;
}

/**
 * Vector figures: boxes of curved or many-sided paths that lie close together (30 pt), joined with the
 * images they touch, kept when they cover at least 1 % of the page and less than 80 % of its height.
 */
export function figureRegions(art: Rect[], images: Rect[], page: { width: number; height: number }): Rect[] {
  const pad = 30;
  const near = (a: Rect, b: Rect) => a.x0 - pad <= b.x1 && b.x0 - pad <= a.x1 && a.y0 - pad <= b.y1 && b.y0 - pad <= a.y1;
  let boxes = art
    .map((r) => ({ x0: Math.max(0, r.x0), y0: Math.max(0, r.y0), x1: Math.min(page.width, r.x1), y1: Math.min(page.height, r.y1), n: 1 }))
    .filter((r) => r.x1 > r.x0 && r.y1 > r.y0);
  let merged = true;
  while (merged) {
    merged = false;
    const out: typeof boxes = [];
    for (const b of boxes) {
      const o = out.find((x) => near(x, b));
      if (o) {
        o.x0 = Math.min(o.x0, b.x0);
        o.y0 = Math.min(o.y0, b.y0);
        o.x1 = Math.max(o.x1, b.x1);
        o.y1 = Math.max(o.y1, b.y1);
        o.n += b.n;
        merged = true;
      } else out.push({ ...b });
    }
    boxes = out;
  }
  const area = page.width * page.height;
  return boxes
    .filter((b) => b.n >= 3 && (b.x1 - b.x0) * (b.y1 - b.y0) >= 0.01 * area && b.y1 - b.y0 < 0.8 * page.height)
    .map((b) => {
      const r = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
      for (const im of images)
        if (near(r, im)) {
          r.x0 = Math.min(r.x0, im.x0);
          r.y0 = Math.min(r.y0, im.y0);
          r.x1 = Math.max(r.x1, im.x1);
          r.y1 = Math.max(r.y1, im.y1);
        }
      // Labels sit just outside the drawing (axis titles): a little margin.
      return { x0: Math.max(0, r.x0 - 4), y0: Math.max(0, r.y0 - 4), x1: Math.min(page.width, r.x1 + 4), y1: Math.min(page.height, r.y1 + 4) };
    });
}

const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function aborted(): Error {
  const e = new Error("Conversion cancelled");
  e.name = "AbortError";
  return e;
}

function getObject(store: ObjStore, id: string, ms = 5000): Promise<unknown> {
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

function percentile(values: number[], q: number): number {
  if (!values.length) return 0;
  const v = [...values].sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.max(0, Math.round(q * (v.length - 1))))];
}

const median = (values: number[]) => percentile(values, 0.5);

/**
 * A page set in two columns: at least 3 lines on each side (running heads and feet aside), each column
 * over a fifth of the page wide, of about the same width (ratio 0.6 to 1.67), and side by side: their
 * vertical extents overlap by more than half of the shorter one.
 */
export function isColumnPage(lines: Line[], width: number): boolean {
  const side = (c: Line["column"]) => lines.filter((l) => l.column === c && !l.zone);
  const [L, R] = [side("left"), side("right")];
  if (L.length < 3 || R.length < 3) return false;
  const span = (xs: Line[]) => percentile(xs.map((l) => l.x1), 0.9) - percentile(xs.map((l) => l.x0), 0.1);
  const [wl, wr] = [span(L), span(R)];
  const extent = (xs: Line[]) => [Math.min(...xs.map((l) => l.y - l.size)), Math.max(...xs.map((l) => l.y))];
  const [[la, lb], [ra, rb]] = [extent(L), extent(R)];
  const overlap = Math.min(lb, rb) - Math.max(la, ra);
  return wl > 0.2 * width && wr > 0.2 * width && wl / wr > 0.6 && wl / wr < 1.67 && overlap > 0.5 * Math.min(lb - la, rb - ra);
}

/**
 * On a column page, one or two lines at the head of the left column that sit above the whole right
 * column (a section heading over both columns) are read across the page.
 */
function spanHeads(lines: Line[]): Line[] {
  const right = lines.filter((l) => l.column === "right" && !l.zone);
  if (!right.length) return lines;
  const top = Math.min(...right.map((l) => l.y - l.size));
  const heads = lines.filter((l) => l.column === "left" && !l.zone && l.y < top - 0.5 * l.size);
  if (!heads.length || heads.length > 2) return lines;
  return lines.map((l) => (heads.includes(l) ? { ...l, column: "full" as const } : l));
}

/** Where a rectangle sits on a page whose lines are split in columns. */
function columnOf(r: Rect, split: number | null): Line["column"] {
  if (split === null) return "full";
  if (r.x1 <= split + 2) return "left";
  if (r.x0 >= split - 2) return "right";
  return "full";
}

export async function pdfToDocx(doc: DocxDocLike, opts: DocxOptions): Promise<DocxResult> {
  const { OPS, pageBreaks = false, exactLines = true, images: wantImages = true, tables: wantTables = true, onProgress, signal, yieldToUi = macrotask } = opts;
  const fonts = new Map<string, FontInfo>();
  const media: DocModel["media"] = [];
  const mediaById = new Map<string, number>();
  const pagesLines: Line[][] = [];
  const placedImages: PlacedImage[] = [];
  const placedTables: PlacedTable[] = [];
  const sizes: { width: number; height: number }[] = [];

  for (let n = 1; n <= doc.numPages; n++) {
    if (signal?.aborted) throw aborted();
    const page = await doc.getPage(n);
    const geometry = { view: page.view as [number, number, number, number], rotate: page.rotate };
    const size = visibleSize(geometry);
    sizes.push(size);
    const content = await page.getTextContent();
    const ops = await page.getOperatorList();
    const graphics = readGraphics(ops, OPS, geometry);

    // Fonts are loaded once the operator list is built; their PostScript names give weight and slant.
    const items = content.items as ReadonlyArray<{ str?: string; fontName?: string; color?: string }>;
    for (const it of items) {
      if (!it.fontName || fonts.has(it.fontName)) continue;
      const font = (await getObject(page.commonObjs, it.fontName, 1000)) as { name?: string } | null;
      fonts.set(it.fontName, fontInfo(font?.name));
    }
    const colors = itemColors(items, graphics);
    const decorated = items.map((it, i) => (colors[i] ? { ...it, color: colors[i] } : it));
    const text = pageTextFromItems(decorated, geometry);
    const annotations = page.getAnnotations ? await page.getAnnotations().catch(() => []) : [];
    text.pieces = linkPieces(text.pieces, readLinks(annotations, geometry));

    let pieces: TextPiece[] = text.pieces;
    let tables: Table[] = [];
    if (wantTables) ({ tables, rest: pieces } = findTables(text.pieces, graphics.segments, graphics.fills, size));
    // Figures are rendered first: only those that came out as a picture take their text and images
    // out of the flow (a failed render keeps them, as without `renderRegion`).
    const figures: { region: Rect; png: Uint8Array }[] = [];
    if (opts.renderRegion && wantImages) {
      try {
        for (const region of figureRegions(graphics.art, graphics.images, size)) {
          const png = await opts.renderRegion(page, region, 2).catch(() => null);
          if (png?.length) figures.push({ region, png });
        }
      } finally {
        opts.releasePage?.(page);
      }
    }
    if (figures.length) {
      const inFigure = (p: TextPiece) =>
        figures.some(({ region: f }) => p.x + p.width / 2 >= f.x0 && p.x + p.width / 2 <= f.x1 && p.y - 0.3 * p.size >= f.y0 && p.y - 0.3 * p.size <= f.y1);
      pieces = pieces.filter((p) => !inFigure(p));
    }
    const lines = pageLines({ ...text, pieces }, n - 1);
    pagesLines.push(lines);

    const lefts = lines.filter((l) => l.column === "left");
    const split = lefts.length >= 3 ? median(lefts.map((l) => l.blockRight)) : null;
    for (const t of tables) {
      const cellLines = new Map<number, Line[]>();
      t.cells.forEach((c, i) => cellLines.set(i, c.pieces.length ? pageLines({ width: size.width, height: size.height, pieces: c.pieces }, n - 1) : []));
      placedTables.push({ ...t, page: n - 1, column: columnOf(t, split), cellLines });
    }

    for (const { region: f, png } of figures) {
      const index = media.push({ bytes: png, ext: "png" }) - 1;
      placedImages.push({ ...f, page: n - 1, media: index, column: columnOf(f, split) });
    }
    const inFigure = (r: Rect) => figures.some(({ region: f }) => r.x0 >= f.x0 - 2 && r.x1 <= f.x1 + 2 && r.y0 >= f.y0 - 2 && r.y1 <= f.y1 + 2);
    if (wantImages) {
      for (const img of graphics.images.filter((im) => !inFigure(im))) {
        const w = img.x1 - img.x0;
        const h = img.y1 - img.y0;
        if (w < 6 || h < 6 || img.x1 < 0 || img.y1 < 0 || img.x0 > size.width || img.y0 > size.height) continue;
        let index = img.inline ? undefined : mediaById.get(img.id);
        if (index === undefined) {
          const store = img.id.startsWith("g_") ? page.commonObjs : page.objs;
          const data = (img.inline ?? (await getObject(store, img.id))) as {
            width?: number;
            height?: number;
            kind?: number;
            data?: Uint8Array | Uint8ClampedArray;
            bitmap?: unknown;
          } | null;
          let encoded: EncodedImage | null = null;
          if (data?.data && data.width && data.height && (data.kind === 1 || data.kind === 2 || data.kind === 3))
            encoded = { bytes: encodePng(data.width, data.height, data.kind as RawKind, data.data), ext: "png" };
          else if (data?.bitmap && opts.encodeBitmap) encoded = await opts.encodeBitmap(data.bitmap);
          if (!encoded) continue;
          index = media.push(encoded) - 1;
          if (!img.inline) mediaById.set(img.id, index);
        }
        placedImages.push({ x0: img.x0, y0: img.y0, x1: img.x1, y1: img.y1, page: n - 1, media: index, column: columnOf(img, split) });
      }
    }
    page.cleanup?.();
    onProgress?.(n, doc.numPages);
    await yieldToUi();
  }
  if (signal?.aborted) throw aborted();

  const model = buildModel(pagesLines, placedImages, placedTables, media, fonts, sizes, pageBreaks, exactLines);
  const empty = model.chars < 20;
  const bytes = empty ? new Uint8Array(0) : await writeDocx(model.doc);
  if (signal?.aborted) throw aborted();
  return { bytes, pages: doc.numPages, paragraphs: model.paragraphs, tables: placedTables.length, images: placedImages.length, empty };
}

/* ------------------------------------------------------------------------------------------------ */

type FlowItem =
  | { kind: "block"; block: Block; first: Line; last: Line }
  | { kind: "image"; image: PlacedImage }
  | { kind: "table"; table: PlacedTable };

const itemPage = (it: FlowItem) => (it.kind === "block" ? it.first.page : it.kind === "image" ? it.image.page : it.table.page);
const itemLastPage = (it: FlowItem) => (it.kind === "block" ? it.last.page : itemPage(it));
const itemColumn = (it: FlowItem, first = true) =>
  it.kind === "block" ? (first ? it.first : it.last).column : it.kind === "image" ? it.image.column : it.table.column;
const itemTop = (it: FlowItem) => (it.kind === "block" ? it.first.y - it.first.size : it.kind === "image" ? it.image.y0 : it.table.y0);

/** Images and tables put in the reading order of the blocks: before the first block below them in their column. */
function mergeFlow(blocks: Block[], images: PlacedImage[], tables: PlacedTable[]): FlowItem[] {
  const flow: FlowItem[] = blocks.filter((b) => b.lines?.length).map((b) => ({ kind: "block" as const, block: b, first: b.lines![0], last: b.lines![b.lines!.length - 1] }));
  const anchors: FlowItem[] = [...images.map((image) => ({ kind: "image" as const, image })), ...tables.map((table) => ({ kind: "table" as const, table }))];
  anchors.sort((a, b) => itemPage(a) - itemPage(b) || itemTop(a) - itemTop(b));
  for (const a of anchors) {
    const page = itemPage(a);
    const col = itemColumn(a);
    const top = itemTop(a);
    const fits = (it: FlowItem) => {
      const c = itemColumn(it);
      return col === "full" || c === "full" || c === col;
    };
    let at = flow.findIndex((it) => itemPage(it) > page || (itemPage(it) === page && fits(it) && itemTop(it) > top));
    if (at < 0) at = flow.length;
    flow.splice(at, 0, a);
  }
  return flow;
}

interface Frame {
  left: number;
  right: number;
}

function runsOf(text: string, runs: StyleSpan[] | undefined, fallbackSize: number, fonts: Map<string, FontInfo>, defaults: { family: string }): DocRun[] {
  const spans = runs?.length ? runs : [{ start: 0, end: text.length, size: fallbackSize } as StyleSpan];
  const out: DocRun[] = [];
  spans.forEach((s, i) => {
    // A span runs on to the next one (the space or break joining two lines belongs to no piece).
    const end = i === spans.length - 1 ? text.length : spans[i + 1].start;
    const t = text.slice(i === 0 ? 0 : s.start, end);
    if (!t) return;
    const f = s.font ? fonts.get(s.font) : undefined;
    t.split("\n").forEach((part, k) => {
      const run: DocRun = { text: part.replace(/[\uE000-\uF8FF]/g, "•"), font: f?.family ?? defaults.family, size: s.size ?? fallbackSize };
      if (k > 0) run.breakBefore = "line";
      if (f?.bold) run.bold = true;
      if (f?.italic) run.italic = true;
      if (s.color) run.color = s.color;
      if (s.link) run.link = s.link;
      if (s.script) {
        run.script = s.script;
        // Word shrinks raised text itself (to about two thirds): ask for the size it will shrink from.
        run.size = (s.size ?? fallbackSize) * 1.5;
      }
      const prev = out[out.length - 1];
      const same =
        prev && prev.font === run.font && prev.bold === run.bold && prev.italic === run.italic && prev.color === run.color && prev.size === run.size && prev.script === run.script && prev.link === run.link;
      if (!run.breakBefore && same) prev.text += run.text;
      else out.push(run);
    });
  });
  // The space after a link (it joins the next word) is not part of the link.
  for (let i = 0; i < out.length; i++) {
    const r = out[i];
    const m = r.link ? /\s+$/.exec(r.text) : null;
    if (!m || m.index === 0) continue;
    const rest: DocRun = { ...r, text: m[0] };
    delete rest.link;
    r.text = r.text.slice(0, m.index);
    out.splice(i + 1, 0, rest);
  }
  return out;
}

/**
 * A block split where two consecutive lines share neither their left nor their right edge (2 em): a
 * right-aligned address block followed by a left-aligned one reads as one paragraph to the Markdown
 * pass, which only looks at the gap between lines.
 */
function splitBlocks(blocks: Block[], body: number, floatAbove: (page: number, y: number, column: Line["column"]) => boolean): Block[] {
  const out: Block[] = [];
  for (const b of blocks) {
    const lines = b.lines ?? [];
    let from = 0;
    for (let k = 1; k <= lines.length; k++) {
      // Nor does a footnote (smaller than the body) go on with the text at the top of the next page.
      // Nor does text go on across a page or column when a figure or table sits above where it resumes
      // (that line is a caption or a new paragraph under the float).
      const turn = k < lines.length && (lines[k].page !== lines[k - 1].page || lines[k].column !== lines[k - 1].column);
      const pageTurn =
        turn &&
        (lines[k - 1].size < 0.92 * body || Math.abs(lines[k].size - lines[k - 1].size) > 0.08 * body || floatAbove(lines[k].page, lines[k].y, lines[k].column));
      // Nor does a column line go on with a full-width one on the same page (a heading set in the
      // left half above full-width text, the end of a two-column stretch): they are separate sections.
      const sectionTurn = k < lines.length && lines[k].page === lines[k - 1].page && (lines[k].column === "full") !== (lines[k - 1].column === "full");
      const cut =
        k === lines.length ||
        pageTurn ||
        sectionTurn ||
        (lines[k].page === lines[k - 1].page && lines[k].column === lines[k - 1].column && Math.abs(lines[k].x0 - lines[k - 1].x0) > 2 * body && Math.abs(lines[k].x1 - lines[k - 1].x1) > 2 * body && !(k === 1 && (b.kind === "item" || (lines[0].x0 > lines[1].x0 && lines[0].x0 - lines[1].x0 < 5 * body))));
      if (!cut) continue;
      const part = lines.slice(from, k);
      if (from === 0) out.push({ ...b, lines: part });
      else out.push({ kind: "paragraph", text: part.map((l) => l.text).join(" "), lines: part });
      from = k;
    }
  }
  return out;
}

/**
 * A block's lines joined like the Markdown pass does (de-hyphenation, spaces), except that a line which
 * stopped short although the next line's first word would have fitted after it ends with a line break
 * (addresses, signature blocks, verse): Word would otherwise pull the next line up.
 */
function joinWithBreaks(lines: Line[], offset: number, right: number, left: number | undefined, keepHyphen: KeepHyphen): { text: string; runs: StyleSpan[] } {
  const shift = (runs: StyleSpan[] | undefined, from: number, at: number) =>
    (runs ?? []).filter((r) => r.end > from).map((r) => ({ ...r, start: Math.max(0, r.start - from) + at, end: r.end - from + at }));
  let text = lines[0].text.slice(offset);
  let runs = shift(lines[0].runs, offset, 0);
  for (let k = 1; k < lines.length; k++) {
    const [p, l] = [lines[k - 1], lines[k]];
    const word = /^\S+/.exec(l.text)?.[0].length ?? 0;
    const wordWidth = l.xAt(word) - l.x0;
    // Room left on the line (both sides when the block is centred or set right).
    const room = right - p.x1 + (left === undefined ? 0 : p.x0 - left);
    const hard = !p.softHyphen && !/[-‐]$/.test(p.text) && room > wordWidth + 0.5 * l.size;
    const joined = hard ? `${text}\n${l.text}` : joinLine(text, p, l.text, keepHyphen);
    const at = joined.length - l.text.length;
    runs = runs.filter((r) => r.start < at).map((r) => ({ ...r, end: Math.min(r.end, at) }));
    runs.push(...shift(l.runs, 0, at));
    text = joined;
  }
  return { text, runs };
}

type KeepHyphen = (text: string, next: string) => boolean;

/** Alignment of a block from its lines, within the frame (column or page text area). */
function alignment(lines: Line[], frame: Frame, body: number): DocParagraph["align"] {
  const mid = (frame.left + frame.right) / 2;
  const centred = (l: Line) => Math.abs((l.x0 + l.x1) / 2 - mid) < 2.5 && l.x0 - frame.left > 1.5 * body;
  const flushRight = (l: Line) => Math.abs(l.x1 - frame.right) < 2;
  if (lines.every(centred)) return "center";
  if (lines.length === 1) {
    const l = lines[0];
    return flushRight(l) && l.x0 - frame.left > 0.3 * (frame.right - frame.left) ? "right" : "left";
  }
  const inner = lines.slice(0, -1);
  // Justified text narrower than its column (an abstract) is flush with its own right edge.
  const own = inner.length >= 2 ? Math.max(...inner.map((l) => l.x1)) : frame.right;
  if (inner.filter((l) => Math.abs(l.x1 - own) < 2).length >= Math.max(2, 0.7 * inner.length) && own < frame.right - body) return "both";
  if (lines.every(flushRight) && new Set(lines.map((l) => Math.round(l.x0))).size > 1) return "right";
  if (inner.filter(flushRight).length >= Math.max(1, 0.7 * inner.length) && inner.some((l) => l.x0 - frame.left < 3 * body)) return "both";
  return "left";
}

function listFormat(text: string): { format: NumberFormat; pattern: string } {
  let m: RegExpExecArray | null;
  if ((m = /^(\d{1,3})([.)])/.exec(text))) return { format: "decimal", pattern: `%1${m[2]}` };
  if ((m = /^\(([ivx]{1,5})\)/.exec(text))) return { format: "lowerRoman", pattern: "(%1)" };
  if ((m = /^([ivx]{1,5})([.)])/.exec(text))) return { format: "lowerRoman", pattern: `%1${m[2]}` };
  if ((m = /^\(([a-z])\)/.exec(text))) return { format: "lowerLetter", pattern: "(%1)" };
  if ((m = /^([a-z])\)/.exec(text))) return { format: "lowerLetter", pattern: "%1)" };
  return { format: "bullet", pattern: "" };
}

function buildModel(
  pagesLines: Line[][],
  images: PlacedImage[],
  tables: PlacedTable[],
  media: DocModel["media"],
  fonts: Map<string, FontInfo>,
  sizes: { width: number; height: number }[],
  pageBreaks: boolean,
  exactLines: boolean,
): { doc: DocModel; paragraphs: number; chars: number } {
  // Only real two-column pages keep their column split: two text columns of about the same width,
  // side by side (their heights overlap); elsewhere a "column" is a right-aligned block or a sidebar,
  // and the lines are read top to bottom.
  const columnPages = new Set<number>();
  pagesLines = pagesLines.map((ls, i) => {
    const width = sizes[i]?.width ?? 595;
    if (isColumnPage(ls, width)) {
      columnPages.add(i);
      return spanHeads(ls);
    }
    if (!ls.some((l) => l.column !== "full")) return ls;
    const left = Math.min(...ls.map((l) => l.x0));
    const right = Math.max(...ls.map((l) => l.x1));
    return ls.map((l) => ({ ...l, column: "full" as const, blockLeft: left, blockRight: right })).sort((a, b) => a.y - b.y || a.x0 - b.x0);
  });
  for (const x of [...images, ...tables]) if (!columnPages.has(x.page)) x.column = "full";
  const kept = dropHeadersFooters(pagesLines, pagesLines.length);
  const dropped = pagesLines.flatMap((ls, i) => ls.filter((l) => !kept[i].includes(l)));
  const all = kept.flat();
  const body = bodySize(all) || 10;
  const keepHyphen = keepHyphenRule(hyphenatedCompounds(all.map((l) => l.text)));
  const page = sizes[0] ?? { width: 595, height: 842 };

  // Default family: the one carrying most characters.
  const famChars = new Map<string, number>();
  for (const l of all)
    for (const r of l.runs ?? []) {
      const fam = r.font ? fonts.get(r.font)?.family : undefined;
      if (fam) famChars.set(fam, (famChars.get(fam) ?? 0) + r.end - r.start);
    }
  const family = [...famChars.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? TIMES;
  const natural = lineHeightEm(family);

  // Text area: from where lines start and end (most of them flush with the margins). Column lines
  // only remain on column pages, which are written as two-column sections: each column is its frame.
  const ofColumn = (c: Line["column"]) => all.filter((l) => l.column === c);
  const frameFrom = (ls: Line[]): Frame => ({ left: percentile(ls.map((l) => l.x0), 0.05), right: percentile(ls.map((l) => l.x1), 0.95) });
  const [fullLines, leftLines, rightLines] = [ofColumn("full"), ofColumn("left"), ofColumn("right")];
  const frames: Record<Line["column"], Frame> = { full: frameFrom(fullLines), left: frameFrom(leftLines), right: frameFrom(rightLines) };
  if (leftLines.length && rightLines.length) {
    const outer = { left: frames.left.left, right: frames.right.right };
    // Mostly columns: the page text area is the outer edge of the columns (a centred title is narrower).
    frames.full = fullLines.length < leftLines.length + rightLines.length ? outer : { left: Math.min(frames.full.left, outer.left), right: Math.max(frames.full.right, outer.right) };
  }
  // Each column page has its own columns (an author list, a two-column appendix list).
  const pageFrames = new Map<number, { left: Frame; right: Frame }>();
  kept.forEach((ls, i) => {
    if (!columnPages.has(i)) return;
    const [L, R] = [ls.filter((l) => l.column === "left"), ls.filter((l) => l.column === "right")];
    if (L.length && R.length) pageFrames.set(i, { left: frameFrom(L), right: frameFrom(R) });
  });
  const frameOf = (c: Line["column"], page: number) => (c === "full" ? frames.full : (pageFrames.get(page)?.[c] ?? frames[c]));

  const tops: number[] = [];
  const bottoms: number[] = [];
  kept.forEach((ls, i) => {
    const ys = ls.map((l) => l.y);
    const imgs = images.filter((im) => im.page === i);
    const tbs = tables.filter((t) => t.page === i);
    const t = Math.min(...ls.map((l) => l.y - 0.9 * l.size), ...imgs.map((m) => m.y0), ...tbs.map((t) => t.y0));
    const b = Math.max(...ls.map((l) => l.y + 0.25 * l.size), ...imgs.map((m) => m.y1), ...tbs.map((t) => t.y1));
    if (Number.isFinite(t) && ys.length + imgs.length + tbs.length) {
      tops.push(t);
      bottoms.push(b);
    }
  });
  const marginLeft = Math.max(18, frames.full.left);
  const marginRight = Math.max(18, page.width - frames.full.right - 2);
  const marginTop = Math.max(18, tops.length ? percentile(tops, 0.1) : 72);
  // From the lowest content edge, but a short last page (a letter) does not shrink the text area.
  const marginBottom = Math.max(18, Math.min((bottoms.length ? page.height - Math.max(...bottoms) : 72) - 6, Math.max(72, marginTop)));

  // Running header and page numbers, from what the header/footer pass dropped.
  const footerNumbers = dropped.filter((l) => l.zone === "bottom" && /\d/.test(l.text));
  const headerLines = dropped.filter((l) => l.zone === "top" && !isPageNumber(l.text));
  let footer: DocModel["footer"];
  if (footerNumbers.length) {
    const l = footerNumbers[0];
    const mid = (l.x0 + l.x1) / 2;
    const align = Math.abs(mid - page.width / 2) < 20 ? "center" : mid > page.width / 2 ? "right" : "left";
    const prefix = /^(page|p\.)\s*\d/i.exec(l.text) ? l.text.replace(/\d.*$/, "") : "";
    footer = { pageNumber: true, text: prefix || undefined, align };
  }
  const header = headerLines.length >= 2 ? headerLines[headerLines.length > 1 ? 1 : 0].text : undefined;

  // A figure or table above where text resumes, in that column (or across the page).
  const floatAbove = (page: number, y: number, column: Line["column"]) =>
    [...images, ...tables].some((f) => f.page === page && f.y1 < y && (f.column === column || f.column === "full" || column === "full"));
  const blocks = splitBlocks(buildBlocks(kept), body, floatAbove);
  const flow = mergeFlow(blocks, images, tables);

  // Heading styles from the first heading of each level.
  const headings = [1, 2, 3].map((lv) => {
    const h = blocks.find((b) => b.kind === "heading" && b.level === lv);
    const run = h?.runs?.[0];
    const f = run?.font ? fonts.get(run.font) : undefined;
    return { size: h?.lines?.[0]?.size ?? body * (1.6 - 0.2 * lv), bold: f ? f.bold : true };
  });

  const lists: ListDef[] = [];
  const listIds = new Map<string, number>();
  let chars = 0;
  let paragraphs = 0;

  const lineGap = (lines: Line[]) => {
    const gaps: number[] = [];
    for (let i = 1; i < lines.length; i++)
      if (lines[i].page === lines[i - 1].page && lines[i].column === lines[i - 1].column && lines[i].y > lines[i - 1].y) gaps.push(lines[i].y - lines[i - 1].y);
    return gaps.length ? median(gaps) : 0;
  };

  const bodyGaps = blocks.filter((b) => b.kind === "paragraph" && Math.abs((b.lines?.[0]?.size ?? 0) - body) < 0.6).map((b) => lineGap(b.lines!)).filter((g) => g > 0);
  const bodyRatio = bodyGaps.length ? median(bodyGaps) / body : 1.2;
  // Sections: a run of items in the columns of column pages is a two-column section, everything
  // else (other pages, titles and full-width figures or tables on column pages) a one-column one.
  const groups: { columns: boolean; page: number; content: (DocParagraph | DocTable)[] }[] = [];
  let prev: FlowItem | null = null;
  let prevBottom = 0;
  let listKey: string | null = null;

  for (const it of flow) {
    const pageIdx = itemPage(it);
    const col = itemColumn(it);
    const newPage = prev !== null && pageIdx > itemLastPage(prev);
    // The gap above an item is kept when the item sits under the previous one: same column, or one of
    // them across the page (not from the foot of the left column to the head of the right one).
    const prevCol = prev ? itemColumn(prev, false) : null;
    const samePlace = prev !== null && !newPage && (prevCol === col || prevCol === "full" || col === "full");
    const inColumns = col !== "full";
    if (!groups.length || groups[groups.length - 1].columns !== inColumns) groups.push({ columns: inColumns, page: pageIdx, content: [] });
    const target = groups[groups.length - 1].content;
    const newColumn = pageBreaks && inColumns && target.length > 0 && prev !== null && !newPage && itemColumn(prev, false) === "left" && col === "right";
    const frame = frameOf(col, pageIdx);

    if (it.kind === "block") {
      const b = it.block;
      const lines = b.lines!;
      const first = lines[0];
      const size = first.size;
      const marker0 = b.kind === "item" ? listMarker(first.text) : null;
      const align = alignment(lines, frame, body);
      // A block narrower than its column on the right (an abstract) is indented there too.
      const sameCol = lines.filter((l) => l.column === first.column);
      const blockRight = sameCol.length >= 3 ? Math.max(...sameCol.slice(0, -1).map((l) => l.x1)) : frame.right;
      const indentRight = align === "both" && frame.right - blockRight > body ? frame.right - blockRight : 0;
      const joined = joinWithBreaks(lines, marker0?.offset ?? 0, frame.right - indentRight, align === "center" || align === "right" ? frame.left : undefined, keepHyphen);
      const runs = runsOf(joined.text, joined.runs, size, fonts, { family });
      chars += b.text.length;
      const fam = runs[0]?.font ?? family;
      const gap = lineGap(lines);
      const lineMultiple = gap ? Math.max(0.8, Math.min(3, gap / (lineHeightEm(fam) * size))) : 1;
      const p: DocParagraph = { kind: "p", runs };
      if (exactLines) {
        // The PDF's baseline distance, or the body's ratio for a one-line block.
        p.lineExact = gap || Math.max(1.05 * size, bodyRatio * size);
      } else if (lineMultiple !== 1) p.lineMultiple = lineMultiple;
      const lineBox = p.lineExact ?? lineHeightEm(fam) * lineMultiple * size;
      const top = first.y - lineBox + 0.22 * size;
      if (samePlace) p.spaceBefore = Math.min(200, Math.max(0, top - prevBottom));
      prevBottom = it.last.y + 0.22 * it.last.size;
      if (pageBreaks && newPage) p.pageBreakBefore = true;
      if (newColumn && !p.pageBreakBefore) runs.unshift({ text: "", breakBefore: "column" });

      if (align !== "left") p.align = align;
      if (b.kind === "heading") {
        p.style = `Heading${b.level}` as DocParagraph["style"];
        p.keepNext = true;
      }
      if (b.kind === "item") {
        const marker = listMarker(first.text);
        const fmt = b.ordered ? listFormat(first.text) : { format: "bullet" as NumberFormat, pattern: "" };
        const prevIsItem = prev?.kind === "block" && prev.block.kind === "item";
        if (!prevIsItem) listKey = `${paragraphs}`;
        const key = `${listKey}/${fmt.format}${fmt.pattern}`;
        let id = listIds.get(key);
        if (id === undefined) {
          lists.push({ format: fmt.format, pattern: fmt.pattern, start: b.ordered ? b.number : 1 });
          id = lists.length;
          listIds.set(key, id);
        }
        p.style = "ListParagraph";
        p.num = { id, level: Math.min(2, b.depth) };
        const textX = marker ? first.xAt(marker.offset) : first.x0 + 18;
        p.indentLeft = Math.max(0, textX - frame.left);
        p.indentFirst = -Math.max(9, textX - first.x0);
      } else if (align === "left" || align === "both") {
        const rest = lines.slice(1).filter((l) => l.column === first.column && l.page === first.page);
        const restX = rest.length ? Math.min(...rest.map((l) => l.x0)) : first.x0;
        p.indentLeft = Math.max(0, restX - frame.left);
        p.indentFirst = first.x0 - restX;
        if (p.indentLeft < 1.5) delete p.indentLeft;
        if (indentRight) p.indentRight = indentRight;
      }
      target.push(p);
      paragraphs++;
    } else if (it.kind === "image") {
      const im = it.image;
      const maxW = frame.right - frame.left;
      let w = im.x1 - im.x0;
      let h = im.y1 - im.y0;
      if (w > maxW) {
        h *= maxW / w;
        w = maxW;
      }
      const p: DocParagraph = { kind: "p", runs: [], image: { media: im.media, width: w, height: h } };
      if (samePlace) p.spaceBefore = Math.min(200, Math.max(0, im.y0 - prevBottom));
      prevBottom = im.y1;
      if (pageBreaks && newPage) p.pageBreakBefore = true;
      const mid = (im.x0 + im.x1) / 2;
      if (Math.abs(mid - (frame.left + frame.right) / 2) < 6 && im.x0 - frame.left > 6) p.align = "center";
      else if (Math.abs(im.x1 - frame.right) < 6 && im.x0 - frame.left > 6) p.align = "right";
      else if (im.x0 - frame.left > 1.5) p.indentLeft = im.x0 - frame.left;
      if (newColumn) p.runs.push({ text: "", breakBefore: "column" });
      target.push(p);
    } else {
      const t = it.table;
      if ((pageBreaks && newPage) || newColumn || samePlace) {
        const spacer: DocParagraph = { kind: "p", runs: [] };
        if (pageBreaks && newPage) spacer.pageBreakBefore = true;
        if (newColumn) spacer.runs.push({ text: "", breakBefore: "column" });
        if (spacer.pageBreakBefore || newColumn || t.y0 - prevBottom > 1.2 * body * natural) target.push(spacer);
      }
      target.push(tableToDoc(t, frame, fonts, family, keepHyphen));
      prevBottom = t.y1;
    }
    prev = it;
  }

  const props = (cols?: { count: number; space: number }, continuous?: boolean): Section["props"] => ({
    width: page.width,
    height: page.height,
    margins: {
      top: marginTop,
      right: marginRight,
      bottom: marginBottom,
      left: marginLeft,
      header: Math.max(12, marginTop / 2),
      footer: Math.max(12, marginBottom / 2),
    },
    columns: cols,
    continuous,
  });
  // The gap between the columns of the section's first page (Word's columns are equal), at most a
  // fifth of the text width.
  const textWidth = page.width - marginLeft - marginRight;
  const gap = (pageIdx: number) => {
    const f = pageFrames.get(pageIdx) ?? { left: frames.left, right: frames.right };
    return Math.max(6, Math.min(0.2 * textWidth, f.right.left - f.left.right));
  };
  const sections: Section[] = groups.map((g, i) => ({ props: props(g.columns ? { count: 2, space: gap(g.page) } : undefined, i > 0), content: g.content }));
  // A continuous break after the last columns makes Word and LibreOffice balance them, as on the page.
  if (!sections.length || groups[groups.length - 1].columns) sections.push({ props: props(undefined, sections.length > 0), content: [] });

  return {
    doc: { sections, media, lists, defaults: { font: family, size: body }, headings, header, footer, title: blocks.find((b) => b.kind === "heading")?.text },
    paragraphs,
    chars,
  };
}

function tableToDoc(t: PlacedTable, frame: Frame, fonts: Map<string, FontInfo>, family: string, keepHyphen: KeepHyphen): DocTable {
  let widths = t.cols.slice(1).map((x, i) => Math.max(12, x - t.cols[i]));
  // Never wider than the frame it is placed in (a column, or the page's text area).
  const room = frame.right - frame.left;
  const total = widths.reduce((a, b) => a + b, 0);
  if (total > room && room > 0) widths = widths.map((w) => (w * room) / total);
  const indentLeft = Math.max(0, Math.min(t.x0 - frame.left, room - Math.min(total, room)));
  const rows: DocCell[][] = Array.from({ length: t.rows }, () => []);
  t.cells.forEach((c, i) => {
    const lines = t.cellLines.get(i) ?? [];
    const paragraphs: DocParagraph[] = [];
    if (lines.length) {
      // One paragraph per cell: its lines joined like a paragraph's.
      let text = lines[0].text;
      let runs: StyleSpan[] = [...(lines[0].runs ?? [])];
      for (let k = 1; k < lines.length; k++) {
        const next = lines[k].text;
        const joined = joinLine(text, lines[k - 1], next, keepHyphen);
        const at = joined.length - next.length;
        runs = runs.filter((r) => r.start < at).map((r) => ({ ...r, end: Math.min(r.end, at) }));
        runs.push(...(lines[k].runs ?? []).map((r) => ({ ...r, start: r.start + at, end: r.end + at })));
        text = joined;
      }
      const x0 = t.cols[c.col];
      const x1 = t.cols[c.col + c.span];
      const lx0 = Math.min(...lines.map((l) => l.x0));
      const lx1 = Math.max(...lines.map((l) => l.x1));
      const p: DocParagraph = { kind: "p", runs: runsOf(text, runs, lines[0].size, fonts, { family }) };
      const leftGap = lx0 - x0;
      const rightGap = x1 - lx1;
      if (Math.abs(leftGap - rightGap) < 3 && leftGap > 6) p.align = "center";
      else if (rightGap < leftGap - 6 && rightGap < 10) p.align = "right";
      paragraphs.push(p);
    }
    rows[c.row].push({ span: c.span, fill: c.fill, paragraphs });
  });
  // Horizontal-only tables (booktabs): the header rule under the first row.
  const ruledRows = new Set<number>(t.rows > 2 ? [0] : []);
  return {
    kind: "tbl",
    widths,
    rows,
    borders: t.ruled ? "all" : "horizontal",
    ruledRows: t.ruled ? undefined : ruledRows,
    indentLeft,
  };
}
