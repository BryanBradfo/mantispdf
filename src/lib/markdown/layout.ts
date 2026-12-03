import { SOFT_HYPHEN, mergeSpacingDiacritics, normalizeRun, stripSoftHyphens } from "./normalize";
import type { Column, Line, PageText, StyleSpan, TextPiece } from "./types";

/** Pieces whose baselines are closer than this (x font size) share a line. */
export const BASELINE_TOLERANCE = 0.5;
/** A gap wider than this (x font size) between two pieces is a word break. */
export const SPACE_GAP = 0.25;
/** Header and footer band: this share of the page height at the top and at the bottom. */
export const EDGE_ZONE = 0.08;
/** A column gutter is at least this share of the page width... */
export const GUTTER_MIN_WIDTH = 0.02;
/** ...lies between these shares of the page width... */
export const GUTTER_FROM = 0.3;
export const GUTTER_TO = 0.7;
/** ...crossed by at most this share of the rows more than its emptiest point... */
export const GUTTER_SLACK = 0.05;
/** ...and at least this share of the lines sit on one side of it. */
export const ONE_SIDE_SHARE = 0.6;
/** Each column needs at least this many lines (one stray line on the right is not a column). */
export const MIN_COLUMN_LINES = 2;
/** Margin line numbers (review copies): numbers in the outer 15 % of the width... */
export const LINE_NUMBER_BAND = 0.15;
/** ...stacked within this share of the width... */
export const LINE_NUMBER_SPREAD = 0.05;
/** ...on at least this share of the page's rows (and at least 5 of them). */
export const LINE_NUMBER_SHARE = 0.5;

interface Piece extends TextPiece {
  x1: number;
  /** The run ended with a soft hyphen (the word goes on). */
  shy: boolean;
  /** pdf.js gave a space-only run between this piece and the one before it, on the same baseline and size. */
  spaceBefore: boolean;
}

interface Row {
  y: number;
  size: number;
  pieces: Piece[];
}

/** Same baseline (a tenth of an em) and same size (5 %): a superscript is neither. */
const sameRun = (a: { y: number; size: number }, b: { y: number; size: number }) =>
  Math.abs(a.y - b.y) <= 0.1 * a.size && Math.abs(a.size - b.size) <= 0.05 * a.size;

/**
 * Pieces with text, normalised; runs without a usable size or position are left out. A space-only run
 * (often narrower than the word-gap threshold, at a font change) is not kept as a piece but marks the
 * next piece `spaceBefore`, when both neighbours sit on its baseline at its size.
 */
function cleanPieces(page: PageText): Piece[] {
  const out: Piece[] = [];
  let space: { prev: Piece | undefined; y: number; size: number } | null = null;
  for (const p of page.pieces) {
    if (!(p.size > 0) || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.width)) continue;
    const raw = normalizeRun(p.str);
    const shy = raw.trimEnd().endsWith(SOFT_HYPHEN);
    const str = stripSoftHyphens(raw);
    if (str.trim() === "") {
      if (str) space = { prev: out[out.length - 1], y: p.y, size: p.size };
      continue;
    }
    const width = Math.max(0, p.width);
    const piece: Piece = { str, x: p.x, y: p.y, width, size: p.size, x1: p.x + width, shy, spaceBefore: false };
    if (p.font) piece.font = p.font;
    if (p.color) piece.color = p.color;
    if (p.link) piece.link = p.link;
    piece.spaceBefore = !!space?.prev && sameRun(space, space.prev) && sameRun(space, piece);
    space = null;
    out.push(piece);
  }
  return out;
}

/** In the header or footer band of the page (glyph top in the top 8 %, baseline in the bottom 8 %). */
const inEdgeZone = (r: { y: number; size: number }, height: number): "top" | "bottom" | null =>
  r.y - r.size < EDGE_ZONE * height ? "top" : r.y > (1 - EDGE_ZONE) * height ? "bottom" : null;

const NUMERIC = /^\s*\d{1,4}\s*$/;

/**
 * Drop margin line numbers (review copies: "000 001 002..." down the left or right edge): number-only
 * pieces in the outer 15 % of the width, stacked within 5 % of the width, on at least half the rows
 * of the page (and at least 5).
 */
function dropLineNumbers(rows: Row[], width: number): Row[] {
  const need = Math.max(5, LINE_NUMBER_SHARE * rows.length);
  for (const side of ["left", "right"] as const) {
    const inBand = (p: Piece) =>
      NUMERIC.test(p.str) && (side === "left" ? p.x1 <= LINE_NUMBER_BAND * width : p.x >= (1 - LINE_NUMBER_BAND) * width);
    const hits = rows.flatMap((r) => r.pieces.filter(inBand));
    if (hits.length < need) continue;
    const xs = hits.map((p) => p.x);
    if (Math.max(...xs) - Math.min(...xs) > LINE_NUMBER_SPREAD * width) continue;
    for (const r of rows) r.pieces = r.pieces.filter((p) => !inBand(p));
  }
  return rows.filter((r) => r.pieces.length > 0);
}

/** Group pieces by baseline (tolerance 0.5 x the larger font size), each row sorted left to right. */
function groupRows(pieces: Piece[]): Row[] {
  const sorted = [...pieces].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: Row[] = [];
  let row: Row | null = null;
  for (const p of sorted) {
    if (row && Math.abs(p.y - row.y) <= BASELINE_TOLERANCE * Math.max(p.size, row.size)) {
      row.pieces.push(p);
      // The row's baseline is that of its largest text (a superscript does not move it).
      if (p.size > row.size) {
        row.size = p.size;
        row.y = p.y;
      }
    } else {
      row = { y: p.y, size: p.size, pieces: [p] };
      rows.push(row);
    }
  }
  for (const r of rows) {
    r.pieces.sort((a, b) => a.x - b.x);
    // Text drawn twice a hair apart (fake bold) would read "HHeelllloo".
    r.pieces = r.pieces.filter(
      (p, i) => !r.pieces.slice(Math.max(0, i - 3), i).some((q) => q.str === p.str && Math.abs(q.x - p.x) < 0.3 * p.size),
    );
  }
  return rows;
}

interface Gutter {
  x0: number;
  x1: number;
}

/**
 * A column gutter: the widest run of x between 30 % and 70 % of the page width crossed by the fewest
 * rows (only full-width lines such as titles may cross it; a few rows more are tolerated, for lines
 * that run a little into the gap), at least 2 % of the width wide, with at least 60 % of the lines on
 * one side of it and at least two lines on each side.
 */
export function findGutter(rows: { pieces: { x: number; x1: number }[] }[], width: number): Gutter | null {
  if (rows.length < MIN_COLUMN_LINES || !(width > 0)) return null;
  const bins = Math.min(2000, Math.max(100, Math.ceil(width)));
  const step = width / bins;
  const cover = new Int32Array(bins);
  const seen = new Int32Array(bins).fill(-1);
  rows.forEach((row, r) => {
    for (const p of row.pieces) {
      const b0 = Math.max(0, Math.floor(p.x / step));
      const b1 = Math.min(bins - 1, Math.ceil(p.x1 / step) - 1);
      for (let b = b0; b <= b1; b++) {
        if (seen[b] !== r) {
          seen[b] = r;
          cover[b]++;
        }
      }
    }
  });
  const from = Math.ceil((GUTTER_FROM * width) / step);
  const to = Math.min(bins - 1, Math.floor((GUTTER_TO * width) / step) - 1);
  if (to < from) return null;
  let min = Infinity;
  for (let b = from; b <= to; b++) min = Math.min(min, cover[b]);
  const max = min + Math.max(1, Math.ceil(GUTTER_SLACK * rows.length));
  // Widest run at (about) that minimum inside the band, then stretched to where the gap really ends.
  let best: [number, number] | null = null;
  for (let b = from; b <= to; b++) {
    if (cover[b] > max) continue;
    let e = b;
    while (e + 1 <= to && cover[e + 1] <= max) e++;
    if (!best || e - b > best[1] - best[0]) best = [b, e];
    b = e;
  }
  if (!best) return null;
  let [s, e] = best;
  while (s > 0 && cover[s - 1] <= max) s--;
  while (e < bins - 1 && cover[e + 1] <= max) e++;
  const gutter = { x0: s * step, x1: (e + 1) * step };
  if (gutter.x1 - gutter.x0 < GUTTER_MIN_WIDTH * width) return null;

  let left = 0;
  let right = 0;
  let lines = 0;
  for (const row of rows) {
    const split = splitRow(row.pieces, gutter);
    if (!split) {
      lines++;
      continue;
    }
    if (split.left.length) left++;
    if (split.right.length) right++;
    lines += (split.left.length ? 1 : 0) + (split.right.length ? 1 : 0);
  }
  if (left < MIN_COLUMN_LINES || right < MIN_COLUMN_LINES || left + right < ONE_SIDE_SHARE * lines) return null;
  return gutter;
}

/**
 * The row's pieces on each side of the gutter, or null when the row runs across it (a full-width line:
 * one piece spans the gap, or pieces on both sides are closer than half its width). A piece that only
 * runs into the gap goes to the side its middle is on.
 */
function splitRow<P extends { x: number; x1: number }>(pieces: P[], g: Gutter): { left: P[]; right: P[] } | null {
  const tol = Math.min(0.5, (g.x1 - g.x0) / 4);
  const mid = (g.x0 + g.x1) / 2;
  const left: P[] = [];
  const right: P[] = [];
  for (const p of pieces) {
    if (p.x <= g.x0 + tol && p.x1 >= g.x1 - tol) return null;
    if ((p.x + p.x1) / 2 < mid) left.push(p);
    else right.push(p);
  }
  // Words that merely sit either side of the gap a word space apart (a centred author line) are one line.
  if (left.length && right.length && right[0].x - Math.max(...left.map((p) => p.x1)) < (g.x1 - g.x0) / 2) return null;
  return { left, right };
}

interface Draft {
  pieces: Piece[];
  column: Column;
}

/** Join a line's pieces: a space where the gap exceeds 0.25 em and neither side has one already. */
function joinPieces(pieces: Piece[], baseline?: { y: number; size: number }): { text: string; softHyphen: boolean; xAt: (offset: number) => number; runs?: StyleSpan[] } {
  let text = "";
  const spans: (SpanStyle & { x0: number; x1: number })[] = [];
  let prev: Piece | null = null;
  for (const p of pieces) {
    let s = p.str.replace(/ {2,}/g, " ");
    if (prev) {
      const gap = p.x - prev.x1;
      const wanted = gap > SPACE_GAP * p.size || (p.spaceBefore && gap > -0.1 * p.size);
      if (wanted && !text.endsWith(" ") && !s.startsWith(" ")) text += " ";
    }
    if (text === "" || text.endsWith(" ")) s = s.replace(/^ +/, "");
    if (s) {
      spans.push({ start: text.length, end: text.length + s.length, x0: p.x, x1: p.x1, font: p.font, color: p.color, link: p.link, size: p.size, script: scriptOf(p, baseline) });
      text += s;
    }
    prev = p;
  }
  const last = pieces[pieces.length - 1];
  const xAt = (offset: number): number => {
    for (const sp of spans) {
      if (offset < sp.end) {
        const k = Math.max(0, offset - sp.start) / Math.max(1, sp.end - sp.start);
        return sp.x0 + (sp.x1 - sp.x0) * k;
      }
    }
    return last ? last.x1 : 0;
  };
  const joined = mergeSpacingDiacritics(text.trimEnd());
  return { text: joined, softHyphen: !!last?.shy, xAt, runs: styleRuns(spans, joined.length) };
}

/** A smaller piece whose baseline sits a fifth of an em or more above (below) the line's. */
function scriptOf(p: Piece, baseline?: { y: number; size: number }): "super" | "sub" | undefined {
  if (!baseline || p.size > 0.9 * baseline.size) return undefined;
  if (baseline.y - p.y > 0.2 * baseline.size) return "super";
  if (p.y - baseline.y > 0.1 * baseline.size) return "sub";
  return undefined;
}

interface SpanStyle {
  start: number;
  end: number;
  font?: string;
  color?: string;
  link?: string;
  size: number;
  script?: "super" | "sub";
}

/**
 * The pieces' styles as runs over the joined text (a space between two pieces goes to the run before
 * it; neighbours of the same style are merged). None when no piece carried a style. Offsets are those
 * of the text before diacritics were merged, clipped to the final length.
 */
function styleRuns(spans: SpanStyle[], length: number): StyleSpan[] | undefined {
  if (!spans.some((s) => s.font || s.color || s.link)) return undefined;
  const runs: StyleSpan[] = [];
  spans.forEach((s, i) => {
    const start = i === 0 ? 0 : Math.min(length, s.start);
    const end = Math.min(length, i + 1 < spans.length ? spans[i + 1].start : length);
    if (end <= start) return;
    const prev = runs[runs.length - 1];
    const size = Math.round(s.size * 2) / 2;
    if (prev && prev.font === s.font && prev.color === s.color && prev.link === s.link && prev.size === size && prev.script === s.script) prev.end = end;
    else runs.push({ start, end, font: s.font, color: s.color, size, ...(s.script ? { script: s.script } : {}), ...(s.link ? { link: s.link } : {}) });
  });
  return runs;
}

/** The font size carrying most characters, and the baseline of its first piece. */
function dominant(pieces: Piece[]): { size: number; y: number } {
  const chars = new Map<number, number>();
  for (const p of pieces) chars.set(p.size, (chars.get(p.size) ?? 0) + p.str.trim().length);
  let size = pieces[0].size;
  for (const [s, n] of chars) if (n > (chars.get(size) ?? 0)) size = s;
  return { size, y: (pieces.find((p) => p.size === size) ?? pieces[0]).y };
}

function bounds(drafts: Draft[]): { left: number; right: number } {
  let left = Infinity;
  let right = -Infinity;
  for (const d of drafts)
    for (const p of d.pieces) {
      left = Math.min(left, p.x);
      right = Math.max(right, p.x1);
    }
  return { left, right };
}

/**
 * The lines of one page in reading order. On a two-column page the left column is read before the
 * right one, band by band between full-width lines, which keep their place by y.
 */
export function pageLines(page: PageText, pageIndex: number): Line[] {
  const rows = dropLineNumbers(groupRows(cleanPieces(page)), page.width);
  if (!rows.length) return [];
  // The gutter is looked for between the header and footer bands: a centred page number or running
  // header would cross it. Every row is then split by it.
  const gutter = findGutter(
    rows.filter((r) => !inEdgeZone(r, page.height)),
    page.width,
  );

  let ordered: Draft[];
  if (!gutter) {
    ordered = rows.map((r) => ({ pieces: r.pieces, column: "full" }));
  } else {
    const full: Draft[] = [];
    const sides: Draft[] = [];
    for (const r of rows) {
      const split = splitRow(r.pieces, gutter);
      if (!split) full.push({ pieces: r.pieces, column: "full" });
      else {
        if (split.left.length) sides.push({ pieces: split.left, column: "left" });
        if (split.right.length) sides.push({ pieces: split.right, column: "right" });
      }
    }
    // Band k: the side lines below full line k-1 and above full line k (one binary search per line).
    full.sort((a, b) => dominant(a.pieces).y - dominant(b.pieces).y);
    const fullY = full.map((f) => dominant(f.pieces).y);
    const bandOf = (y: number) => {
      let lo = 0;
      let hi = fullY.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (fullY[mid] < y) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const bands: { left: Draft[]; right: Draft[] }[] = Array.from({ length: full.length + 1 }, () => ({ left: [], right: [] }));
    for (const d of sides) bands[bandOf(dominant(d.pieces).y)][d.column === "left" ? "left" : "right"].push(d);
    ordered = [];
    bands.forEach((band, k) => {
      ordered.push(...band.left, ...band.right);
      if (k < full.length) ordered.push(full[k]);
    });
  }

  const edges: Record<Column, { left: number; right: number }> = {
    full: bounds(ordered),
    left: bounds(ordered.filter((d) => d.column === "left")),
    right: bounds(ordered.filter((d) => d.column === "right")),
  };
  const lines: Line[] = [];
  for (const d of ordered) {
    const { text, softHyphen, xAt, runs } = joinPieces(d.pieces, dominant(d.pieces));
    if (!text) continue;
    const { size, y } = dominant(d.pieces);
    const x0 = d.pieces[0].x;
    const x1 = Math.max(...d.pieces.map((p) => p.x1));
    const zone = inEdgeZone({ y, size }, page.height);
    const edge = edges[d.column];
    const line: Line = { page: pageIndex, text, x0, x1, y, size, column: d.column, blockLeft: edge.left, blockRight: edge.right, zone, softHyphen, xAt };
    if (runs) line.runs = runs;
    lines.push(line);
  }
  return lines;
}
