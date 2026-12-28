import type { Canvas } from "../pptx/canvas";
import { BLACK, WHITE, type Colour } from "../pptx/colour";
import { fromSymbolFont, type FontBook } from "../pptx/fonts";
import { chain, translate, type Matrix } from "../pptx/matrix";
import { Path } from "../pptx/path";
import type { Theme } from "../pptx/theme";
import type { El } from "../pptx/xml";
import type { Inline, Link, Note, Paragraph } from "./model";
import { formatNumber } from "./numbering";
import type { Border, ParaProps, RunProps, TabStop } from "./props";
import { borderStrokes, type Place, type Sink } from "./sink";
import type { Styles } from "./styles";

/** A box standing in a line: `m` puts its left end on the baseline at the origin. */
export interface Box {
  width: number;
  ascent: number;
  descent: number;
  paint(canvas: Canvas, m: Matrix): void | Promise<void>;
}

/** Something anchored to a paragraph, placed on the page by the pager. */
export interface Anchor {
  width: number;
  height: number;
  /** Place across and down: from what, then an alignment, a distance or a share (`of`) of it. */
  h: { from: string; align?: string; offset: number; of?: number };
  v: { from: string; align?: string; offset: number; of?: number };
  /** Size as a share of the page, of the room between the margins or of a margin; `width` and `height` follow. */
  share?: { w?: { from: string; of: number }; h?: { from: string; of: number } };
  wrap: "none" | "square" | "topBottom";
  /** Sides text may stand on. */
  side: "both" | "left" | "right" | "largest";
  /** Room kept clear: top, right, bottom, left. */
  clear: [number, number, number, number];
  behind: boolean;
  /** Footnotes called from the text in it. */
  notes?: Note[];
  order: number;
  paint(canvas: Canvas, m: Matrix): void | Promise<void>;
}

/** Page numbers as they stand where the text is laid out. */
export interface PageValues {
  page: number;
  format?: string;
  pages: number;
  sectionPages: number;
}

export interface TextEnv {
  canvas: Canvas;
  fonts: FontBook;
  theme: Theme;
  styles: Styles;
  /** Distance of the default tab stops. */
  tab: number;
  /** Line pitch of the section's grid, 0 without one. */
  pitch: number;
  values: PageValues;
  /** Places of the bookmarks, from the pass before; `label` is the page number shown there. */
  places: Map<string, Place & { label: string }>;
  /** Set when the text shows something only a finished layout knows. */
  asks: { page: boolean; pages: boolean };
  /** Share of its width a space may give up in justified text. */
  shrink: number;
  /** Justified text fills the lines that end with a forced break too. */
  fullBreaks: boolean;
  /** Colour of text that says none: that of the shape it stands in. */
  ink?: Colour;
  drawing(el: El, part: string): Promise<{ box?: Box; anchors: Anchor[] }>;
  math(el: El, r: RunProps, display: boolean): Promise<Box | undefined>;
}

export interface Span {
  text: string;
  font: number;
  size: number;
  spacing: number;
  stretch: number;
  rise: number;
  flags: number;
  box: readonly [number, number];
  colour: Colour;
  ground?: Colour;
  underline?: { style: string; colour: Colour };
  strike?: boolean;
  border?: Border;
  link?: Link;
  tab?: boolean;
  object?: Box;
  note?: Note;
  marks?: string[];
}

/** The text between two page or column breaks. */
export interface Part {
  spans: Span[];
  end?: "page" | "column";
  anchors: Anchor[];
  empty: boolean;
  /** Middle and right stops wanted by "place" tabs. */
  places: string[];
  /** Its lines where nothing floats, for the pages it goes on. */
  plain?: { key: string; raw: { id: number; lines: Raw[] } };
}

export interface Prepared {
  para: Paragraph;
  p: ParaProps;
  parts: Part[];
  label?: { spans: Span[]; suffix: "tab" | "space" | "nothing"; align: string };
  title: string;
}

/** Where lines may stand: a column, less what floats in it. */
export interface Space {
  width: number;
  floats: Float[];
}
/** In the coordinates of the column, the clear room around included. */
export interface Float {
  x: number;
  y: number;
  w: number;
  h: number;
  side: Anchor["side"] | "none";
}

export interface Line {
  id: number;
  index: number;
  /** From the column's left edge and from where the paragraph's text starts. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Of the baseline, from `y`. */
  base: number;
  ascent: number;
  descent: number;
  runs: { span: number; x: number; width: number }[];
  spans: Span[];
  slot: [number, number];
  label?: Line;
  notes: Note[];
}

/** A long paragraph is laid out in pieces: from this many characters at its next forced break, at the latest from that many. */
const [LONG, LONGEST] = [20_000, 120_000];

const KEEP = 8;
const OBJECT = 4;
const FULL = 16;
const NO_KERNING = 32;
const NO_LIGATURES = 64;
/** Room between HTML paragraphs. */
const AUTO_SPACE = 14;
const isDark = (c: Colour | null | undefined) => !!c && c.a > 0.5 && 0.299 * c.r + 0.587 * c.g + 0.114 * c.b < 0.35;

/** The ground text stands on: a cell's or the paragraph's. */
export async function prepare(para: Paragraph, env: TextEnv, ground?: Colour | null): Promise<Prepared> {
  const { p } = para;
  const behind = p.shade ?? ground;
  const parts: Part[] = [{ spans: [], anchors: [], empty: true, places: [] }];
  const part = () => parts[parts.length - 1];
  let length = 0;
  const cut = (end?: Part["end"]) => {
    part().end = end;
    parts.push({ spans: [], anchors: [], empty: true, places: [] });
    length = 0;
  };
  let marks: string[] = [];
  let title = "";
  const push = (spans: Span[], blank = false) => {
    if (spans.length === 0) return;
    if (marks.length > 0) {
      spans[0].marks = marks;
      marks = [];
    }
    part().spans.push(...spans);
    if (!blank) part().empty = false;
  };
  for (const i of para.inlines) {
    switch (i.kind) {
      case "text":
        title += i.text;
        for (const text of i.text.length > LONG ? (i.text.match(/[^]{1,20000}(?:\s|$)|[^]{1,20000}/g) ?? []) : [i.text]) {
          if (length + text.length > LONGEST) cut();
          length += text.length;
          push(await textSpans(text, i, env, behind));
        }
        break;
      case "tab": case "place": {
        title += " ";
        const spans = await textSpans("\t", i, env, behind);
        for (const s of spans) Object.assign(s, { tab: true, flags: s.flags | KEEP });
        if (i.kind === "place") part().places.push(i.align);
        push(spans);
        break;
      }
      case "break":
        if (i.what === "line") {
          title += " ";
          if (length > LONG) cut();
          else push((await textSpans("\n", i, env, behind)).map((s) => ({ ...s, flags: s.flags | (env.fullBreaks ? FULL : 0) })));
        } else {
          cut(i.what);
        }
        break;
      case "field":
        push(await textSpans(fieldText(i, env), i, env, behind));
        break;
      case "drawing": {
        const d = await env.drawing(i.el, i.part);
        part().anchors.push(...d.anchors);
        if (d.box) push([await objectSpan(d.box, i, env)]);
        break;
      }
      case "math": {
        const box = await env.math(i.el, i.r, i.block !== undefined);
        if (box) push([await objectSpan(box, i, env)]);
        break;
      }
      case "note": {
        const spans = await textSpans(i.text, i, env, behind);
        if (spans.length === 0) spans.push({ ...(await objectSpan({ width: 0, ascent: 0, descent: 0, paint: () => undefined }, i, env)) });
        spans[0].note = i.note;
        push(spans);
        break;
      }
      case "bookmark": marks.push(i.name); break;
    }
  }
  for (const q of parts) {
    // A break at the very end leaves an empty line; an empty paragraph is as tall as its mark.
    if (q.spans.length === 0 || q.spans[q.spans.length - 1].text.endsWith("\n")) q.spans.push(...(await emptySpan(para.mark, env)));
  }
  if (marks.length > 0) (part().spans[part().spans.length - 1].marks ??= []).push(...marks);
  let label: Prepared["label"];
  if (para.label && para.label.text !== "") {
    const { text, run, suffix, align } = para.label;
    label = { spans: await textSpans(text, { r: run }, env, behind), suffix, align };
    if (label.spans.length === 0) label = undefined;
  }
  const alone = para.inlines.filter((i) => i.kind !== "bookmark");
  const maths = alone.find((i) => i.kind === "math" && i.block);
  // A formula on its own line is centred, whatever the paragraph says.
  const align = maths?.kind === "math" && alone.every((i) => i.kind === "math" || i.kind === "break") ? { left: "left", right: "right" }[maths.block ?? ""] ?? "center" : undefined;
  return { para, p: align ? { ...p, align } : p, parts, label, title: `${label ? `${para.label?.text} ` : ""}${title}`.replace(/[\uf000-\uf0ff]/g, "").replace(/\s+/g, " ").trim() };
}

function fieldText(i: Extract<Inline, { kind: "field" }>, env: TextEnv): string {
  const { values } = env;
  switch (i.field) {
    case "PAGE":
      env.asks.page = true;
      return formatNumber(values.page, i.format ?? values.format);
    case "NUMPAGES":
      env.asks.pages = true;
      return formatNumber(values.pages, i.format);
    case "SECTIONPAGES":
      env.asks.pages = true;
      return formatNumber(values.sectionPages, i.format);
    case "PAGEREF":
      env.asks.pages = true;
      return env.places.get(i.target)?.label ?? i.saved;
  }
}

const emptySpan = async (r: RunProps, env: TextEnv) => textSpans("", { r }, env);

async function objectSpan(object: Box, { r, link }: { r: RunProps; link?: Link }, env: TextEnv): Promise<Span> {
  const rise = r.rise ?? 0;
  const [base] = await textSpans("", { r }, env);
  return { ...base, text: "\ufffc", size: 1, spacing: Math.max(0, object.width), stretch: 1, rise, flags: OBJECT, box: [Math.max(0, object.ascent + rise), Math.max(0, object.descent - rise)], ground: undefined, underline: undefined, strike: false, link, object };
}

async function textSpans(text: string, { r, link }: { r: RunProps; link?: Link }, env: TextEnv, ground?: Colour | null): Promise<Span[]> {
  if (r.smallCaps && !r.caps && /\p{Ll}/u.test(text)) {
    const small = { ...r, smallCaps: false, caps: true, size: (r.size ?? 10) * 0.8 };
    const out: Span[] = [];
    for (const piece of text.match(/\p{Ll}+|\P{Ll}+/gu) ?? []) out.push(...(await textSpans(piece, { r: /\p{Ll}/u.test(piece) ? small : { ...r, smallCaps: false }, link }, env, ground)));
    return out;
  }
  const latin = r.ascii || "Times New Roman";
  let shown = r.caps ? text.toUpperCase() : text;
  shown = fromSymbolFont(shown, latin) ?? (/[\uf000-\uf0ff]/.test(shown) ? fromSymbolFont(shown, "Symbol") : null) ?? shown;
  const full = Math.min(1638, Math.max(1, r.size ?? 10));
  const raised = r.vertical === "superscript" ? 0.33 : r.vertical === "subscript" ? -0.12 : 0;
  const behind = r.shade ?? r.highlight ?? ground;
  const colour = r.colour ?? (r.colour === undefined ? env.ink : undefined) ?? (isDark(behind) ? WHITE : BLACK);
  const pieces = await env.fonts.split(shown, { latin, eastAsian: r.eastAsia ?? "", complex: r.complex ?? "", bold: r.bold ?? false, italic: r.italic ?? false, lang: r.lang });
  return pieces.map((piece): Span => ({
    text: piece.text,
    font: piece.font,
    size: raised ? full * 0.65 : full,
    spacing: r.spacing ?? 0,
    stretch: piece.stretch * (r.scale ?? 1),
    rise: raised * full + (r.rise ?? 0),
    flags: (piece.fakeBold ? 1 : 0) + (piece.fakeItalic ? 2 : 0) + (r.underline && /^\s+$/.test(piece.text) ? KEEP : 0) + (full >= (r.kern ?? Infinity) ? 0 : NO_KERNING) + (r.ligatures && !r.spacing ? 0 : NO_LIGATURES),
    box: piece.box ?? [0, 0],
    colour,
    ground: r.highlight ?? r.shade ?? undefined,
    underline: r.underline ? { style: r.underline.style, colour: r.underline.colour ?? colour } : undefined,
    strike: r.strike,
    border: r.border ?? undefined,
    link,
  }));
}

/** A few words on one line, as a box: for formulas and fitted text. */
export async function phrase(env: TextEnv, text: string, r: RunProps): Promise<Box> {
  const spans = await textSpans(text, { r }, env);
  const { id, lines } = rawLayout(env, spans.map((s) => ({ ...s, flags: s.flags | KEEP })), [1e6, 1e6, 0, 0, env.tab], [], [], false, false);
  const { width, ascent, descent } = lines[0];
  return { width, ascent, descent, paint: (canvas, m) => canvas.text(m, (put) => put(id, 0, 0, 0, spans.map((s) => s.colour))) };
}

/** The free stretches of the column between `y` and `y + h`, or where to look next. */
function free(space: Space, y: number, h: number): { spans: [number, number][] } | { next: number } {
  let spans: [number, number][] = [[0, space.width]];
  let next = Infinity;
  const least = Math.min(48, space.width * 0.35);
  for (const f of space.floats) {
    if (f.y + f.h <= y + 0.01 || f.y >= y + h - 0.01 || f.x >= space.width || f.x + f.w <= 0) continue;
    next = Math.min(next, f.y + f.h);
    const [from, to] = f.side === "none" ? [-Infinity, Infinity] : f.side === "left" ? [f.x, Infinity] : f.side === "right" ? [-Infinity, f.x + f.w] : [f.x, f.x + f.w];
    spans = spans.flatMap(([a, b]): [number, number][] => [[a, Math.min(b, from)], [Math.max(a, to), b]]);
    if (f.side === "largest") spans = spans.sort((a, b) => b[1] - b[0] - (a[1] - a[0])).slice(0, 1);
    spans = spans.filter(([a, b]) => b - a >= least);
  }
  return spans.length > 0 || next === Infinity ? { spans: spans.length > 0 ? spans : [[0, space.width]] } : { next };
}

interface Raw {
  width: number;
  ascent: number;
  descent: number;
  runs: Line["runs"];
}

function rawLayout(env: TextEnv, spans: Span[], frame: number[], slots: [number, number][], tabs: number[], rtl: boolean, justify: boolean): { id: number; lines: Raw[] } {
  const out = env.canvas.writer.layout(
    spans.map((s) => s.text),
    spans.map((s) => String(s.font)),
    Float64Array.from(spans.flatMap((s) => [s.size, s.spacing, s.stretch, s.object ? 0 : s.rise, s.flags, ...s.box])),
    Float64Array.from([...frame, ...slots.flat()]),
    Float64Array.from(tabs),
    rtl ? 1 : 0,
    justify ? env.shrink : -1,
  );
  let i = 0;
  const next = () => out[i++];
  const id = next();
  const lines = Array.from({ length: next() }, () => {
    const [width, ascent, descent] = [next(), next(), next()];
    next();
    return { width, ascent, descent, runs: Array.from({ length: next() }, () => ({ span: next(), x: next(), width: next() })) };
  });
  return { id, lines };
}

/** Width of text that never wraps, and the width of its longest word. */
export function measure(prep: Prepared, env: TextEnv): { least: number; most: number } {
  const count = env.canvas.writer.paragraph_count();
  let [least, most] = [0, 0];
  for (const part of prep.parts) {
    const widest = (spans: Span[]) => rawLayout(env, spans, [1e6, 1e6, 0, 0, env.tab], [], [], false, false).lines.reduce((w, l) => Math.max(w, l.width), 0);
    most = Math.max(most, widest(part.spans));
    least = Math.max(least, widest(part.spans.flatMap((s) => (s.object ? [{ ...s }, { ...s, object: undefined, text: "\n", flags: 0, size: 1, spacing: 0, box: [0, 0] }] : [{ ...s, text: s.text.replace(/[ \t\u3000-\u9fff]+|(?<=[-\u2010\u2013\u2014])/g, "\n") }]))));
  }
  const { p } = prep;
  const label = prep.label ? rawLayout(env, prep.label.spans, [1e6, 1e6, 0, 0, env.tab], [], [], false, false).lines[0].width + 6 : 0;
  env.canvas.writer.forget_paragraphs(count);
  const side = Math.max(0, p.left ?? 0) + Math.max(0, p.right ?? 0) + Math.max(0, prep.label ? label - Math.max(0, -(p.first ?? 0)) : (p.first ?? 0));
  return { least: least + side, most: most + side };
}

/** Height and baseline of a line under the paragraph's line spacing. */
function lineBox(raw: Raw, spans: Span[], p: ParaProps, pitch: number): { height: number; base: number } {
  const natural = raw.ascent + raw.descent;
  const line = p.line ?? 1;
  if (p.lineRule === "exact") return { height: Math.max(0.5, line), base: line - raw.descent * Math.min(1, line / (natural || 1)) };
  if (p.lineRule === "atLeast") {
    const height = Math.max(natural, line);
    return { height, base: raw.ascent + height - natural };
  }
  if (pitch > 0 && p.snap !== false) {
    const cells = Math.max(1, Math.ceil(natural / pitch - 0.02)) * pitch;
    return { height: cells * line, base: raw.ascent + (cells - natural) / 2 };
  }
  // The extra room follows the text, not the pictures beside it.
  const text = raw.runs.some((r) => spans[r.span].object)
    ? raw.runs.reduce((h, r) => (spans[r.span].object ? h : Math.max(h, (spans[r.span].box[0] + spans[r.span].box[1] || 1.2) * spans[r.span].size)), 0)
    : natural;
  const extra = text * (Math.max(0.06, line) - 1);
  return extra >= 0 ? { height: natural + extra, base: raw.ascent } : { height: natural + extra, base: raw.ascent + extra };
}

const LEAD_KINDS: Record<string, number> = { left: 0, center: 1, right: 2, decimal: 3 };

export interface FitOptions {
  /** Line spacing grid. */
  pitch: number;
  /** Lines already placed on the page before: they keep their breaks and only the others are returned. */
  done?: Line[];
  /** Lowest place wanted: a few lines more are enough to see that the text goes on. */
  until?: number;
  /** The part opens the paragraph: first-line indent and label. */
  opens: boolean;
}

/** Breaks a part into lines standing from `y0` down in the space, around what floats there. */
export function fit(prep: Prepared, part: Part, env: TextEnv, space: Space, y0: number, { pitch, done = [], opens, until = Infinity }: FitOptions): Line[] {
  const { p } = prep;
  const rtl = p.rtl ?? false;
  const [start, end] = [p.left ?? 0, p.right ?? 0];
  const [left, right] = rtl ? [end, start] : [start, end];
  const first = opens ? (p.first ?? 0) : 0;
  const room = (a: number, b: number) => Math.max(1, b - a);
  const kinds = tabStops(p, part, space.width, first);

  let label: Line | undefined;
  let lead = first;
  if (opens && prep.label && done.length === 0) {
    const raw = rawLayout(env, prep.label.spans, [1e6, 1e6, 0, 0, env.tab], [], [], rtl, false);
    const width = raw.lines[0].width;
    const shift = /^(right|end)$/.test(prep.label.align) ? -width : prep.label.align === "center" ? -width / 2 : 0;
    const past = first + shift + width;
    if (prep.label.suffix === "nothing") lead = past;
    else if (prep.label.suffix === "space") lead = past + (prep.label.spans[0].size || 10) * 0.25;
    else {
      const stop = kinds.stops.filter((t) => t.pos > start + past + 0.5).sort((a, b) => a.pos - b.pos)[0];
      const next = (Math.floor((start + past + 0.5) / env.tab) + 1) * env.tab;
      // A hanging indent is a stop of its own.
      const at = first < 0 && past <= 0.5 ? start : stop ? stop.pos : next;
      lead = (first < 0 && past <= 0.5 && stop ? Math.min(stop.pos, at) : at) - start;
    }
    label = { id: raw.id, index: 0, x: first + shift, y: 0, width, height: 0, base: 0, ascent: raw.lines[0].ascent, descent: raw.lines[0].descent, runs: raw.lines[0].runs, spans: prep.label.spans, slot: [0, 0], notes: [] };
  }

  const align = p.align ?? "left";
  const justify = /^(both|distribute|thaiDistribute|lowKashida|mediumKashida|highKashida)$/.test(align);
  const lean = align === "center" ? 0.5 : (/^(right|end)$/.test(align) !== rtl ? 1 : 0);
  /** Room and left end of line `i` in a free stretch of the column. */
  const slotOf = (i: number, [a, b]: [number, number]): [number, number] => {
    const indent = i === 0 ? lead : 0;
    const [l, r] = rtl ? [left, space.width - right - indent] : [left + indent, space.width - right];
    // Indents below zero reach into the margins, where nothing floats.
    const [from, to] = [a > 0 ? Math.max(a, l) : l, b < space.width ? Math.min(b, r) : r];
    return [room(from, to), from];
  };
  const plain: [number, number] = [0, space.width];
  const kept = done.map((l) => l.slot);
  const near = space.floats.length > 0;
  let slots: [number, number][] = done.length > 0 ? [...kept] : [];
  let placed: Line[] = [];
  for (let turn = 0; ; turn++) {
    const base = slotOf(1, plain);
    const opening = slotOf(0, plain);
    const at = (list: [number, number][], i: number) => list[i] ?? (i === 0 ? opening : base);
    const same = (a: [number, number], b: [number, number]) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;
    const frame = [opening[0], base[0], opening[1], base[1], env.tab];
    const plainly = slots.every((s, i) => same(s, at([], i)));
    const key = [...frame, ...kinds.numbers, rtl, justify].join();
    const known = plainly && part.plain?.key === key ? part.plain.raw : undefined;
    const raw = known ?? rawLayout(env, part.spans, frame, slots, kinds.numbers, rtl, justify);
    placed = [];
    const want: [number, number][] = [...kept];
    let y = y0;
    let past = 0;
    for (let i = done.length; i < raw.lines.length && past < 5; ) {
      if (y > until) past++;
      let height = lineBox(raw.lines[i], part.spans, p, pitch).height;
      let spans = [plain];
      for (let guard = 0; near && guard < 100; guard++) {
        const f = free(space, y, height);
        if ("spans" in f) {
          spans = f.spans;
          break;
        }
        y = Math.max(f.next, y + 0.01);
      }
      // Two stretches beside a picture in the middle make one row of two lines.
      const row = raw.lines.slice(i, i + spans.length).map((l) => ({ l, box: lineBox(l, part.spans, p, pitch) }));
      const top = Math.max(...row.map((r) => r.box.base));
      height = Math.max(...row.map((r) => r.box.height));
      row.forEach(({ l }, k) => {
        const slot = slotOf(i + k, spans[k]);
        want.push(slot);
        const x = slot[1] + (slot[0] - l.width) * (justify && rtl ? 1 : lean);
        const notes = l.runs.flatMap((r, at) => (l.runs.findIndex((q) => q.span === r.span) === at && part.spans[r.span].note ? [part.spans[r.span].note!] : []));
        placed.push({ id: raw.id, index: i + k, x: Math.max(l.width > slot[0] && lean > 0 ? slot[1] : -1e6, x), y: y - y0, width: l.width, height: k === row.length - 1 ? height : 0, base: top, ascent: l.ascent, descent: l.descent, runs: l.runs, spans: part.spans, slot, notes });
      });
      y += height;
      i += row.length;
    }
    const settled = want.every((w, i) => same(w, at(slots, i)));
    if (settled || turn >= 7) {
      if (plainly) part.plain = { key, raw };
      break;
    }
    if (!known) env.canvas.writer.forget_paragraphs(raw.id);
    slots = want;
  }
  if (label && placed.length > 0) {
    const line = placed[0];
    // The label keeps its distance from the text, wherever that stands.
    const gap = label.x - lead;
    line.label = { ...label, x: rtl ? line.x + line.width - gap - label.width : (lean === 0 || justify ? line.slot[1] : line.x) + gap, base: line.base };
  }
  return placed;
}

/** The paragraph's stops, for the text engine and for its own use. */
function tabStops(p: ParaProps, part: Part, width: number, first: number): { stops: TabStop[]; numbers: number[] } {
  const stops = (p.tabs ?? []).filter((t) => t.kind !== "clear" && t.kind !== "bar");
  for (const align of part.places) stops.push({ pos: align === "center" ? width / 2 : align === "right" ? width : 0, kind: align === "center" ? "center" : align === "right" ? "right" : "left" });
  if (first < 0) stops.push({ pos: p.left ?? 0, kind: "left" });
  return { stops, numbers: stops.flatMap((t) => [t.pos, LEAD_KINDS[t.kind] ?? 0]) };
}

/** Draws a line whose top left corner in the column is the origin of `m`. */
export function placeLine(sink: Sink, m: Matrix, line: Line, p: ParaProps, env: TextEnv): void {
  const at = (x: number) => line.x + x;
  if (line.label) drawText(sink, m, line.label, env);
  for (const r of line.runs) {
    const s = line.spans[r.span];
    for (const name of s.marks ?? []) sink.mark(name, m, 0);
    if (s.ground) sink.fill(m, at(r.x), line.base - line.ascent, r.width, line.ascent + line.descent, s.ground);
  }
  if (line.runs.length === 0) for (const s of line.spans) for (const name of s.marks ?? []) sink.mark(name, m, 0);
  // Leaders fill the gap a tab leaves.
  for (const r of line.runs) {
    const s = line.spans[r.span];
    if (!s.tab || r.width < 2) continue;
    const [from, to] = [at(r.x), at(r.x + r.width)];
    const stop = (p.tabs ?? []).filter((t) => t.kind !== "clear" && t.pos > from + 0.02).sort((a, b) => a.pos - b.pos)[0];
    if (stop?.leader && stop.leader !== "none") leader(sink, m, stop.leader, from, to, line.base, s);
  }
  for (const t of p.tabs ?? []) if (t.kind === "bar") sink.line(m, t.pos, 0, t.pos, line.height, { style: "single", width: 0.5, space: 0, colour: BLACK });
  drawText(sink, m, line, env);
}

function leader(sink: Sink, m: Matrix, kind: string, from: number, to: number, y: number, s: Span): void {
  const paint = { kind: "solid", colour: s.colour } as const;
  if (kind === "underscore" || kind === "heavy") {
    sink.text((c) => c.stroke(new Path().move(from, y + s.size * 0.1).line(to, y + s.size * 0.1).segments, m, { paint, width: s.size * (kind === "heavy" ? 0.1 : 0.05), cap: 0, join: 0 }));
    return;
  }
  // Marks stand at multiples of their distance, so those of the lines below fall in line.
  const step = s.size * 0.28;
  const [first, last] = [Math.ceil((from + s.size * 0.15) / step) * step, to - s.size * 0.15];
  if (last <= first) return;
  const dash = kind === "hyphen";
  const width = s.size * (dash ? 0.06 : 0.1);
  const up = kind === "middleDot" || dash ? y - s.size * 0.27 : y - width / 2;
  sink.text((c) => c.stroke(new Path().move(first, up).line(last, up).segments, m, { paint, width, cap: dash ? 0 : 1, join: 0, dash: dash ? [(step * 0.6) / width, (step * 0.4) / width] : [0.001, step / width] }));
}

function drawText(sink: Sink, m: Matrix, line: Line, env: TextEnv): void {
  sink.text(async (canvas) => {
    if (line.runs.some((r) => !line.spans[r.span].object && !line.spans[r.span].tab)) canvas.text(m, (put) => put(line.id, line.index, line.x, line.base, line.runs.map((r) => line.spans[r.span].colour)), true);
    for (const [i, r] of line.runs.entries()) {
      const s = line.spans[r.span];
      const [x, y] = [line.x + r.x, line.base - s.rise];
      if (s.object) await s.object.paint(canvas, chain(m, translate(x, y)));
      const bar = (up: number, h: number, colour: Colour) => canvas.fill(new Path().rect(x, y + up, r.width, h).segments, m, { kind: "solid", colour }, { x, y: y + up, w: r.width, h });
      const thin = Math.max(0.4, s.size * 0.05);
      if (s.underline && r.width > 0) underline(canvas, m, x, y + s.size * 0.1, r.width, s, thin);
      if (s.strike) bar(-s.size * 0.27, thin, s.colour);
      if (s.border) {
        const same = (k: number) => line.runs[k] !== undefined && line.spans[line.runs[k].span].border === s.border;
        const [t, b] = [line.base - line.ascent, line.base + line.descent];
        const edges: [number, number, number, number][] = [[x, t, x + r.width, t], [x, b, x + r.width, b], ...(same(i - 1) ? [] : [[x, t, x, b] as [number, number, number, number]]), ...(same(i + 1) ? [] : [[x + r.width, t, x + r.width, b] as [number, number, number, number]])];
        for (const e of edges) for (const { path, stroke } of borderStrokes(...e, s.border)) canvas.stroke(path.segments, m, stroke);
      }
      if (s.link) {
        const box = { x, y: line.base - line.ascent, w: r.width, h: line.ascent + line.descent };
        if ("url" in s.link) canvas.link(m, box, s.link);
        else {
          const place = env.places.get(s.link.anchor);
          if (place) canvas.link(m, box, { page: place.page, y: place.y });
        }
      }
    }
  });
}

function underline(canvas: Canvas, m: Matrix, x: number, y: number, w: number, s: Span, thin: number): void {
  const { style, colour } = s.underline!;
  const paint = { kind: "solid", colour } as const;
  const rule = (up: number, width: number, dash?: number[]) => canvas.stroke(new Path().move(x, y + up).line(x + w, y + up).segments, m, { paint, width, cap: 0, join: 0, ...(dash ? { dash } : {}) });
  if (/^wav/i.test(style)) {
    const path = new Path().move(x, y);
    const step = Math.max(1, s.size * 0.12);
    for (let i = 1; i * step <= w; i++) path.line(x + i * step, y + (i % 2 ? step * 0.7 : 0));
    canvas.stroke(path.segments, m, { paint, width: thin * 0.8, cap: 0, join: 1 });
  } else if (style === "double") {
    rule(0, thin * 0.8);
    rule(thin * 1.8, thin * 0.8);
  } else rule(0, /thick|heavy/i.test(style) ? thin * 2 : thin, /^dott/i.test(style) ? [1.5, 1.5] : /dotDotDash/i.test(style) ? [5, 2, 1.5, 2, 1.5, 2] : /dotDash|dashDot/i.test(style) ? [5, 2, 1.5, 2] : /^dash/i.test(style) ? [5, 3] : undefined);
}

export const spaceAbove = (p: ParaProps) => (p.beforeAuto ? AUTO_SPACE : Math.max(0, p.before ?? 0));
export const spaceBelow = (p: ParaProps) => (p.afterAuto ? AUTO_SPACE : Math.max(0, p.after ?? 0));
