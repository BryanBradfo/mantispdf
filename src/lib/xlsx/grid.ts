import { normalizeRun } from "../markdown/normalize";
import type { TextPiece } from "../markdown/types";
import { cleanText, joinCellLines, looksNumeric } from "./values";

/**
 * Tables drawn without any rule (bank statements, price lists): text that lines up in columns.
 *
 * 1. The page's text is cut into rows (shared baseline) and each row into chunks: runs of text with
 *    no gap of 1 em or more inside (a run with two or more spaces in a row is cut there too).
 * 2. Regions: consecutive rows no further apart than 2.6 em that start with a row of two or more chunks.
 * 3. Columns: the vertical gutters no chunk of the region's multi-chunk rows touches (a long region,
 *    10 rows or more, lets a tenth of its rows run across a gutter). A one-chunk row that runs across
 *    a gutter (a paragraph line, a title) ends the region.
 * 4. Rows: a line with text only in text columns, under half the columns, right under a row (closer
 *    than 1.5 em, or than the usual row pitch) and empty in the first column when that one is nearly
 *    always filled, is a wrapped line: it joins the row above.
 * 5. Kept as a table: 3 rows or more with two filled cells, 2 columns or more, two columns filled in
 *    70 % of the rows, mostly short cells (70 % of 40 characters or less) and a column of numbers or
 *    dates (60 % of its cells). Paragraphs, two-column articles, title blocks and chart axes fail one
 *    of these. A caption line ("Table 3:") ends a region.
 */

/** A caption ("Table 3:", "Figure 2.", "Tableau 1") starts a line: it ends a table. */
export const CAPTION = /^(?:Table|Tableau|Tab\.|Figure|Fig\.|Tabelle|Abbildung)\s*(?:\d+|[IVX]+)\b/;

/** A row of a detected table: one text per column (empty when the cell is), and its style. */
export interface GridRow {
  y: number;
  cells: string[];
  /** Every piece of the row was bold. */
  bold: boolean;
  /** Font size of the row. */
  size: number;
}

export interface TextGrid {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** The gutters between columns, left to right (n - 1 for n columns): [left, right] of each. */
  gutters: [number, number][];
  rows: GridRow[];
  /** Pieces the table took (left out of the page's text). */
  pieces: Set<TextPiece>;
}

/** A gap this wide (x font size) or more between two pieces starts a new chunk. */
export const CHUNK_GAP = 1.0;
/** A number this far (x font size) after text is a cell of its own. */
export const LABEL_GAP = 0.5;
/** An edge column of prose (a paragraph of the page's other column beside the table) is left out: most of its lines this long... */
export const PROSE_LENGTH = 25;
/** Rows further apart than this (x font size) belong to different regions. */
export const REGION_GAP = 2.6;
/** A gutter is at least this wide (x font size). */
export const GUTTER_MIN = 0.25;
/** A wrapped line sits closer than this (x font size) under its row... */
export const WRAP_GAP = 1.5;
/** ...or closer than this share of the region's usual row pitch. */
export const WRAP_PITCH = 0.85;
export const MIN_ROWS = 3;
/** Cells longer than this are "long"; at most 30 % of the cells may be. */
export const SHORT_CELL = 40;
export const SHORT_SHARE = 0.7;
/** A numbers or dates column: this share of its filled body cells, and at least 2 of them. */
export const NUMERIC_SHARE = 0.6;
/** At least two columns are filled in this share of the rows. */
export const DENSE_SHARE = 0.7;

interface Atom {
  str: string;
  x0: number;
  x1: number;
  y: number;
  size: number;
  bold: boolean;
  src: TextPiece;
}

interface Chunk {
  x0: number;
  x1: number;
  text: string;
  bold: boolean;
  pieces: TextPiece[];
}

interface Row {
  y: number;
  size: number;
  chunks: Chunk[];
}

/** A piece cut where its text has two spaces or more in a row (monospaced reports, padded columns). */
function atoms(p: TextPiece, bold: boolean): Atom[] {
  const str = normalizeRun(p.str);
  if (!str.trim()) return [];
  const out: Atom[] = [];
  const re = /\S+(?: \S+)*/g;
  const len = str.length || 1;
  for (let m = re.exec(str); m; m = re.exec(str)) {
    const a = m.index / len;
    const b = (m.index + m[0].length) / len;
    out.push({ str: m[0], x0: p.x + a * p.width, x1: p.x + b * p.width, y: p.y, size: p.size, bold, src: p });
  }
  return out;
}

function groupRows(list: Atom[]): Row[] {
  const sorted = [...list].sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const rows: { y: number; size: number; atoms: Atom[] }[] = [];
  for (const a of sorted) {
    const r = rows[rows.length - 1];
    if (r && Math.abs(a.y - r.y) <= 0.5 * Math.max(a.size, r.size)) {
      r.atoms.push(a);
      if (a.size > r.size) {
        r.size = a.size;
        r.y = a.y;
      }
    } else rows.push({ y: a.y, size: a.size, atoms: [a] });
  }
  return rows.map((r) => {
    const as = r.atoms.sort((a, b) => a.x0 - b.x0);
    const chunks: Chunk[] = [];
    let cur: Chunk | null = null;
    let end = -Infinity;
    for (const a of as) {
      const gap = a.x0 - end;
      // A number after a label (a heatmap row "Pythia-6.9B [13]  100") starts a chunk at half the gap.
      const labelThenNumber = gap >= LABEL_GAP * r.size && looksNumeric(a.str) && !!cur && !looksNumeric(cur.text);
      if (cur && gap < CHUNK_GAP * r.size && !labelThenNumber) {
        cur.text += gap > 0.15 * a.size && !cur.text.endsWith(" ") ? ` ${a.str}` : a.str;
        cur.x1 = Math.max(cur.x1, a.x1);
        cur.bold &&= a.bold;
        if (!cur.pieces.includes(a.src)) cur.pieces.push(a.src);
      } else {
        cur = { x0: a.x0, x1: a.x1, text: a.str, bold: a.bold, pieces: [a.src] };
        chunks.push(cur);
      }
      end = Math.max(end, a.x1);
    }
    for (const c of chunks) c.text = cleanText(c.text);
    return { y: r.y, size: r.size, chunks };
  });
}

/**
 * Gutters of a set of rows: x ranges, between the leftmost and the rightmost text, that no chunk
 * starts or ends in and that at most `allowed` chunks run across, at least `GUTTER_MIN` em wide.
 */
function findGutters(rows: Row[], size: number, allowed: number): [number, number][] {
  const chunks = rows.flatMap((r) => r.chunks);
  const edges = [...new Set(chunks.flatMap((c) => [c.x0, c.x1]))].sort((a, b) => a - b);
  const found: { lo: number; hi: number; across: number }[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const [lo, hi] = [edges[i], edges[i + 1]];
    if (hi - lo < GUTTER_MIN * size) continue;
    const across = chunks.filter((c) => c.x0 < lo + 0.01 && c.x1 > hi - 0.01).length;
    if (across > allowed) continue;
    const left = chunks.some((c) => c.x1 <= lo + 0.01);
    const right = chunks.some((c) => c.x0 >= hi - 0.01);
    if (left && right) found.push({ lo, hi, across });
  }
  // Touching candidates are one gutter (a chunk edge falls inside it): keep its clearest part.
  const groups: (typeof found)[] = [];
  for (const g of found) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(last[last.length - 1].hi - g.lo) < 0.01) last.push(g);
    else groups.push([g]);
  }
  return groups.map((g) => {
    const best = g.reduce((a, b) => (b.across < a.across || (b.across === a.across && b.hi - b.lo > a.hi - a.lo) ? b : a));
    return [best.lo, best.hi];
  });
}

/** Column of a chunk: where it starts, or where it ends for a number (right-aligned, may run left). */
function columnOf(c: Chunk, gutters: [number, number][]): number {
  const x = looksNumeric(c.text) ? c.x1 : c.x0;
  let col = 0;
  for (const [lo, hi] of gutters) if (x >= (lo + hi) / 2) col++;
  return col;
}

/** Drop gutters that leave a column no chunk belongs to (a stray long line makes such pairs). */
function pruneGutters(rows: Row[], gutters: [number, number][]): [number, number][] {
  let gs = gutters;
  for (let guard = 0; guard < 20; guard++) {
    const used = new Set(rows.flatMap((r) => r.chunks.map((c) => columnOf(c, gs))));
    const empty = Array.from({ length: gs.length + 1 }, (_, i) => i).find((i) => !used.has(i));
    if (empty === undefined) break;
    // Of the two gutters around the empty column, drop the narrower.
    const candidates = [empty - 1, empty].filter((i) => i >= 0 && i < gs.length);
    if (!candidates.length) break;
    const drop = candidates.reduce((a, b) => (gs[a][1] - gs[a][0] <= gs[b][1] - gs[b][0] ? a : b));
    gs = gs.filter((_, i) => i !== drop);
  }
  return gs;
}

const crosses = (c: Chunk, gutters: [number, number][], size: number) =>
  gutters.some(([lo, hi]) => c.x0 < lo - 0.5 * size && c.x1 > hi + 0.5 * size);

const median = (v: number[]) => {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};

/** Regions: rows close together that start with a multi-chunk row, trailing one-chunk rows dropped. */
function regions(rows: Row[]): Row[][] {
  const out: Row[][] = [];
  let cur: Row[] = [];
  const close = () => {
    while (cur.length && cur[cur.length - 1].chunks.length < 2) cur.pop();
    if (cur.length) out.push(cur);
    cur = [];
  };
  for (const r of rows) {
    const prev = cur[cur.length - 1];
    if (prev && r.y - prev.y > REGION_GAP * Math.max(r.size, prev.size)) close();
    if (CAPTION.test(r.chunks[0].text)) {
      close();
      continue;
    }
    if (!cur.length && r.chunks.length < 2) continue;
    // A change of text size (a title, a footnote) ends the region.
    if (cur.length && Math.abs(r.size - median(cur.map((x) => x.size))) > 0.25 * r.size) {
      close();
      if (r.chunks.length < 2) continue;
    }
    cur.push(r);
  }
  close();
  return out;
}

/** One region read as a table, or null when it does not hold one; `split` asks to try two parts. */
function readRegion(region: Row[]): { grid: TextGrid } | { split: Row[][] } | null {
  const multi = region.filter((r) => r.chunks.length >= 2);
  if (multi.length < MIN_ROWS) return null;
  const size = median(region.map((r) => r.size));
  if (size < MIN_TEXT_SIZE) return null;
  const allowed = multi.length >= 10 ? Math.floor(0.1 * multi.length) : 0;
  const gutters = pruneGutters(multi, findGutters(multi, size, allowed));
  if (!gutters.length) return null;
  // A one-chunk row across a gutter is not part of the table: cut the region there.
  const breaker = region.findIndex((r) => r.chunks.length === 1 && crosses(r.chunks[0], gutters, size));
  if (breaker >= 0) return { split: [region.slice(0, breaker), region.slice(breaker + 1)] };

  const ncols = gutters.length + 1;
  type Draft = GridRow & { pieces: TextPiece[]; filled: number; numeric: boolean };
  const drafts: Draft[] = region.map((r) => {
    const cells = Array<string>(ncols).fill("");
    for (const c of r.chunks) {
      const k = columnOf(c, gutters);
      cells[k] = cells[k] ? `${cells[k]} ${c.text}` : c.text;
    }
    return {
      y: r.y,
      size: r.size,
      cells,
      bold: r.chunks.every((c) => c.bold),
      pieces: r.chunks.flatMap((c) => c.pieces),
      filled: cells.filter(Boolean).length,
      numeric: r.chunks.some((c) => looksNumeric(c.text)),
    };
  });

  // A paragraph of the page's other column beside the table: an edge column of long lines that end
  // cut in a word ("ex-") or go on in lowercase on the next line. Its lines leave the region (they go
  // back to the page's text) and the rest is read again.
  const prose = (k: number) => {
    const cells = drafts.map((d) => d.cells[k]).filter(Boolean);
    // Words, not one long token (a web address).
    const long = cells.filter((c) => c.length >= PROSE_LENGTH && c.split(" ").length >= 4);
    if (cells.length < 3 || long.length < 0.6 * cells.length) return false;
    const cut = cells.filter((c) => /\p{L}-$/u.test(c)).length;
    const goesOn = drafts.slice(1).filter((d, i) => drafts[i].cells[k] && /^\p{Ll}/u.test(d.cells[k])).length;
    return cut >= 1 || goesOn >= 0.5 * (cells.length - 1);
  };
  const edge = [0, ncols - 1].find(prose);
  if (edge !== undefined) {
    const kept = region
      .map((r) => ({ ...r, chunks: r.chunks.filter((c) => columnOf(c, gutters) !== edge) }))
      .filter((r) => r.chunks.length);
    return { split: [kept] };
  }

  // Columns of numbers or dates (the first row, a header candidate, aside).
  const body = drafts.slice(1);
  const numericCol = Array.from({ length: ncols }, (_, k) => {
    const filled = body.map((d) => d.cells[k]).filter(Boolean);
    const n = filled.filter(looksNumeric).length;
    return n >= 2 && n >= NUMERIC_SHARE * filled.length;
  });
  if (!numericCol.some(Boolean)) return null;
  const allCells = drafts.flatMap((d) => d.cells.filter(Boolean));
  if (allCells.filter((c) => c.length <= SHORT_CELL).length < SHORT_SHARE * allCells.length) return null;

  // Wrapped lines join the row above.
  const pitches = drafts.slice(1).map((d, i) => d.y - drafts[i].y);
  const pitch = median(pitches);
  const keyFilled = drafts.filter((d) => d.cells[0]).length >= 0.8 * drafts.length;
  const rows: Draft[] = [];
  for (const d of drafts) {
    const prev = rows[rows.length - 1];
    const gap = prev ? d.y - prev.y : Infinity;
    const wrapped =
      prev &&
      !d.numeric &&
      d.filled > 0 &&
      d.filled < ncols / 2 &&
      (gap <= WRAP_GAP * d.size || gap < WRAP_PITCH * pitch) &&
      !(keyFilled && d.cells[0]) &&
      d.cells.every((c, k) => !c || !numericCol[k]) &&
      // Under the header row only a header line (same style) wraps.
      (rows.length > 1 || prev.bold === d.bold);
    if (wrapped) {
      d.cells.forEach((c, k) => {
        if (c) prev.cells[k] = joinCellLines(prev.cells[k], c);
      });
      prev.pieces.push(...d.pieces);
      prev.filled = prev.cells.filter(Boolean).length;
    } else rows.push(d);
  }
  if (rows.filter((r) => r.filled >= 2).length < MIN_ROWS) return null;
  // Most rows fill the same columns: at least two columns are filled in 70 % of the rows (the
  // tick labels of a chart, staggered over many columns, are not).
  const dense = Array.from({ length: ncols }, (_, k) => rows.filter((r) => r.cells[k]).length).filter((n) => n >= DENSE_SHARE * rows.length);
  if (dense.length < 2) return null;

  const pieces = new Set(region.flatMap((r) => r.chunks.flatMap((c) => c.pieces)));
  const chunks = region.flatMap((r) => r.chunks);
  return {
    grid: {
      x0: Math.min(...chunks.map((c) => c.x0)),
      x1: Math.max(...chunks.map((c) => c.x1)),
      y0: region[0].y - region[0].size,
      y1: region[region.length - 1].y,
      gutters,
      rows: rows.map(({ y, cells, bold, size }) => ({ y, cells, bold, size })),
      pieces,
    },
  };
}

/**
 * Margin line numbers of a review copy ("210", "211"... down an edge of the page) left out: whole
 * numbers in the outer 15 % of the width, stacked within 5 % of it, on at least 30 % of the page's
 * lines (and 5). They would make a column of numbers beside every paragraph.
 */
export function withoutLineNumbers(pieces: TextPiece[], width: number): TextPiece[] {
  const lines = new Set(pieces.filter((p) => p.str.trim()).map((p) => Math.round(p.y))).size;
  let out = pieces;
  for (const side of ["left", "right"] as const) {
    const inBand = (p: TextPiece) =>
      /^\s*\d{1,4}\s*$/.test(p.str) && (side === "left" ? p.x + p.width <= 0.15 * width : p.x >= 0.85 * width);
    const hits = out.filter(inBand);
    if (hits.length < Math.max(5, 0.3 * lines)) continue;
    const xs = hits.map((p) => p.x);
    if (Math.max(...xs) - Math.min(...xs) > 0.05 * width) continue;
    out = out.filter((p) => !inBand(p));
  }
  return out;
}

/** Text smaller than this (pt) is the lettering of a figure, not a table. */
export const MIN_TEXT_SIZE = 4.5;

/**
 * Tables made of aligned text on a page, top down. `isBold` tells a bold piece (from its font).
 */
export function findTextGrids(pieces: TextPiece[], isBold: (p: TextPiece) => boolean): TextGrid[] {
  const rows = groupRows(pieces.flatMap((p) => atoms(p, isBold(p))));
  const out: TextGrid[] = [];
  const queue = regions(rows);
  for (let guard = 0; queue.length && guard < 500; guard++) {
    const region = queue.shift()!;
    const r = readRegion(region);
    if (!r) continue;
    if ("grid" in r) out.push(r.grid);
    else for (const part of r.split) queue.unshift(...regions(part).reverse());
  }
  return out.sort((a, b) => a.y0 - b.y0);
}
