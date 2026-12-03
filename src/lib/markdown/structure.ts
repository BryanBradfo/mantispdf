import type { Block, Line, StyleSpan } from "./types";

/** A heading is at least this many times the body size... */
export const HEADING_RATIO = 1.15;
/** ...and at most this many characters long. */
export const HEADING_MAX_CHARS = 120;
/** A gap wider than this many times the page's median line gap starts a paragraph. */
export const PARAGRAPH_GAP = 1.5;
/** A repeated header or footer is on at least this share of the pages... */
export const REPEAT_SHARE = 0.5;
/** ...and on at least this many pages. */
export const REPEAT_MIN_PAGES = 3;
/** A line "ends early" when it stops this many body sizes short of its text block's right edge. */
const EARLY_END = 2;

/** Sizes are compared rounded to half a point (16 and 15.98 are the same size). */
const round = (size: number) => Math.round(size * 2) / 2;

/** Lone page numbers: "3", "- 3 -", "Page 3", "3 / 12", "Page 3 of 12", "Page 3 sur 12", "p. 3". */
const PAGE_NUMBER = [
  /^\d{1,4}$/,
  /^[-–—]\s*\d{1,4}\s*[-–—]$/,
  /^(page|p\.)\s*\d{1,4}$/i,
  /^\d{1,4}\s*\/\s*\d{1,4}$/,
  /^page\s*\d{1,4}\s*(\/|of|sur|de)\s*\d{1,4}$/i,
  /^(?=[ivxlc])c{0,3}(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/,
];

export function isPageNumber(text: string): boolean {
  const t = text.trim();
  return PAGE_NUMBER.some((re) => re.test(t));
}

/** A running header or footer seen as the same line whatever its page number. */
const repeatKey = (text: string) => text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();

/**
 * Drop running headers and footers: a line in the top or bottom 8 % of its page whose text (digits
 * as `#`) is found there on at least half the pages and at least 3 of them, and lone page numbers there.
 */
export function dropHeadersFooters(pages: Line[][], pageCount: number): Line[][] {
  const seen = new Map<string, Set<number>>();
  for (const lines of pages)
    for (const l of lines) {
      if (!l.zone) continue;
      const key = repeatKey(l.text);
      const set = seen.get(key) ?? new Set<number>();
      set.add(l.page);
      seen.set(key, set);
    }
  const need = Math.max(REPEAT_MIN_PAGES, REPEAT_SHARE * pageCount);
  return pages.map((lines) =>
    lines.filter((l) => !l.zone || !(isPageNumber(l.text) || (seen.get(repeatKey(l.text))?.size ?? 0) >= need)),
  );
}

/** The font size that carries the most characters. */
export function bodySize(lines: Line[]): number {
  const chars = new Map<number, number>();
  for (const l of lines) chars.set(round(l.size), (chars.get(round(l.size)) ?? 0) + l.text.length);
  let best = 0;
  let size = 0;
  for (const [s, n] of chars) if (n > best || (n === best && s < size)) [best, size] = [n, s];
  return size;
}

const isHeadingLine = (l: Line, body: number) =>
  round(l.size) >= HEADING_RATIO * body && l.text.length <= HEADING_MAX_CHARS && /\p{L}/u.test(l.text);

/** Heading sizes, largest first: `#`, `##`, then `###` for all the smaller ones. */
export function headingLevels(lines: Line[], body: number): Map<number, 1 | 2 | 3> {
  const sizes = [...new Set(lines.filter((l) => isHeadingLine(l, body)).map((l) => round(l.size)))].sort((a, b) => b - a);
  return new Map(sizes.map((s, i) => [s, Math.min(3, i + 1) as 1 | 2 | 3]));
}

function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Median baseline gap between consecutive body lines of each page (document median when a page has too few). */
function lineGaps(pages: Line[][], body: number): number[] {
  const per = pages.map((lines) => {
    const gaps: number[] = [];
    for (let i = 1; i < lines.length; i++) {
      const [a, b] = [lines[i - 1], lines[i]];
      if (a.column === b.column && b.y > a.y && round(a.size) === body && round(b.size) === body) gaps.push(b.y - a.y);
    }
    return gaps;
  });
  const all = per.flat();
  const fallback = all.length ? median(all) : 1.2 * body;
  return per.map((g) => (g.length >= 3 ? median(g) : fallback));
}

/** Lines a text block needs before its own right edge is trusted. */
const EDGE_MIN_LINES = 3;

/**
 * The right edge of a line's text block: its page's own when the block has a few lines, otherwise the
 * median of the same kind of block on the other pages (a last page with two lines says little).
 */
function rightEdges(pages: Line[][]): (l: Line) => number {
  const counts = new Map<string, number>();
  const key = (l: Line) => `${l.page}/${l.column}`;
  for (const lines of pages) for (const l of lines) counts.set(key(l), (counts.get(key(l)) ?? 0) + 1);
  const trusted = (l: Line) => (counts.get(key(l)) ?? 0) >= EDGE_MIN_LINES;
  const typical = new Map<string, number>();
  for (const column of ["full", "left", "right"]) {
    const edges = pages.flatMap((lines) => {
      const l = lines.find((x) => x.column === column && trusted(x));
      return l ? [l.blockRight] : [];
    });
    if (edges.length) typical.set(column, median(edges));
  }
  return (l) => (trusted(l) ? l.blockRight : typical.get(l.column) ?? l.blockRight);
}

interface Marker {
  ordered: boolean;
  number: number;
  /** Offset where the item's text starts. */
  offset: number;
}

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };

function romanValue(s: string): number {
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const v = ROMAN[s[i]];
    const next = ROMAN[s[i + 1]] ?? 0;
    total += v < next ? -v : v;
  }
  return total;
}

/** Bullets: these may touch the text; "-", "*", "·" and "–" need a space after them. Symbol-font bullets too. */
const BULLET_TIGHT = /^[•◦▪‣●○■□▫►▸➢➤∙\uF0A7\uF0B7\uF0D8\uF076\uF0FC] ?(?=\S)/u;
const BULLET_SPACED = /^[-*·–−] +(?=\S)/u;
const NUMBERED = /^(\d{1,3})[.)] +(?=\S)/;
const ROMAN_ITEM = [/^\(([ivx]{1,5})\) +(?=\S)/, /^([ivx]{1,5})[.)] +(?=\S)/];
const LETTER_ITEM = [/^\(([a-z])\) +(?=\S)/, /^([a-z])\) +(?=\S)/];

const first = (res: RegExp[], text: string) => res.map((re) => re.exec(text)).find((m) => m !== null) ?? null;

/** The list marker a line starts with, if any. */
export function listMarker(text: string): Marker | null {
  let m = BULLET_TIGHT.exec(text) ?? BULLET_SPACED.exec(text);
  if (m) return { ordered: false, number: 0, offset: m[0].length };
  if ((m = NUMBERED.exec(text))) return { ordered: true, number: Number(m[1]), offset: m[0].length };
  // "(i)", "i)" and "i." are roman numerals (also when "i" could be a letter), "(a)" and "a)" letters.
  if ((m = first(ROMAN_ITEM, text))) return { ordered: true, number: romanValue(m[1]), offset: m[0].length };
  if ((m = first(LETTER_ITEM, text))) return { ordered: true, number: m[1].charCodeAt(0) - 96, offset: m[0].length };
  return null;
}

const SENTENCE_END = /[.!?:;…"”»)\]]$/u;
const HYPHEN_END = /\p{L}[-‐]$/u;

/**
 * Join the next line's text to a paragraph: "exam-" + "ple" = "example"; a soft hyphen joins as is.
 * `keepHyphen` (Word export) may keep a real hyphen before a lowercase word ("well-" + "known").
 */
export function joinLine(text: string, prev: Line, next: string, keepHyphen?: (text: string, next: string) => boolean): string {
  if (prev.softHyphen) return text + next;
  if (HYPHEN_END.test(text)) return /^\p{Ll}/u.test(next) && !keepHyphen?.(text, next) ? text.slice(0, -1) + next : text + next;
  return `${text} ${next}`;
}

/** Style runs of a line's text from `offset` on, shifted to start at `at`. */
function shiftRuns(runs: StyleSpan[] | undefined, offset: number, at: number): StyleSpan[] {
  if (!runs) return [];
  return runs
    .filter((r) => r.end > offset)
    .map((r) => ({ ...r, start: Math.max(0, r.start - offset) + at, end: r.end - offset + at }));
}

/** Shared by every open block: its lines and the style runs of its text so far. */
interface Tracked {
  text: string;
  last: Line;
  lines: Line[];
  runs: StyleSpan[];
}

/**
 * Add line `l` (its text from `offset`) to an open block whose joined text is now `joined`. The text
 * before stays a prefix (minus a dropped hyphen), the new text its suffix: the style runs follow.
 */
function track(o: Tracked, l: Line, joined: string, offset = 0): void {
  const next = l.text.slice(offset);
  const at = joined.length - next.length;
  o.runs = o.runs
    .filter((r) => r.start < at)
    .map((r) => ({ ...r, end: Math.min(r.end, at) }))
    .concat(shiftRuns(l.runs, offset, at));
  o.text = joined;
  o.last = l;
  o.lines.push(l);
}

type Open = Tracked &
  (
    | { kind: "heading"; size: number; level: 1 | 2 | 3 }
    | { kind: "paragraph" }
    | { kind: "item"; ordered: boolean; number: number; depth: number; marker: number }
  );

/**
 * Lines (per page, in reading order, headers and footers already dropped) to blocks: headings by
 * size, list items with their continuation lines, and paragraphs that flow across columns and pages.
 */
export function buildBlocks(pages: Line[][]): Block[] {
  const all = pages.flat();
  if (!all.length) return [];
  const body = bodySize(all);
  const levels = headingLevels(all, body);
  const gaps = lineGaps(pages, body);
  const blocks: Block[] = [];
  let open: Open | null = null;
  /** Marker indents (from the text block's left edge) of the list being read, outermost first. */
  let stack: number[] = [];

  const close = () => {
    if (!open) return;
    const src = { lines: open.lines, ...(open.runs.length ? { runs: open.runs } : {}) };
    if (open.kind === "heading") blocks.push({ kind: "heading", level: open.level, text: open.text, ...src });
    else if (open.kind === "paragraph") blocks.push({ kind: "paragraph", text: open.text, ...src });
    else blocks.push({ kind: "item", ordered: open.ordered, number: open.number, depth: open.depth, text: open.text, ...src });
    open = null;
  };
  const start = (l: Line, offset = 0) => ({ text: l.text.slice(offset), last: l, lines: [l], runs: shiftRuns(l.runs, offset, 0) });
  const right = rightEdges(pages);
  const indent = (l: Line) => l.x0 - l.blockLeft;
  const endedEarly = (l: Line) => l.x1 < right(l) - EARLY_END * body;

  /** Does `l` go on with the text whose last line is `p`? */
  const continues = (p: Line, l: Line, paragraph: boolean): boolean => {
    if (p.page === l.page && p.column === l.column && l.y > p.y) {
      if (l.y - p.y > PARAGRAPH_GAP * gaps[l.page]) return false;
      // Indent against the line above: a block indented on both sides (an abstract) is not a new
      // paragraph on every line; a first-line indent still is.
      return !(paragraph && l.x0 - p.x0 > body && endedEarly(p));
    }
    // A new column or page: a first-line indent starts a paragraph; otherwise the text goes on when the
    // last line was cut (hyphen, full width, no sentence end) or the next one starts in lower case.
    if (paragraph && indent(l) > body) return false;
    if (p.softHyphen || HYPHEN_END.test(p.text) || !endedEarly(p) || !SENTENCE_END.test(p.text)) return true;
    return /^\p{Ll}/u.test(l.text);
  };

  // "* " starts an item only next to another "* " line: alone it is a footnote mark ("* Lead authors").
  const star = all.map((l) => /^\* +\S/.test(l.text));
  for (const [i, l] of all.entries()) {
    const level = isHeadingLine(l, body) ? levels.get(round(l.size)) : undefined;
    if (level) {
      stack = [];
      const o = open as Open | null;
      if (o?.kind === "heading" && o.size === round(l.size) && o.last.page === l.page && l.y > o.last.y && l.y - o.last.y <= 2 * l.size) {
        track(o, l, `${o.text} ${l.text}`);
        continue;
      }
      close();
      open = { kind: "heading", size: round(l.size), level, ...start(l) };
      continue;
    }

    const marker = star[i] && !star[i - 1] && !star[i + 1] ? null : listMarker(l.text);
    if (marker) {
      close();
      const at = indent(l);
      while (stack.length && stack[stack.length - 1] > at + 0.5 * body) stack.pop();
      if (!stack.length || at > stack[stack.length - 1] + 0.5 * body) stack.push(at);
      else stack[stack.length - 1] = at;
      open = {
        kind: "item",
        ordered: marker.ordered,
        number: marker.number,
        depth: stack.length - 1,
        marker: at,
        ...start(l, marker.offset),
      };
      continue;
    }

    const o = open as Open | null;
    if (o?.kind === "item" && indent(l) >= o.marker + 0.5 * body && continues(o.last, l, false)) {
      track(o, l, joinLine(o.text, o.last, l.text));
      continue;
    }
    if (o?.kind === "paragraph" && continues(o.last, l, true)) {
      track(o, l, joinLine(o.text, o.last, l.text));
      continue;
    }
    close();
    stack = [];
    open = { kind: "paragraph", ...start(l) };
  }
  close();
  return blocks;
}
