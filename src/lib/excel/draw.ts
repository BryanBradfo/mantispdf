import type { Box, Canvas, Paint } from "../pptx/canvas";
import { mix, WHITE, type Colour } from "../pptx/colour";
import { chain, IDENTITY, rotate, translate, type Matrix } from "../pptx/matrix";
import { Path } from "../pptx/path";
import { borderStrokes } from "../word/sink";
import type { Outcome } from "./conditions";
import { drawIcon } from "./icons";
import { INDENT, PAD, type Grid, type Look } from "./grid";
import type { Page, Paper } from "./paper";
import { columnName, type Cell, type Range } from "./sheet";
import { drawSparkline, type Sparkline } from "./sparklines";
import type { Line } from "./styles";
import type { Block, Piece, Typesetter } from "./text";

/** A picture, shape or chart on the sheet, placed from its top left corner. */
export interface Floating {
  box: Box;
  draw(m: Matrix): Promise<void>;
}
export type Target = { url: string } | { page: number; y?: number };

const MAX_LINE = 2000;
const GRID: Line = { style: "single", width: 0.25, colour: { r: 0.6, g: 0.6, b: 0.6, a: 1 } };
const rect = (b: Box) => new Path().rect(b.x, b.y, b.w, b.h).segments;
const same = (a: Colour, b: Colour) => a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
const sameLine = (a: Line | undefined, b: Line | undefined) => a === b || (!!a && !!b && a.style === b.style && a.width === b.width && same(a.colour, b.colour));
/** Of two borders on one edge, the one that shows. */
const heavier = (a: Line | undefined, b: Line | undefined) => (!a ? b : !b ? a : b.width > a.width || (b.style === "double" && a.style !== "double" && a.width < 1) ? b : a);

/** Writing of Arabic, Hebrew and their kin, which starts on the right. */
const RTL = /^[^\p{L}]*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u;

/**
 * Draws the pages of one sheet. A sheet whose columns go from right to left is laid out like any
 * other, then drawn in a mirror; only what must stay readable, text and pictures, is turned back.
 */
export class SheetDrawer {
  /** Numbers shown as ### because their column is too narrow. */
  narrow = 0;
  private readonly counted = new Set<number>();
  private readonly canvas: Canvas;
  /** Width of the page's cells, when they are drawn in the mirror. */
  private mirror: number | undefined;
  private readonly boxes = new Map<Range, Box | undefined>();

  constructor(
    private readonly grid: Grid,
    private readonly paper: Paper,
    private readonly type: Typesetter,
    private readonly floats: Floating[],
    private readonly sparks: Sparkline[],
    private readonly links: { range: Range; target: () => Target | undefined }[],
  ) {
    this.canvas = type.canvas;
  }

  /** A box of the layout where it stands on the page. */
  private real(b: Box): Box {
    return this.mirror === undefined ? b : { ...b, x: this.mirror - b.x - b.w };
  }
  private write(block: Block, m: Matrix, x: number, y: number, room: number, lean: number): void {
    if (this.mirror === undefined) this.type.draw(block, m, x, y, room, lean);
    else this.type.draw(block, IDENTITY, this.mirror - x - room, y, room, 1 - lean);
  }
  /** Where text goes in its cell, in the layout: left and right change places in the mirror. */
  private side(align: Look["align"], shown: { text: string; side: string }): string {
    const h = align.h === "general" ? shown.side : /^(justify|distributed)$/.test(align.h) ? "left" : align.h;
    if (!this.grid.mirrored) return h;
    if (align.h === "general" && h === "left") return RTL.test(shown.text.slice(0, 40)) ? "left" : "right";
    return h === "left" ? "right" : h === "right" ? "left" : h;
  }

  /** Where the text of a merged range stands on the sheet: the range may go on over many pages. */
  private async written(g: Range): Promise<Box | undefined> {
    if (this.boxes.has(g)) return this.boxes.get(g);
    const { grid, type } = this;
    const cell = grid.cell(g.r1, g.c1);
    let out: Box | undefined;
    if (cell?.value !== undefined) {
      const look = grid.look(g.r1, g.c1, cell);
      const [x, y] = [grid.x[g.c1], grid.y[g.r1]];
      const [w, h] = [grid.x[Math.min(grid.columns, g.c2 + 1)] - x, grid.y[Math.min(grid.rows, g.r2 + 1)] - y];
      const shown = grid.shown(cell, look);
      if (shown.text !== "" && w > 0 && h > 0) {
        const { writer } = type.canvas;
        const count = writer.paragraph_count();
        const b = await type.set(grid.pieces(shown, look), look.align.wrap ? { width: Math.max(1, w - 2 * PAD) } : {});
        writer.forget_paragraphs(count);
        const [bw, bh] = look.align.turn === 0 ? [Math.min(w, b.width), Math.min(h, b.height)] : [Math.min(w, b.height), Math.min(h, b.width)];
        const at = this.side(look.align, shown);
        out = { x: at === "right" ? x + w - bw : at === "center" ? x + (w - bw) / 2 : x, y: this.top({ x, y, w, h }, bh, look.align.v), w: bw, h: bh };
      }
    }
    this.boxes.set(g, out);
    return out;
  }

  /** Whether text of a cell left of column `c` runs over it. */
  private async reaches(cell: Cell, r: number, c: number): Promise<boolean> {
    const { grid, type } = this;
    if (typeof cell.value === "number" || typeof cell.value === "boolean" || grid.merge(r, cell.c) || grid.width(cell.c) === 0) return false;
    const look = grid.look(r, cell.c, cell);
    const { wrap, shrink, turn } = look.align;
    const shown = grid.shown(cell, look);
    const h = this.side(look.align, shown);
    if (wrap || shrink || turn !== 0 || !/^(left|center)$/.test(h)) return false;
    const { text } = shown;
    const room = grid.x[c] - grid.x[cell.c] - PAD;
    if (text.length * look.font.size * 1.2 < room) return false;
    const width = await type.measure(text.slice(0, MAX_LINE), look.font);
    return h === "center" ? (width + grid.width(cell.c)) / 2 > room : width > room;
  }

  /** Whether anything shows on a page. */
  async filled(page: Page): Promise<boolean> {
    const { grid } = this;
    const rows = page.rows.slice(page.ownRows);
    const columns = page.columns.slice(page.ownColumns);
    const [c1, c2] = [columns[0], columns[columns.length - 1]];
    for (const r of rows) {
      const before = grid.neighbour(r, c1, -1);
      if (before && grid.cell(r, c1)?.value === undefined && (await this.reaches(before, r, c1))) return true;
      for (const cell of grid.data.rows.get(r)?.cells ?? []) {
        if (cell.c < c1 || cell.c > c2) continue;
        if (cell.value !== undefined) return true;
        const { fill, borders } = grid.look(r, cell.c, cell);
        if (borders.left || borders.right || borders.top || borders.bottom || (fill && !(fill.kind === "solid" && same(fill.colour, WHITE)))) return true;
      }
    }
    if (this.sparks.some(({ at }) => at.r1 <= rows[rows.length - 1] && at.r1 >= rows[0] && at.c1 >= c1 && at.c1 <= c2)) return true;
    const area = { x: grid.x[c1], y: grid.y[rows[0]], w: grid.x[c2 + 1] - grid.x[c1], h: grid.y[rows[rows.length - 1] + 1] - grid.y[rows[0]] };
    const meets = (b: Box) => b.x < area.x + area.w - 0.01 && b.x + b.w > area.x + 0.01 && b.y < area.y + area.h - 0.01 && b.y + b.h > area.y + 0.01;
    if (this.floats.some(({ box: b }) => b.x < area.x + area.w && b.x + b.w > area.x && b.y < area.y + area.h && b.y + b.h > area.y)) return true;
    const [r1, r2] = [rows[0], rows[rows.length - 1]];
    for (const g of grid.data.merges) if (g.r1 <= r2 && g.r2 >= r1 && g.c1 <= c2 && g.c2 >= c1) {
      const b = await this.written(g);
      if (b && meets(b)) return true;
    }
    return false;
  }

  /** The page's origin and scale. */
  private frame(page: Page): { left: number; top: number; xs: Float64Array; ys: Float64Array } {
    const { grid, paper } = this;
    const { setup, room } = paper;
    const sums = (list: number[], size: (i: number) => number) => {
      const out = new Float64Array(list.length + 1);
      list.forEach((n, i) => (out[i + 1] = out[i] + size(n)));
      return out;
    };
    const [xs, ys] = [sums(page.columns, (c) => grid.width(c)), sums(page.rows, (r) => grid.height(r))];
    const spare = (all: number, used: number) => Math.max(0, all - used * setup.scale) / 2;
    const wide = xs[xs.length - 1] + paper.heads.w;
    const aside = setup.centred.across ? spare(room.w, wide) : 0;
    // From right to left, the first column and the row numbers are against the right margin.
    const left = grid.mirrored ? setup.width - setup.right - aside - wide * setup.scale : setup.left + aside + paper.heads.w * setup.scale;
    const top = setup.top + (setup.centred.down ? spare(room.h, ys[ys.length - 1] + paper.heads.h) : 0) + paper.heads.h * setup.scale;
    return { left, top, xs, ys };
  }

  /** Height on a page of row `r`, when it is one of those it shows first. */
  place(page: Page, r: number, c: number): number | undefined {
    if (r < page.rows[page.ownRows] || r > page.rows[page.rows.length - 1]) return undefined;
    const [i, j] = [page.rows.indexOf(r, page.ownRows), page.columns.indexOf(c, page.ownColumns)];
    if (i < 0 || j < 0) return undefined;
    const { top, ys } = this.frame(page);
    return top + ys[i] * this.paper.setup.scale;
  }

  draw(page: Page): Promise<void> {
    const { left, top, xs, ys } = this.frame(page);
    return this.canvas.scaled(left, top, this.paper.setup.scale, () => this.cells(page, xs, ys));
  }

  private async cells(page: Page, xs: Float64Array, ys: Float64Array): Promise<void> {
    const { grid, canvas, paper } = this;
    const { columns, rows } = page;
    const [wide, high] = [columns.length, rows.length];
    this.mirror = grid.mirrored ? xs[wide] : undefined;
    const m: Matrix = grid.mirrored ? [-1, 0, 0, 1, xs[wide], 0] : IDENTITY;
    const whole: Box = { x: 0, y: 0, w: xs[wide], h: ys[high] };

    const looks: Look[][] = [];
    const cells: (Cell | undefined)[][] = [];
    for (const r of rows) {
      const line = columns.map((c) => grid.cell(r, c));
      cells.push(line);
      looks.push(columns.map((c, j) => grid.look(r, c, line[j])));
    }
    /** Where a merged range stands on the page, the parts on other pages included. */
    const spread = (g: Range): Box => {
      const [i, j] = [rows.findIndex((r) => r >= g.r1 && r <= g.r2), columns.findIndex((c) => c >= g.c1 && c <= g.c2)];
      return { x: xs[j] - (grid.x[columns[j]] - grid.x[g.c1]), y: ys[i] - (grid.y[rows[i]] - grid.y[g.r1]), w: grid.x[Math.min(grid.columns, g.c2 + 1)] - grid.x[g.c1], h: grid.y[Math.min(grid.rows, g.r2 + 1)] - grid.y[g.r1] };
    };
    const merges = rows.map((r) => columns.map((c) => grid.merge(r, c)));
    const anchors = new Map<Range, { look: Look; cell: Cell | undefined; box: Box }>();
    for (const line of merges) for (const g of line) if (g && !anchors.has(g)) {
      const cell = grid.cell(g.r1, g.c1);
      anchors.set(g, { cell, look: grid.look(g.r1, g.c1, cell), box: spread(g) });
    }

    const stroke = (x1: number, y1: number, x2: number, y2: number, l: Line) => {
      for (const { path, stroke: k } of borderStrokes(x1, y1, x2, y2, { ...l, space: 0 })) canvas.stroke(path.segments, m, k);
    };
    if (paper.setup.grid) {
      // Not through merged cells.
      const line = (count: number, open: (k: number) => boolean, put: (from: number, to: number) => void) => {
        for (let k = 0; k < count; ) {
          let end = k;
          while (end < count && open(end)) end++;
          if (end > k) put(k, end);
          k = end + 1;
        }
      };
      for (let j = 0; j <= wide; j++) line(high, (i) => j === 0 || j === wide || !merges[i][j] || merges[i][j] !== merges[i][j - 1], (a, b) => stroke(xs[j], ys[a], xs[j], ys[b], GRID));
      for (let i = 0; i <= high; i++) line(wide, (j) => i === 0 || i === high || !merges[i][j] || merges[i][j] !== merges[i - 1][j], (a, b) => stroke(xs[a], ys[i], xs[b], ys[i], GRID));
    }

    if (paper.setup.heads) {
      const { w, h } = paper.heads;
      const font = { ...grid.styles.base, bold: false, italic: false };
      const label = async (text: string, box: Box) => {
        const b = await this.type.set([{ text, font }]);
        canvas.stroke(rect(box), m, { paint: { kind: "solid", colour: GRID.colour }, width: GRID.width, cap: 0, join: 0 });
        canvas.clip(rect(box), m, () => this.write(b, m, box.x, box.y + (box.h - b.height) / 2, box.w, 0.5));
      };
      for (const [j, c] of columns.entries()) await label(columnName(c), { x: xs[j], y: -h, w: xs[j + 1] - xs[j], h });
      for (const [i, r] of rows.entries()) await label(String(r + 1), { x: -w, y: ys[i], w, h: ys[i + 1] - ys[i] });
    }

    // Grounds: equal ones side by side, then one above the other, make one, without seams.
    const open = new Map<string, { box: Box; colour: Colour }>();
    const flush = (keep?: Set<string>) => {
      for (const [k, { box, colour }] of open) if (!keep?.has(k)) {
        canvas.fill(rect(box), m, { kind: "solid", colour }, box);
        open.delete(k);
      }
    };
    const others: { paint: Paint; box: Box }[] = [];
    for (let i = 0; i < high; i++) {
      const seen = new Set<string>();
      for (let j = 0; j < wide; ) {
        const g = merges[i][j];
        const paint = g ? anchors.get(g)!.look.fill : looks[i][j].fill;
        if (!paint || paint.kind !== "solid") {
          if (paint && (!g || (g.r1 === rows[i] || i === 0) && (g.c1 === columns[j] || j === 0))) others.push({ paint, box: g ? spread(g) : { x: xs[j], y: ys[i], w: xs[j + 1] - xs[j], h: ys[i + 1] - ys[i] } });
          j++;
          continue;
        }
        let end = j + 1;
        for (; end < wide; end++) {
          const h = merges[i][end];
          const next = h ? anchors.get(h)!.look.fill : looks[i][end].fill;
          if (next?.kind !== "solid" || !same(next.colour, paint.colour)) break;
        }
        const { r, g: green, b, a } = paint.colour;
        const key = `${j}/${end}/${r}/${green}/${b}/${a}`;
        const above = open.get(key);
        if (above) above.box.h = ys[i + 1] - above.box.y;
        else open.set(key, { box: { x: xs[j], y: ys[i], w: xs[end] - xs[j], h: ys[i + 1] - ys[i] }, colour: paint.colour });
        seen.add(key);
        j = end;
      }
      flush(seen);
    }
    flush();
    for (const { paint, box } of others) canvas.fill(rect(box), m, paint, box);
    for (let i = 0; i < high; i++) for (let j = 0; j < wide; j++) if (looks[i][j].outcome?.bar) this.bar(looks[i][j].outcome!.bar!, { x: xs[j], y: ys[i], w: xs[j + 1] - xs[j], h: ys[i + 1] - ys[i] }, m);

    // Borders, each edge once, equal ones in a row as one line.
    const level: (Line | undefined)[][] = Array.from({ length: high + 1 }, () => new Array<Line | undefined>(wide));
    const upright: (Line | undefined)[][] = Array.from({ length: high }, () => new Array<Line | undefined>(wide + 1));
    for (let i = 0; i < high; i++) for (let j = 0; j < wide; j++) {
      const { borders: b } = looks[i][j];
      const g = merges[i][j];
      const [r, c] = [rows[i], columns[j]];
      if (b.top && (!g || r === g.r1)) level[i][j] = heavier(level[i][j], b.top);
      if (b.bottom && (!g || r === g.r2)) level[i + 1][j] = heavier(level[i + 1][j], b.bottom);
      if (b.left && (!g || c === g.c1)) upright[i][j] = heavier(upright[i][j], b.left);
      if (b.right && (!g || c === g.c2)) upright[i][j + 1] = heavier(upright[i][j + 1], b.right);
      if ((b.up || b.down) && (!g || (r === g.r1 && c === g.c1))) {
        const box = g ? spread(g) : { x: xs[j], y: ys[i], w: xs[j + 1] - xs[j], h: ys[i + 1] - ys[i] };
        const [up, down] = grid.mirrored ? [b.down, b.up] : [b.up, b.down];
        if (up) stroke(box.x, box.y + box.h, box.x + box.w, box.y, up);
        if (down) stroke(box.x, box.y, box.x + box.w, box.y + box.h, down);
      }
    }
    level.forEach((line, i) => {
      for (let j = 0; j < wide; ) {
        let end = j + 1;
        while (end < wide && sameLine(line[end], line[j])) end++;
        if (line[j]) stroke(xs[j], ys[i], xs[end], ys[i], line[j]!);
        j = end;
      }
    });
    for (let j = 0; j <= wide; j++) for (let i = 0; i < high; ) {
      let end = i + 1;
      while (end < high && sameLine(upright[end][j], upright[i][j])) end++;
      if (upright[i][j]) stroke(xs[j], ys[i], xs[j], ys[end], upright[i][j]!);
      i = end;
    }

    // Text, with what runs over from cells left and right of the page.
    const done = new Set<Range>();
    // Repeated columns stand beside others than on the sheet: text of neither runs over the other.
    const { ownColumns: own } = page;
    const apart = own > 0 && own < wide && columns[own] !== columns[own - 1] + 1;
    const part = (j: number): Box => (!apart ? whole : j < own ? { ...whole, w: xs[own] } : { ...whole, x: xs[own], w: whole.w - xs[own] });
    for (let i = 0; i < high; i++) {
      const r = rows[i];
      const y = ys[i];
      const h = ys[i + 1] - y;
      for (let j = 0; j < wide; j++) {
        const g = merges[i][j];
        if (g) {
          if (done.has(g)) continue;
          done.add(g);
          const a = anchors.get(g)!;
          if (a.cell) await this.text(a.cell, g.r1, a.look, a.box, m, whole, false);
        } else if (cells[i][j]?.value !== undefined) await this.text(cells[i][j]!, r, looks[i][j], { x: xs[j], y, w: xs[j + 1] - xs[j], h }, m, part(j), true);
      }
      const [first, last] = [columns[page.ownColumns], columns[wide - 1]];
      for (const [near, way] of [[grid.neighbour(r, first, -1), -1], [grid.neighbour(r, last, 1), 1]] as const) {
        const at = way < 0 ? first : last;
        // Only over empty cells; the repeated columns have drawn theirs.
        if (!near || (way < 0 ? cells[i][page.ownColumns] : cells[i][wide - 1])?.value !== undefined || typeof near.value === "number" || grid.merge(r, near.c) || grid.merge(r, at) || grid.width(near.c) === 0) continue;
        const x = way < 0 ? xs[page.ownColumns] - (grid.x[at] - grid.x[near.c]) : xs[wide - 1] + (grid.x[near.c] - grid.x[at]);
        const rest: Box = { x: xs[page.ownColumns], y: 0, w: whole.w - xs[page.ownColumns], h: whole.h };
        await this.text(near, r, grid.look(r, near.c, near), { x, y, w: grid.width(near.c), h }, m, rest, true);
      }
    }

    // Objects, in the part of the page that shows where they stand; repeated rows and columns show theirs again.
    for (const [c0, c1] of page.ownColumns ? [[0, page.ownColumns], [page.ownColumns, wide]] : [[0, wide]])
      for (const [r0, r1] of page.ownRows ? [[0, page.ownRows], [page.ownRows, high]] : [[0, high]]) {
        const area: Box = { x: xs[c0], y: ys[r0], w: xs[c1] - xs[c0], h: ys[r1] - ys[r0] };
        const [dx, dy] = [area.x - grid.x[columns[c0]], area.y - grid.y[rows[r0]]];
        for (const f of this.floats) {
          const b = { ...f.box, x: f.box.x + dx, y: f.box.y + dy };
          if (b.x >= area.x + area.w - 0.01 || b.x + b.w <= area.x + 0.01 || b.y >= area.y + area.h - 0.01 || b.y + b.h <= area.y + 0.01) continue;
          const over = b.x < area.x - 1 || b.y < area.y - 1 || b.x + b.w > area.x + area.w + 1 || b.y + b.h > area.y + area.h + 1;
          const paint = () => f.draw(translate(this.real(b).x, b.y));
          // An outline is half outside its box: only what goes on elsewhere is cut.
          if (over) await canvas.within(rect(area), m, paint);
          else await paint();
        }
      }
    for (const spark of this.sparks) {
      const [i, j] = [rows.indexOf(spark.at.r1), columns.indexOf(spark.at.c1)];
      if (i >= 0 && j >= 0) drawSparkline(spark, this.real(merges[i][j] ? spread(merges[i][j]!) : { x: xs[j], y: ys[i], w: xs[j + 1] - xs[j], h: ys[i + 1] - ys[i] }), canvas, IDENTITY, grid.styles);
    }
    const off = (list: number[], from: number, to: number) => list.length === 0 || to < list[0] || from > list[list.length - 1];
    for (const { range, target } of this.links) {
      if (off(rows, range.r1, range.r2) || off(columns, range.c1, range.c2)) continue;
      const [is, js] = [rows.flatMap((r, i) => (r >= range.r1 && r <= range.r2 ? [i] : [])), columns.flatMap((c, j) => (c >= range.c1 && c <= range.c2 ? [j] : []))];
      const to = is.length > 0 && js.length > 0 ? target() : undefined;
      if (!to) continue;
      const [x, y] = [xs[js[0]], ys[is[0]]];
      canvas.link(IDENTITY, this.real({ x, y, w: xs[js[js.length - 1] + 1] - x, h: ys[is[is.length - 1] + 1] - y }), to);
    }
  }

  private bar({ from, to, zero, colour, graded, back, edge, axis }: NonNullable<Outcome["bar"]>, box: Box, m: Matrix): void {
    const { canvas } = this;
    const [x, w] = [box.x + 1, box.w - 2];
    const inner = { x: x + w * from, y: box.y + 1, w: w * (to - from), h: box.h - 2 };
    if (w <= 0 || inner.h <= 0) return;
    if (inner.w > 0) {
      const pale = mix(colour, WHITE, 0.75);
      const paint: Paint = graded ? { kind: "gradient", angle: 0, stops: [{ at: 0, colour: back ? pale : colour }, { at: 1, colour: back ? colour : pale }] } : { kind: "solid", colour };
      canvas.fill(rect(inner), m, paint, inner);
      if (edge) canvas.stroke(rect(inner), m, { paint: { kind: "solid", colour: edge }, width: 0.5, cap: 0, join: 0 });
    }
    if (axis) canvas.stroke(new Path().move(x + w * zero, box.y).line(x + w * zero, box.y + box.h).segments, m, { paint: { kind: "solid", colour: axis }, width: 0.5, cap: 0, join: 0, dash: [2, 2] });
  }

  /** The text of a cell in its box; `spills`: it may run over empty cells beside it. */
  private async text(cell: Cell, r: number, look: Look, box: Box, m: Matrix, page: Box, spills: boolean): Promise<void> {
    const { grid, type, canvas } = this;
    if (box.w <= 0 || box.h <= 0) return;
    const { align, outcome } = look;
    let { x, w } = box;
    if (outcome?.icon) {
      const size = Math.min(box.h - 2, look.font.size * 1.05, w);
      drawIcon(canvas, outcome.icon.set, outcome.icon.index, outcome.icon.of, this.real({ x: x + 1.5, y: box.y + box.h - size - 1, w: size, h: size }), IDENTITY);
      if (!outcome.bare) [x, w] = [x + size + 1, Math.max(1, w - size - 1)];
    }
    const number = typeof cell.value === "number";
    const upright = align.turn === 0;
    let shown = grid.shown(cell, look, number ? grid.most(w, look.font.size) : undefined);
    if (shown.text === "" && !shown.fill && !shown.invalid) return;
    const h = this.side(align, shown);
    const indent = (/^(left|right|distributed)$/.test(align.h) ? align.indent : 0) * INDENT;
    const room = Math.max(1, w - 2 * PAD - indent);
    const wraps = (align.wrap || /^(justify|distributed)$/.test(align.h) || align.v === "justify") && !number;
    let pieces = grid.pieces(shown, look);
    // One line never shows more than this, whatever the cell holds.
    if (!wraps && pieces.length === 1 && h === "left" && pieces[0].text.length > MAX_LINE) pieces = [{ ...pieces[0], text: pieces[0].text.slice(0, MAX_LINE) }];

    if (align.turn === 255) {
      pieces = pieces.map((p) => ({ ...p, text: Array.from(p.text).join("\n") }));
      const b = await type.set(pieces);
      const y = this.top(box, b.height, align.v);
      canvas.clip(rect(box), m, () => this.write(b, m, x, y, w, 0.5));
      return;
    }
    if (!upright) {
      const t = (align.turn * Math.PI) / 180;
      const [sin, cos] = [Math.abs(Math.sin(t)), Math.abs(Math.cos(t))];
      const b = await type.set(pieces, wraps && sin > 0.99 ? { width: Math.max(1, box.h - 3) } : {});
      const lines = b.lines.length > 1 && sin > 0.99 ? Math.max(b.width, box.h - 3) : b.width;
      const [bw, bh] = [lines * cos + b.height * sin, lines * sin + b.height * cos];
      const left = h === "right" ? x + w - PAD - indent - bw : h === "center" || h === "centerContinuous" ? x + (w - bw) / 2 : x + PAD + indent;
      const middle = this.real({ x: left, y: 0, w: bw, h: 0 }).x + bw / 2;
      const at = chain(translate(middle, this.top(box, bh, align.v) + bh / 2), rotate(-align.turn), translate(-lines / 2, -b.height / 2));
      const paint = () => type.draw(b, at, 0, 0, lines, b.lines.length > 1 && h === "center" ? 0.5 : 0);
      if (bw > w + 1 && sin > 0.99) canvas.clip(rect(box), m, paint);
      else canvas.clip(rect(page), m, paint);
      return;
    }

    let block: Block;
    if (shown.invalid) shown = { ...shown, text: "#".repeat(500), fill: { at: 500, char: "" } };
    if (shown.fill && !shown.invalid && upright) {
      if (await this.stretched(shown as typeof shown & { fill: { at: number; char: string } }, pieces[0], { x: x + PAD, w: room + indent, box }, m, align.v)) return;
      pieces = [{ ...pieces[0], text: shown.text }];
    }
    block = shown.invalid ? await type.set([{ ...pieces[0], text: "#" }]) : await type.set(pieces, wraps ? { width: room, justify: /^(justify|distributed)$/.test(align.h), rtl: align.rtl } : { rtl: align.rtl });
    if (align.shrink && !wraps && block.width > room) {
      const k = room / block.width;
      pieces = pieces.map((p) => ({ ...p, font: { ...p.font, size: Math.max(1, p.font.size * k) } }));
      block = await type.set(pieces);
    } else if (number && (shown.invalid || block.width > w + 0.5)) {
      // A number that does not fit is never cut: it would read as another one.
      let fitted = false;
      if (!shown.invalid && look.format.toLowerCase() === "general") for (let most = grid.most(w, look.font.size) - 1; most > 0 && !fitted; most--) {
        const text = grid.shown(cell, look, most).text;
        block = await type.set([{ ...pieces[0], text }]);
        fitted = block.width <= w + 0.5;
      }
      if (!fitted) {
        const one = await type.measure("#", look.font);
        block = await type.set([{ ...pieces[0], text: "#".repeat(Math.max(1, Math.floor((w - 1) / one))) }]);
        const key = r * 16_384 + cell.c;
        if (!this.counted.has(key)) this.narrow++;
        this.counted.add(key);
      }
    }

    let [from, to] = [box.x, box.x + box.w];
    let lean = h === "right" ? 1 : h === "center" || h === "centerContinuous" ? 0.5 : 0;
    let [left, across] = [x + PAD + (h === "left" ? indent : 0), room];
    if (h === "centerContinuous" && spills) {
      for (let c = cell.c + 1; c < grid.columns && grid.cell(r, c)?.value === undefined && grid.look(r, c).align.h === "centerContinuous"; c++) to += grid.width(c);
      across = Math.max(1, to - from - 2 * PAD);
    } else if (number && block.width > room) {
      // It just fits: in the middle of the whole cell, so that no digit is cut.
      [left, across, lean] = [box.x, box.w, 0.5];
    } else if (h === "fill" && block.width > 0) {
      const text = pieces.map((p) => p.text).join("");
      block = await type.set([{ ...pieces[0], text: text.repeat(Math.max(1, Math.floor(room / block.width))) }]);
      lean = 0;
    } else if (spills && !wraps && !number && typeof cell.value !== "boolean" && block.width > room) {
      // Over the empty cells beside it, as far as it needs.
      const over = block.width - room;
      const need = { left: h === "right" ? over : lean ? over / 2 : 0, right: h === "right" ? 0 : lean ? over / 2 : over };
      const empty = (c: number) => grid.cell(r, c)?.value === undefined && !grid.merge(r, c);
      for (let c = cell.c + 1; need.right > to - box.x - box.w && c < grid.columns && empty(c); c++) to += grid.width(c);
      for (let c = cell.c - 1; need.left > box.x - from && c >= 0 && empty(c); c--) from -= grid.width(c);
      if (h === "right") [left, across] = [left - over, room + over];
    }
    const y = this.top(box, block.height, align.v);
    const paint = () => this.write(block, m, left, y, across, lean);
    const [least, most] = [left + (across - block.width) * lean, left + (across - block.width) * lean + block.width];
    const [clipFrom, clipTo] = [Math.max(from, page.x), Math.min(to, page.x + page.w)];
    const cut = least < clipFrom - 0.5 || most > clipTo + 0.5 || y < box.y - 1.5 || y + block.height > box.y + box.h + 1.5 || box.y < page.y || box.y + box.h > page.y + page.h + 0.01;
    if (!cut) return paint();
    const [y1, y2] = [Math.max(box.y - (block.lines.length > 1 ? 0 : 1.5), page.y), Math.min(box.y + box.h + (block.lines.length > 1 ? 0 : 1.5), page.y + page.h)];
    if (clipTo > clipFrom && y2 > y1) canvas.clip(rect({ x: clipFrom, y: y1, w: clipTo - clipFrom, h: y2 - y1 }), m, paint);
  }

  /** Top of a block of text in its cell. */
  private top(box: Box, height: number, v: string): number {
    if (v === "top" || v === "justify" || v === "distributed") return box.y + 0.5;
    return v === "center" ? box.y + (box.h - height) / 2 : box.y + box.h - height - 0.5;
  }

  /** A format that fills the cell: what comes before on the left, what follows on the right. False when it does not fit. */
  private async stretched({ text, fill }: { text: string; fill: { at: number; char: string } }, piece: Piece, { x, w, box }: { x: number; w: number; box: Box }, m: Matrix, v: string): Promise<boolean> {
    const { type } = this;
    const [before, after] = [await type.set([{ ...piece, text: text.slice(0, fill.at) }]), await type.set([{ ...piece, text: text.slice(fill.at) }])];
    const spare = w - before.width - after.width;
    if (spare < -2 * PAD) return false;
    const y = this.top(box, before.height, v);
    const [start, end] = this.mirror === undefined ? [0, 1] : [1, 0];
    this.write(before, m, x, y, w, start);
    this.write(after, m, x, y, w, end);
    if (fill.char.trim() === "") return true;
    const n = Math.floor(spare / Math.max(0.5, await type.measure(fill.char, piece.font)));
    if (n > 0) this.write(await type.set([{ ...piece, text: fill.char.repeat(Math.min(500, n)) }]), m, x + (start === 0 ? before : after).width, y, spare, end);
    return true;
  }
}
