import type { Canvas } from "../pptx/canvas";
import type { Colour } from "../pptx/colour";
import { chain, rotate, translate, type Matrix } from "../pptx/matrix";
import type { Block, Cell, Note, Paragraph, Table } from "./model";
import { attr, twips, type Border, type ParaProps, type Side } from "./props";
import { borderSize, Sink } from "./sink";
import { fit, measure, placeLine, prepare, spaceAbove, spaceBelow, type Anchor, type Float, type Line, type Prepared, type TextEnv } from "./text";

/** Lengths of the page around a column, for what is placed from them; all from the column's top left corner. */
export interface Geometry {
  page: { x: number; y: number; w: number; h: number };
  margin: { x: number; y: number; w: number; h: number };
  width: number;
}

/** Layout of a column needs its text and where it stands. */
export interface FlowEnv extends TextEnv {
  /** Word 2013 and later place tables from their edge, earlier ones from their text. */
  modern: boolean;
  /** Lines in tables follow the grid of the page too. */
  gridInTables: boolean;
}

/** What stays in one piece on a page: a line, a table row. */
export interface Piece {
  /** Room wanted above it. */
  gap: number;
  height: number;
  notes: Note[];
  /** `m` puts the column's left edge and the piece's top at the origin. */
  place(sink: Sink, m: Matrix): void;
  /** Cuts it so that the first part fits in `room`; `force` when it must be cut anyhow. */
  split?(room: number, force: boolean): [Piece, Piece] | undefined;
}
export interface Item {
  y: number;
  piece: Piece;
}
export interface Stack {
  items: Item[];
  height: number;
  /** Width of the widest line. */
  extent: number;
}

const sameBorders = (a: ParaProps, b: ParaProps) =>
  !!a.borders && !!b.borders && JSON.stringify(a.borders) === JSON.stringify(b.borders) && (a.left ?? 0) === (b.left ?? 0) && (a.right ?? 0) === (b.right ?? 0) && Object.values(a.borders).some(Boolean);

/** Room between two blocks that follow each other. */
export function gapBetween(prev: Block | undefined, next: Block | undefined): number {
  const a = prev?.kind === "p" ? prev : undefined;
  const b = next?.kind === "p" ? next : undefined;
  const alike = a !== undefined && b !== undefined && a.style === b.style;
  let below = a && !(a.p.contextual && alike) ? spaceBelow(a.p) : 0;
  let above = b && !(b.p.contextual && alike) ? spaceAbove(b.p) : 0;
  // Automatic spacing is that of HTML: the larger one counts, and none between items of a list.
  if (a?.p.afterAuto && b?.p.beforeAuto && a.label && b.label) [below, above] = [0, 0];
  return a?.p.afterAuto || b?.p.beforeAuto ? Math.max(below, above) : below + above;
}

/** Whether a paragraph goes on in the borders and the ground of the one before. */
export const joined = (a: Block | undefined, b: Block | undefined): boolean => a?.kind === "p" && b?.kind === "p" && !a.p.frame && !b.p.frame && sameBorders(a.p, b.p);

/** Room between two paragraphs that their common ground or borders fill. */
export function filled(a: Block | undefined, b: Paragraph, gap: number): number {
  if (a?.kind !== "p" || a.p.frame) return 0;
  const same = !!a.p.shade && !!b.p.shade && JSON.stringify(a.p.shade) === JSON.stringify(b.p.shade) && !a.p.borders && !b.p.borders && (a.p.left ?? 0) === (b.p.left ?? 0) && (a.p.right ?? 0) === (b.p.right ?? 0);
  return same || joined(a, b) ? gap : 0;
}

export const topPad = (p: ParaProps, joins: boolean): number => {
  const b = joins ? p.borders?.between : p.borders?.top;
  return b ? borderSize(b) + b.space : 0;
};
export const bottomPad = (p: ParaProps, joins: boolean): number => {
  const b = joins ? undefined : p.borders?.bottom;
  return b ? borderSize(b) + b.space : 0;
};

/** The lines of a paragraph as pieces, with its ground and borders, which also fill the `gap` over it under a paragraph alike. */
export function linePieces(prep: Prepared, lines: Line[], width: number, env: TextEnv, edge: { first: boolean; last: boolean; above: boolean; below: boolean; gap?: number }, extras: Extra[] = []): Piece[] {
  const { p } = prep;
  const b = p.borders;
  const groups: Line[][] = [];
  let open: Line[] = [];
  // Lines side by side around a picture make one piece.
  for (const l of lines) {
    open.push(l);
    if (l.height > 0) {
      groups.push(open);
      open = [];
    }
  }
  if (open.length > 0) groups.push(open);
  let y = 0;
  const [start, end] = p.rtl ? [p.right ?? 0, p.left ?? 0] : [p.left ?? 0, p.right ?? 0];
  const out = (side: Side | undefined) => (side ? side.space + borderSize(side) / 2 : 0);
  const x0 = start + (p.rtl ? 0 : Math.min(0, p.first ?? 0)) - out(b?.left);
  const x1 = width - end - (p.rtl ? Math.min(0, p.first ?? 0) : 0) + out(b?.right);
  return groups.map((group, i): Piece => {
    const [first, last] = [edge.first && i === 0, edge.last && i === groups.length - 1];
    const height = group[group.length - 1].height;
    const gap = Math.max(0, group[0].y - y);
    y = group[0].y + height;
    const [top, bottom] = [first ? topPad(p, edge.above) : 0, last ? bottomPad(p, edge.below) : 0];
    return {
      gap,
      height: top + height + bottom,
      notes: [...(i === 0 ? extras.flatMap((e) => e.anchor.notes ?? []) : []), ...group.flatMap((l) => l.notes)],
      place(sink, m) {
        const whole = top + height + bottom;
        const over = i === 0 ? (edge.gap ?? 0) : gap;
        if (p.shade) sink.fill(m, x0, -over, x1 - x0, whole + over, p.shade);
        if (b) {
          const at = (s: Border, y: number) => sink.line(m, x0, y, x1, y, s);
          const head = edge.above ? b.between : b.top;
          if (first && head) at(head, borderSize(head) / 2);
          if (last && !edge.below && b.bottom) at(b.bottom, whole - borderSize(b.bottom) / 2);
          if (b.left) sink.line(m, x0, -over, x0, whole, b.left);
          if (b.right) sink.line(m, x1, -over, x1, whole, b.right);
        }
        if (first && p.outline !== undefined && p.outline < 9 && prep.title) sink.heading(prep.title, p.outline, m, 0);
        for (const l of group) placeLine(sink, chain(m, translate(0, top)), l, p, env);
        if (i === 0) for (const e of extras) placeExtra(sink, chain(m, translate(e.x, e.y + top)), e.anchor);
      },
    };
  });
}

/** An anchored object, from the top of the first line of its paragraph. */
export interface Extra {
  anchor: Anchor;
  x: number;
  y: number;
}
const placeExtra = (sink: Sink, m: Matrix, a: Anchor) => sink.float(a.behind, a.order, (c) => a.paint(c, m));

/** An object sized as a share of the page or the margins, at its size there. */
function sized(a: Anchor, across: Record<string, [number, number]>, down: Record<string, [number, number]>): void {
  const { w, h } = a.share ?? {};
  if (w) a.width = (across[w.from] ?? across.page)[1] * w.of;
  if (h) a.height = (down[h.from] ?? down.page)[1] * h.of;
}

/** Where an anchored object goes, from the column's corner; `y` is the top of its paragraph there. */
export function anchorAt(a: Anchor, g: Geometry, y: number): { x: number; y: number } {
  const along = (from: number, size: number, own: number, align: string | undefined, offset: number) =>
    align === "center" ? from + (size - own) / 2 : align === "right" || align === "bottom" || align === "outside" ? from + size - own : align !== undefined ? from : from + offset;
  const { page, margin } = g;
  const across: Record<string, [number, number]> = {
    page: [page.x, page.w], margin: [margin.x, margin.w], leftMargin: [page.x, margin.x - page.x], insideMargin: [page.x, margin.x - page.x],
    rightMargin: [margin.x + margin.w, page.x + page.w - margin.x - margin.w], outsideMargin: [margin.x + margin.w, page.x + page.w - margin.x - margin.w],
  };
  const down: Record<string, [number, number]> = {
    page: [page.y, page.h], margin: [margin.y, margin.h], topMargin: [page.y, margin.y - page.y], insideMargin: [page.y, margin.y - page.y],
    bottomMargin: [margin.y + margin.h, page.y + page.h - margin.y - margin.h], outsideMargin: [margin.y + margin.h, page.y + page.h - margin.y - margin.h],
  };
  sized(a, across, down);
  const [hx, hw] = across[a.h.from] ?? [0, g.width];
  const [vy, vh] = down[a.v.from] ?? [y, 0];
  return { x: along(hx, hw, a.width, a.h.align, a.h.of === undefined ? a.h.offset : a.h.of * hw), y: along(vy, vh, a.height, a.v.align, a.v.of === undefined ? a.v.offset : a.v.of * vh) };
}

/** The room text leaves around an object; none for one it runs over. */
export function floatOf(a: Anchor, x: number, y: number): Float | undefined {
  if (a.wrap === "none") return undefined;
  const [t, r, b, l] = a.clear;
  const box = { x: x - l, y: y - t, w: a.width + l + r, h: a.height + t + b };
  return a.wrap === "topBottom" ? { ...box, side: "none" } : { ...box, side: a.side };
}

export interface StackOptions {
  ground?: Colour | null;
  /** A cell: the empty paragraph Word asks for after a table in it does not show. */
  cell?: boolean;
  /** The box stands for the page: objects are placed from it. Without one, the column is the whole of it. */
  geometry?: Geometry;
}

/** Blocks one under the other in a column without end: a cell, a header, a note, a text box. */
export async function stack(blocks: Block[], width: number, env: FlowEnv, options: StackOptions = {}): Promise<Stack> {
  const own = { x: 0, y: 0, w: width, h: 0 };
  const geometry = options.geometry ?? { page: own, margin: own, width };
  const items: Item[] = [];
  const floats: Float[] = [];
  let [y, extent] = [0, 0];
  let prev: Block | undefined;
  let waiting: Anchor[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.kind === "p" && block.p.frame) {
      const { anchor, next } = await frame(blocks, i, env, width);
      waiting.push(anchor);
      i = next - 1;
      if (i < blocks.length - 1) continue;
    }
    const gap = gapBetween(prev, block);
    if (block.kind === "tbl") {
      const table = await layTable(block, width, env);
      const place = floating(block, table);
      if (place) waiting.push(place);
      else {
        y += gap;
        for (const piece of table.rows) {
          items.push({ y, piece });
          y += piece.height;
        }
        extent = Math.max(extent, table.x + table.width);
        prev = block;
      }
      if (!place || i < blocks.length - 1) continue;
    }
    if (options.cell && block.kind === "p" && !block.p.frame && i === blocks.length - 1 && prev?.kind === "tbl" && !block.label && waiting.length === 0 && block.inlines.every((q) => q.kind === "bookmark")) break;
    const para: Paragraph = block.kind === "p" && !block.p.frame ? block : { kind: "p", p: {}, style: undefined, inlines: [], mark: { size: 1 } };
    const prep = await prepare(para, env, options.ground);
    prep.parts[0].anchors.unshift(...waiting);
    waiting = [];
    const [above, below] = [joined(prev, para), joined(para, blocks[i + 1])];
    y += gap;
    for (const [k, part] of prep.parts.entries()) {
      const pad = k === 0 ? topPad(para.p, above) : 0;
      const extras = part.anchors.map((anchor): Extra => {
        const at = anchorAt(anchor, geometry, y + pad);
        const f = floatOf(anchor, at.x, at.y);
        if (f) floats.push(f);
        return { anchor, x: at.x, y: at.y - y - pad };
      });
      if (k > 0 && part.empty && part.anchors.length === 0) continue;
      const lines = fit(prep, part, env, { width, floats }, y + pad, { pitch: env.pitch, opens: k === 0 });
      const later = prep.parts.slice(k + 1).every((q) => q.empty && q.anchors.length === 0);
      const pieces = linePieces(prep, lines, width, env, { first: k === 0, last: later, above, below, gap: k === 0 ? filled(prev, para, gap) : 0 }, extras);
      for (const piece of pieces) {
        y += piece.gap;
        items.push({ y, piece });
        y += piece.height;
      }
      extent = Math.max(extent, ...lines.map((l) => l.width + (para.p.left ?? 0) + (para.p.right ?? 0)));
    }
    prev = block;
  }
  if (prev?.kind === "p" && !prev.p.afterAuto) y += spaceBelow(prev.p);
  // Objects text runs around make the box as tall as they are.
  for (const f of floats) y = Math.max(y, f.y + f.h);
  return { items, height: y, extent };
}

export function placeStack(s: Stack, sink: Sink, m: Matrix): void {
  for (const { y, piece } of s.items) piece.place(sink, chain(m, translate(0, y)));
}

/** Draws a stack at once, on the page being drawn. */
export async function drawStack(canvas: Canvas, s: Stack, m: Matrix, page: number): Promise<void> {
  const sink = new Sink(page, () => undefined, () => undefined);
  placeStack(s, sink, m);
  await sink.draw(canvas);
}

/** Paragraphs in a frame (a drop cap, a box of an old document) from `at` on, as one object. */
export async function frame(blocks: Block[], at: number, env: FlowEnv, room: number): Promise<{ anchor: Anchor; next: number }> {
  const el = (blocks[at] as Paragraph).p.frame!;
  const key = JSON.stringify(el.attrs);
  let next = at;
  const paras: Paragraph[] = [];
  for (; next < blocks.length; next++) {
    const b = blocks[next];
    if (b.kind !== "p" || !b.p.frame || JSON.stringify(b.p.frame.attrs) !== key) break;
    paras.push({ ...b, p: { ...b.p, frame: undefined } });
  }
  let width = twips(el, "w");
  if (!width) {
    width = 1;
    for (const p of paras) width = Math.max(width, measure(await prepare(p, env), env).most + 0.5);
    width = Math.min(width, room);
  }
  const content = await stack(paras, width, env);
  const drop = attr(el, "dropCap");
  const h = twips(el, "h") ?? 0;
  const height = attr(el, "hRule") === "exact" ? h : Math.max(h, content.height);
  const [x, y] = [twips(el, "x"), twips(el, "y")];
  const [hSpace, vSpace] = [twips(el, "hSpace") ?? 0, twips(el, "vSpace") ?? 0];
  const from = (v: string | undefined) => (v === "page" || v === "margin" ? v : "text");
  const wrap = attr(el, "wrap");
  return {
    next,
    anchor: {
      width, height, behind: false, order: 0, side: "both", notes: content.items.flatMap((i) => i.piece.notes),
      h: { from: from(attr(el, "hAnchor") ?? (drop ? "text" : undefined)), align: attr(el, "xAlign"), offset: drop === "margin" ? -width - hSpace : (x ?? 0) },
      v: { from: drop ? "text" : from(attr(el, "vAnchor") ?? "page"), align: y === undefined ? attr(el, "yAlign") : undefined, offset: drop ? 0 : (y ?? 0) },
      wrap: wrap === "none" || drop === "margin" ? "none" : wrap === "notBeside" || wrap === "topAndBottom" ? "topBottom" : "square",
      clear: [vSpace, hSpace, vSpace, drop ? 0 : hSpace],
      paint: (canvas, m) => drawStack(canvas, content, m, env.values.page),
    },
  };
}

interface Edge {
  top: Side | undefined;
  right: Side | undefined;
  bottom: Side | undefined;
  left: Side | undefined;
}
interface CellPart {
  x: number;
  w: number;
  shade: Colour | null;
  edge: Edge;
  diagonals: Cell["diagonals"];
  /** From the row's top; `x` from the cell's left edge. */
  items: Item[];
  inset: number;
}
interface RowPart {
  cells: CellPart[];
  height: number;
  /** Height of the row's own padding, under its content. */
  foot: number;
  x: number;
  gap: number;
  exact: boolean;
}

export interface LaidTable {
  x: number;
  width: number;
  rows: Piece[];
  /** Rows at the top repeated on each page. */
  heads: number;
  /** Rows kept with the one after. */
  tied: boolean[];
  whole: boolean[];
}

function rowPiece(row: RowPart): Piece {
  const splitCell = (c: CellPart, room: number): [Item[], Item[]] => {
    const [head, tail]: [Item[], Item[]] = [[], []];
    for (const it of c.items) {
      if (tail.length > 0) tail.push(it);
      else if (it.y + it.piece.height <= room + 0.01) head.push(it);
      else {
        const parts = it.y < room ? it.piece.split?.(room - it.y, false) : undefined;
        if (parts) {
          head.push({ y: it.y, piece: parts[0] });
          tail.push({ y: it.y + parts[0].height, piece: parts[1] });
        } else tail.push(it);
      }
    }
    const up = tail[0]?.y ?? 0;
    const lead = c.items[0]?.y ?? 0;
    return [head, tail.map((t) => ({ ...t, y: t.y - up + Math.min(lead, 6) }))];
  };
  return {
    gap: 0,
    height: row.height,
    notes: row.cells.flatMap((c) => c.items.flatMap((i) => i.piece.notes)),
    place(sink, m) {
      for (const c of row.cells) {
        const at = chain(m, translate(row.x + c.x, 0));
        const g = row.gap / 2;
        if (c.shade) sink.fill(at, g, g, c.w - row.gap, row.height - row.gap, c.shade);
        for (const { y, piece } of c.items) if (!row.exact || y < row.height) piece.place(sink, chain(at, translate(c.inset, y)));
      }
      for (const c of row.cells) {
        const at = chain(m, translate(row.x + c.x, 0));
        const g = row.gap / 2;
        const [x1, y1, x2, y2] = [g, g, c.w - g, row.height - g];
        const { top, right, bottom, left } = c.edge;
        // The top border stands in the row, and the bottom one where the next row has its own.
        if (top) sink.line(at, x1, y1 + borderSize(top) / 2, x2, y1 + borderSize(top) / 2, top);
        const low = y2 + ((row.gap > 0 ? -1 : 1) * borderSize(bottom)) / 2;
        if (bottom) sink.line(at, x1, low, x2, low, bottom);
        if (left) sink.line(at, x1, y1, x1, y2, left);
        if (right) sink.line(at, x2, y1, x2, y2, right);
        const [down, up] = c.diagonals;
        if (down) sink.line(at, x1, y1, x2, y2, down);
        if (up) sink.line(at, x1, y2, x2, y1, up);
      }
    },
    split(room, force) {
      if (row.exact && !force) return undefined;
      const cut = row.cells.map((c) => splitCell(c, room - row.foot));
      const filled = cut.filter(([a, b]) => a.length + b.length > 0);
      const stuck = filled.some(([a]) => a.length === 0);
      if (filled.length === 0 || (stuck && !force) || filled.every(([, b]) => b.length === 0)) return undefined;
      if (stuck && filled.every(([a]) => a.length === 0)) return undefined;
      const rest = Math.max(1, ...cut.map(([, b]) => (b.length > 0 ? b[b.length - 1].y + b[b.length - 1].piece.height + row.foot : 0)));
      const closing = (c: CellPart): Side | undefined => c.edge.bottom ?? c.edge.top;
      return [
        rowPiece({ ...row, height: room, cells: row.cells.map((c, i) => ({ ...c, items: cut[i][0], edge: { ...c.edge, bottom: closing(c) } })) }),
        rowPiece({ ...row, height: rest, cells: row.cells.map((c, i) => ({ ...c, items: cut[i][1], edge: { ...c.edge, top: c.edge.top ?? c.edge.bottom } })) }),
      ];
    },
  };
}

/** The border two cells share: the wider one. */
const stronger = (a: Side | undefined, b: Side | undefined): Side | undefined => (!a ? (b ?? a) : !b ? a : borderSize(b) > borderSize(a) ? b : a);

const total = (list: number[], from = 0, to = list.length) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += list[i];
  return sum;
};

async function columnWidths(t: Table, width: number, env: FlowEnv): Promise<number[]> {
  const target = t.width ? (t.width.pct ? t.width.value * width : t.width.value) : undefined;
  const cells = t.rows.flatMap((r) => r.cells);
  const single = t.rows.find((r) => r.cells.length === t.columns && r.cells.every((c) => c.width && !c.width.pct));
  const said = single?.cells.map((c) => c.width!.value);
  let widths = t.grid;
  if (said && (widths.length === 0 || Math.abs(total(said) - total(widths)) > 0.1 * total(widths))) {
    // Columns that would leave the page were made narrower by Word, and the grid says how much.
    const shrunk = !t.fixed && widths.length === t.columns && total(said) > width + 1 && total(widths) <= width + 12;
    if (!shrunk) widths = said;
  }
  if (t.fixed && widths.length > 0) return widths;

  const least = new Array<number>(t.columns).fill(1);
  const most = new Array<number>(t.columns).fill(1);
  const measured: { c: Cell; least: number; most: number }[] = [];
  // Large tables were measured by the program that wrote them.
  if (cells.length <= 4000)
    for (const c of cells) {
      if (c.rows === 0 || c.turn !== 0) continue;
      const side = c.margins[1] + c.margins[3];
      const own = { c, least: side, most: side };
      for (const b of c.blocks) {
        const m = b.kind === "p" ? measure(await prepare(b, env), env) : await columnWidths(b, 1e5, env).then((w) => ({ least: Math.min(total(w), width), most: Math.min(total(w), width) }));
        own.least = Math.max(own.least, m.least + side);
        own.most = Math.max(own.most, m.most + side);
      }
      measured.push(own);
    }
  const trusted = widths.length > 0 && (cells.some((c) => c.width) || target !== undefined);
  for (const { c, least: a, most: b } of measured.sort((p, q) => p.c.cols - q.c.cols)) {
    // A cell over several columns that has its room does not say how they share it.
    if (trusted && c.cols > 1 && total(widths, c.col, c.col + c.cols) >= a) continue;
    for (const [list, v] of [[least, a], [most, b]] as const) {
      const lack = v - total(list, c.col, c.col + c.cols);
      if (lack > 0) for (let i = c.col; i < c.col + c.cols; i++) list[i] += lack / c.cols;
    }
  }
  if (!trusted) {
    const room = target ?? width;
    for (let i = 0; i < t.columns; i++) most[i] = Math.max(most[i], least[i]);
    // A width given as a share of the table counts before the content.
    const shares = t.rows.find((r) => r.cells.length === t.columns && r.cells.every((c) => c.width?.pct))?.cells.map((c) => c.width!.value * room);
    if (shares) return shares;
    const [low, high] = [total(least), total(most)];
    if (high <= room) return target === undefined ? most.map((w) => w + 0.5) : most.map((w) => (w * room) / high);
    if (low >= room) return least.map((w) => (w * room) / low);
    return least.map((w, i) => w + ((room - low) * (most[i] - w)) / (high - low));
  }
  let out = [...widths];
  if (t.width?.pct && target) out = out.map((w) => (w * target) / total(widths));
  // Our fonts may be wider than the original's: a long word takes room from the columns with some to spare.
  const lack = out.map((w, i) => Math.max(0, Math.min(least[i], width) - w));
  const spare = out.map((w, i) => (lack[i] > 0 ? 0 : Math.max(0, w - least[i])));
  const [need, have] = [total(lack), total(spare)];
  if (need > 0.01) out = out.map((w, i) => w + lack[i] * (have > 0 ? Math.min(1, have / need) : 0) - (have > 0 ? spare[i] * Math.min(1, need / have) : 0));
  return out;
}

export async function layTable(t: Table, width: number, page: FlowEnv): Promise<LaidTable> {
  const env = page.gridInTables ? page : { ...page, pitch: 0 };
  const widths = await columnWidths(t, width, env);
  const edges = widths.reduce<number[]>((a, w) => (a.push(a[a.length - 1] + w), a), [0]);
  const whole = edges[edges.length - 1];
  const hang = env.modern ? 0 : (t.rows[0].cells[0]?.margins[3] ?? 0);
  const align = t.align === "center" ? "center" : (/^(right|end)$/.test(t.align) !== t.rtl ? "right" : "left");
  const x = align === "center" ? (width - whole) / 2 : align === "right" ? width - whole + (t.rtl ? hang - t.indent : 0) : t.indent - hang;

  // The cell that covers each place of the grid.
  const owner: (Cell | undefined)[][] = t.rows.map(() => []);
  // And the one that stands there, covered or not: it has borders of its own.
  const standing: (Cell | undefined)[][] = t.rows.map(() => []);
  for (const [r, row] of t.rows.entries()) for (const c of row.cells) {
    for (let k = c.col; k < c.col + c.cols; k++) standing[r][k] = c;
    if (c.rows === 0) continue;
    for (let i = r; i < Math.min(t.rows.length, r + c.rows); i++) for (let k = c.col; k < c.col + c.cols; k++) owner[i][k] ??= c;
  }
  const edgeOf = (r: number, c: Cell, from: Cell): Edge => {
    if (t.gap > 0) return from.borders;
    const at = (row: number, col: number) => standing[row]?.[col];
    const [up, down, before, after] = [at(r - 1, c.col), at(r + 1, c.col), at(r, c.col - 1), at(r, c.col + c.cols)];
    return {
      top: owner[r - 1]?.[c.col] === from ? undefined : stronger(c.borders.top, up?.borders.bottom),
      bottom: owner[r + 1]?.[c.col] === from ? undefined : stronger(c.borders.bottom, down?.borders.top),
      left: stronger(c.borders.left, before?.borders.right),
      right: stronger(c.borders.right, after?.borders.left),
    };
  };

  const tops = t.rows.map((row, r) => Math.max(0, ...row.cells.map((c) => borderSize(edgeOf(r, c, owner[r][c.col] ?? c).top))));
  const contents = new Map<Cell, Stack>();
  const need = new Map<Cell, number>();
  const heights = t.rows.map((r) => r.height);
  const inner = (c: Cell) => Math.max(1, edges[c.col + c.cols] - edges[c.col] - c.margins[1] - c.margins[3] - t.gap);
  for (const [r, row] of t.rows.entries()) {
    for (const c of row.cells) {
      if (c.rows === 0) continue;
      let s: Stack;
      if (c.turn === 0) s = await stack(c.blocks, inner(c), env, { ground: c.shade, cell: true });
      else {
        // Turned text runs along the height: that of the row, or as long as its longest paragraph.
        const given = total(t.rows.map((q) => q.height), r, Math.min(t.rows.length, r + c.rows)) - c.margins[0] - c.margins[2];
        let room = given;
        if (given < 10) {
          room = 10;
          for (const b of c.blocks) if (b.kind === "p") room = Math.max(room, measure(await prepare(b, env), env).most + 1);
          room = Math.min(room, 400);
        }
        const text = await stack(c.blocks, room, env, { ground: c.shade });
        const across = inner(c);
        const slack = { top: 0, center: (across - text.height) / 2, bottom: across - text.height }[c.align] ?? 0;
        const turn = c.turn === 90 ? chain(translate(across, 0), rotate(90)) : chain(translate(0, room), rotate(-90));
        const piece: Piece = { gap: 0, height: room, notes: text.items.flatMap((i) => i.piece.notes), place: (sink, m) => placeStack(text, sink, chain(m, turn, translate(0, Math.max(0, slack)))) };
        s = { items: [{ y: 0, piece }], height: room, extent: across };
      }
      contents.set(c, s);
      need.set(c, s.height + c.margins[0] + c.margins[2] + t.gap);
      if (c.rows === 1 && !row.exact) heights[r] = Math.max(heights[r], need.get(c)! + tops[r]);
    }
  }
  for (const [r, row] of t.rows.entries()) for (const c of row.cells) {
    const last = Math.min(t.rows.length, r + c.rows) - 1;
    if (c.rows > 1 && !t.rows[last].exact) heights[last] += Math.max(0, need.get(c)! + tops[r] - total(heights, r, last + 1));
  }

  const rows = t.rows.map((row, r): Piece => {
    let foot = 0;
    const cells = row.cells.map((c): CellPart => {
      const from = c.rows === 0 ? (owner[r][c.col] ?? c) : c;
      const first = c.rows === 0 ? t.rows.findIndex((q) => q.cells.includes(from)) : r;
      const text = contents.get(from);
      const items: Item[] = [];
      if (text) {
        const last = Math.min(t.rows.length, first + from.rows);
        const tall = total(heights, first, last);
        const slack = Math.max(0, tall - tops[first] - need.get(from)!);
        const lead = tops[first] + from.margins[0] + t.gap / 2 + (from.turn !== 0 ? 0 : from.align === "center" ? slack / 2 : from.align === "bottom" ? slack : 0);
        // A cell over several rows gives each the lines that start in it, so that a page may end between them.
        const [a, b] = [total(heights, first, r), total(heights, first, r + 1)];
        for (const it of text.items) {
          const y = it.y + lead;
          if ((y >= a - 0.01 || r === first) && (y < b - 0.01 || r === last - 1)) items.push({ y: y - a, piece: it.piece });
        }
      }
      if (from.rows <= 1) foot = Math.max(foot, from.margins[2]);
      const edge = edgeOf(r, c, from);
      const left = t.rtl ? whole - edges[c.col + c.cols] : edges[c.col];
      return { x: left, w: edges[c.col + c.cols] - edges[c.col], shade: from.shade, edge: t.rtl ? { ...edge, left: edge.right, right: edge.left } : edge, diagonals: c.diagonals, items, inset: from.margins[3] + t.gap / 2 };
    });
    return rowPiece({ cells, height: heights[r], foot, x, gap: t.gap, exact: row.exact });
  });
  let heads = 0;
  while (heads < t.rows.length - 1 && t.rows[heads].header) heads++;
  const tied = t.rows.map((r) => {
    const p = r.cells.find((c) => c.rows > 0)?.blocks[0];
    return p?.kind === "p" && !!p.p.keepNext;
  });
  return { x, width: whole, rows, heads, tied, whole: t.rows.map((r) => r.whole) };
}

/** A table text runs around, as an object; undefined for one in the flow. */
export function floating(t: Table, laid: LaidTable): Anchor | undefined {
  const el = t.place;
  if (!el) return undefined;
  const height = total(laid.rows.map((r) => r.height));
  // A tall one is better cut into pages with the text.
  if (height > 420) return undefined;
  const side = (n: string) => twips(el, n) ?? 0;
  const from = (v: string | undefined, fallback: string) => (v === "page" || v === "margin" ? v : v === "text" ? "text" : fallback);
  return {
    width: laid.width, height, behind: false, order: 0, side: "both", wrap: "square", notes: laid.rows.flatMap((r) => r.notes),
    h: { from: from(attr(el, "horzAnchor"), "text"), align: attr(el, "tblpXSpec"), offset: side("tblpX") },
    v: { from: from(attr(el, "vertAnchor"), "margin"), align: attr(el, "tblpY") === undefined ? attr(el, "tblpYSpec") : undefined, offset: side("tblpY") },
    clear: [side("topFromText"), side("rightFromText"), side("bottomFromText"), side("leftFromText")],
    paint: async (canvas, m) => {
      const sink = new Sink(0, () => undefined, () => undefined);
      let y = 0;
      for (const r of laid.rows) {
        r.place(sink, chain(m, translate(-laid.x, y)));
        y += r.height;
      }
      await sink.draw(canvas);
    },
  };
}
