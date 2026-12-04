import type { TextPiece } from "../markdown/types";
import type { Fill, Rect, Segment } from "./graphics";

/**
 * Table detection from drawn rules. Two kinds are found:
 * - ruled grids: horizontal and vertical rules that cross (Word, LibreOffice, spreadsheets);
 * - rule-bounded tables with horizontal rules only (LaTeX booktabs): columns come from the gaps in
 *   the text between the rules, rows from its baselines.
 * Text-only grids (no rules at all) are not detected.
 */

export interface TableCell {
  row: number;
  col: number;
  /** Grid columns the cell covers (merged cells). */
  span: number;
  pieces: TextPiece[];
  fill?: string;
}

export interface Table extends Rect {
  /** Column boundaries, left to right (n + 1 values for n columns). */
  cols: number[];
  rows: number;
  cells: TableCell[];
  /** Vertical rules were drawn (all borders), or only horizontal ones. */
  ruled: boolean;
}

/** Rules this close (pt) are the same line; ends this close touch. */
const SNAP = 2;

/** Collinear segments of one direction merged: same position (2 pt), overlapping or touching ranges. */
export function mergeSegments(segs: Segment[], dir: "h" | "v"): Segment[] {
  const s = segs.filter((x) => x.dir === dir && x.to - x.from > 1).sort((a, b) => a.at - b.at || a.from - b.from);
  const out: Segment[] = [];
  for (const x of s) {
    const same = out.filter((o) => Math.abs(o.at - x.at) <= SNAP && x.from <= o.to + SNAP && x.to >= o.from - SNAP);
    if (same.length) {
      const o = same[0];
      o.from = Math.min(o.from, x.from);
      o.to = Math.max(o.to, x.to);
    } else out.push({ ...x });
  }
  return out;
}

/** Values within `tol` of each other clustered, each cluster its mean. */
export function cluster(values: number[], tol: number): number[] {
  const v = [...values].sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const x of v) {
    const g = groups[groups.length - 1];
    if (g && x - g[g.length - 1] <= tol) g.push(x);
    else groups.push([x]);
  }
  return groups.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
}

/** The point used to place a piece: the middle of its advance, half an x-height above the baseline. */
export const anchor = (p: TextPiece): [number, number] => [p.x + p.width / 2, p.y - 0.3 * p.size];

export const inside = (r: Rect, [x, y]: [number, number], pad = 0) => x >= r.x0 - pad && x <= r.x1 + pad && y >= r.y0 - pad && y <= r.y1 + pad;

/** Groups of h and v rules that touch each other (union-find). */
function components(h: Segment[], v: Segment[]): { h: Segment[]; v: Segment[] }[] {
  const all = [...h, ...v];
  const parent = all.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  h.forEach((a, i) =>
    v.forEach((b, j) => {
      if (b.at >= a.from - SNAP && b.at <= a.to + SNAP && a.at >= b.from - SNAP && a.at <= b.to + SNAP) parent[find(i)] = find(h.length + j);
    }),
  );
  const groups = new Map<number, { h: Segment[]; v: Segment[] }>();
  all.forEach((s, i) => {
    const g = groups.get(find(i)) ?? { h: [], v: [] };
    (s.dir === "h" ? g.h : g.v).push(s);
    groups.set(find(i), g);
  });
  return [...groups.values()];
}

function ruledTable(g: { h: Segment[]; v: Segment[] }, pieces: TextPiece[], fills: Fill[]): Table | null {
  const ys = cluster(g.h.map((s) => s.at), SNAP);
  const xs = cluster(g.v.map((s) => s.at), SNAP);
  if (ys.length < 2 || xs.length < 2 || (ys.length - 1) * (xs.length - 1) < 2) return null;
  const rect = { x0: xs[0], y0: ys[0], x1: xs[xs.length - 1], y1: ys[ys.length - 1] };
  const cells: TableCell[] = [];
  for (let r = 0; r + 1 < ys.length; r++) {
    const mid = (ys[r] + ys[r + 1]) / 2;
    // A column boundary exists on this row when a vertical rule crosses the row's middle.
    const bounds = [0];
    for (let c = 1; c + 1 < xs.length; c++)
      if (g.v.some((s) => Math.abs(s.at - xs[c]) <= SNAP && s.from <= mid && s.to >= mid)) bounds.push(c);
    bounds.push(xs.length - 1);
    for (let k = 0; k + 1 < bounds.length; k++) {
      const cellRect = { x0: xs[bounds[k]], x1: xs[bounds[k + 1]], y0: ys[r], y1: ys[r + 1] };
      const fill = fills.find((f) => inside(f, [(cellRect.x0 + cellRect.x1) / 2, (cellRect.y0 + cellRect.y1) / 2]) && f.x1 - f.x0 < 1.5 * (rect.x1 - rect.x0));
      cells.push({ row: r, col: bounds[k], span: bounds[k + 1] - bounds[k], pieces: pieces.filter((p) => inside(cellRect, anchor(p))), fill: fill?.color });
    }
  }
  return { ...rect, cols: xs, rows: ys.length - 1, cells, ruled: true };
}

/**
 * Horizontal rules only: two or more rules of the same extent (3 pt), the text between the first and
 * last split into rows by baseline and into columns by the vertical gaps it leaves (at least 1 em).
 */
function openTables(h: Segment[], pieces: TextPiece[], pageHeight: number): Table[] {
  const tables: Table[] = [];
  const used = new Set<Segment>();
  for (const a of h) {
    if (used.has(a)) continue;
    const same = h.filter((b) => !used.has(b) && Math.abs(b.from - a.from) <= 3 && Math.abs(b.to - a.to) <= 3).sort((x, y) => x.at - y.at);
    // Rules of the same extent further apart than 30 % of the page belong to different tables.
    const group = [a];
    for (const b of same.filter((x) => x.at > a.at)) {
      if (b.at - group[group.length - 1].at > 0.3 * pageHeight) break;
      group.push(b);
    }
    if (group.length < 2) continue;
    const rect = { x0: a.from, x1: a.to, y0: group[0].at, y1: group[group.length - 1].at };
    // Space-only runs (pdf.js fills gaps with them) would bridge the column gaps.
    const inRegion = pieces.filter((p) => p.str.trim() && inside(rect, anchor(p)));
    if (inRegion.length < 4) continue;
    const size = inRegion.reduce((s, p) => s + p.size, 0) / inRegion.length;
    // Rows: baselines within 0.5 em.
    const rowYs = cluster(
      inRegion.map((p) => p.y),
      0.5 * size,
    );
    // Columns: x ranges covered by no piece, at least 1 em wide.
    const covered = inRegion.map((p) => [p.x, p.x + p.width] as [number, number]).sort((x, y) => x[0] - y[0]);
    const gaps: number[] = [];
    let end = covered[0][1];
    for (const [s, e] of covered.slice(1)) {
      if (s - end >= 1.0 * size) gaps.push((s + end) / 2);
      end = Math.max(end, e);
    }
    if (rowYs.length < 2 || gaps.length < 1) continue;
    const cols = [Math.min(rect.x0, covered[0][0]), ...gaps, Math.max(rect.x1, end)];
    const rowOf = (p: TextPiece) => rowYs.reduce((best, y, i) => (Math.abs(p.y - y) < Math.abs(p.y - rowYs[best]) ? i : best), 0);
    const colOf = (p: TextPiece) => Math.max(0, cols.findIndex((x) => x > anchor(p)[0]) - 1);
    const cells: TableCell[] = [];
    for (let r = 0; r < rowYs.length; r++)
      for (let c = 0; c + 1 < cols.length; c++)
        cells.push({ row: r, col: c, span: 1, pieces: inRegion.filter((p) => rowOf(p) === r && colOf(p) === c) });
    const filledRows = rowYs.filter((_, r) => cells.filter((c) => c.row === r && c.pieces.length).length >= 2).length;
    if (filledRows < Math.max(2, 0.5 * rowYs.length)) continue;
    group.forEach((s) => used.add(s));
    tables.push({ ...rect, cols, rows: rowYs.length, cells, ruled: false });
  }
  return tables;
}

/** Finds the tables bounded by horizontal rules only (the rules, the page's pieces, the page height). */
export type OpenTableFinder = (h: Segment[], pieces: TextPiece[], pageHeight: number) => Table[];

/**
 * Tables on a page and the pieces left outside them. Rules that frame most of the page (a border) and
 * one-cell boxes are not tables. `findOpen` replaces the finder of horizontal-rules-only tables (the
 * Excel export brings its own).
 */
export function findTables(
  pieces: TextPiece[],
  segments: Segment[],
  fills: Fill[],
  page: { width: number; height: number },
  findOpen: OpenTableFinder = openTables,
): { tables: Table[]; rest: TextPiece[] } {
  const h = mergeSegments(segments, "h").filter((s) => s.to - s.from < 0.98 * page.width);
  const v = mergeSegments(segments, "v").filter((s) => s.to - s.from < 0.95 * page.height);
  const tables: Table[] = [];
  const loneH: Segment[] = [];
  for (const g of components(h, v)) {
    if (!g.v.length) {
      loneH.push(...g.h);
      continue;
    }
    const t = ruledTable(g, pieces, fills);
    if (t && t.cells.some((c) => c.pieces.length)) tables.push(t);
    // One stray vertical rule (booktabs with a column separator) does not make a grid.
    else loneH.push(...g.h);
  }
  // Rules in the header and footer bands (running-head underline, footnote rule) frame no table.
  const body = loneH.filter((r) => r.at > 0.08 * page.height && r.at < 0.92 * page.height);
  tables.push(...findOpen(body, pieces, page.height));
  const taken = new Set(tables.flatMap((t) => t.cells.flatMap((c) => c.pieces)));
  return { tables, rest: pieces.filter((p) => !taken.has(p)) };
}
