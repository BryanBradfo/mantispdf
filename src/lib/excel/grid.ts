import { BLACK } from "../pptx/colour";
import type { Paint } from "../pptx/canvas";
import type { El } from "../pptx/xml";
import { Conditions, type Outcome } from "./conditions";
import { formatValue, isTextFormat, type Locale, type Shown } from "./format";
import { ErrorValue, type Value as Read } from "./formula";
import { inside, plainText, readRange, type Cell, type Range, type Run, type SheetData, type Value } from "./sheet";
import type { Borders, Partial, Style, Styles } from "./styles";
import type { Piece, Typesetter } from "./text";

/** Room between a cell's edge and its text, in points. */
export const PAD = 1.9;
/** What one step of indent takes. */
export const INDENT = 6.75;

export interface Look extends Style {
  outcome?: Outcome;
}

interface Banded {
  range: Range;
  parts: [Partial, Range | ((r: number, c: number) => Range | undefined)][];
}

const isWhite = (p: Paint | undefined) => !p || (p.kind === "solid" && p.colour.r > 0.995 && p.colour.g > 0.995 && p.colour.b > 0.995);
const isNumber = (v: Value | undefined) => typeof v === "number";

/** One worksheet: the size of its rows and columns, and what each cell looks like. */
export class Grid {
  /** Left edges of the columns and top edges of the rows, one more than there are. */
  x: Float64Array;
  y: Float64Array = new Float64Array(1);
  rows: number;
  columns: number;
  readonly used: Range;
  readonly conditions: Conditions;
  private readonly styleOf: Int32Array;
  private readonly widthOf: (column: number) => number;
  /** Size of the row numbers and column letters, when they are printed. */
  readonly heads = { w: 0, h: 0 };
  /** Merged ranges by row, or by column when they are taller than wide: whole columns are a million rows. */
  private readonly mergesAt = { rows: new Map<number, Range[]>(), columns: new Map<number, Range[]>() };
  /** Columns go from right to left. */
  readonly mirrored: boolean;
  private readonly zeros: boolean;
  /** What errors print as, when not themselves. */
  private readonly errors: string | undefined;
  private readonly tables: Banded[] = [];

  constructor(
    readonly data: SheetData,
    readonly styles: Styles,
    readonly locale: Locale,
    private readonly epoch1904: boolean,
    private readonly digit: number,
    /** The last row and column objects reach, from 0. */
    reach: { row: number; column: number },
    tables: El[],
    pivots: El[],
  ) {
    const view = data.root.at("sheetViews")?.at("sheetView");
    this.mirrored = view?.bool("rightToLeft") ?? false;
    this.zeros = view?.bool("showZeros") ?? true;
    this.errors = ({ blank: "", dash: "--", NA: "#N/A" } as Record<string, string>)[data.root.at("pageSetup")?.str("errors") ?? ""];
    let [r2, c2] = [reach.row, reach.column];
    for (const [r, row] of data.rows)
      for (const cell of row.cells) {
        const s = styles.cells[cell.style] ?? styles.cells[0];
        if (cell.value === undefined && isWhite(s.fill) && !s.borders.left && !s.borders.right && !s.borders.top && !s.borders.bottom) continue;
        r2 = Math.max(r2, r);
        c2 = Math.max(c2, cell.c);
      }
    for (const g of data.merges) if (this.cell(g.r1, g.c1)?.value !== undefined) [r2, c2] = [Math.max(r2, g.r2), Math.max(c2, g.c2)];
    this.addTables(tables, pivots);
    for (const { range } of this.tables) [r2, c2] = [Math.max(r2, range.r2), Math.max(c2, range.c2)];
    this.used = { r1: 0, c1: 0, r2, c2 };
    [this.rows, this.columns] = [r2 + 1, c2 + 1];

    const format = data.root.at("sheetFormatPr");
    const pixels = (width: number) => Math.trunc(((256 * width + Math.trunc(128 / digit)) / 256) * digit);
    const own = format?.num("defaultColWidth");
    const standard = own !== undefined ? pixels(own) : Math.ceil(((format?.num("baseColWidth") ?? 8) * digit + 5) / 8) * 8;
    this.styleOf = new Int32Array(this.columns).fill(-1);
    for (const k of data.columns) if (k.style !== undefined) this.styleOf.fill(k.style, Math.max(0, k.from), k.to + 1);
    this.widthOf = (c) => {
      const k = data.columns.find((q) => c >= q.from && c <= q.to);
      return k?.hidden ? 0 : (k?.width === undefined ? standard : pixels(Math.min(255, k.width))) * 0.75;
    };
    this.x = new Float64Array(this.columns + 1);
    for (let c = 0; c < this.columns; c++) this.x[c + 1] = this.x[c] + this.widthOf(c);
    let left = 5_000_000;
    for (const g of data.merges) {
      const tall = g.r2 - g.r1 > g.c2 - g.c1;
      const [at, from, to] = tall ? [this.mergesAt.columns, g.c1, Math.min(g.c2, c2)] : [this.mergesAt.rows, g.r1, Math.min(g.r2, r2)];
      if ((left -= Math.max(0, to - from + 1)) < 0) break;
      for (let i = Math.max(0, from); i <= to; i++) {
        const known = at.get(i);
        if (known) known.push(g);
        else at.set(i, [g]);
      }
    }
    this.conditions = new Conditions(data.root, styles, {
      cell: (r, c) => this.scalar(r, c),
      each: (g, visit) => {
        for (const [r, row] of data.rows) if (r >= g.r1 && r <= g.r2) for (const cell of row.cells) if (cell.c >= g.c1 && cell.c <= g.c2) visit(this.scalarOf(cell));
      },
      used: this.used,
    });
  }

  private scalarOf(cell: Cell | undefined): Read {
    const v = cell?.value;
    return v === undefined ? null : typeof v === "object" ? ("error" in v ? new ErrorValue(v.error) : plainText(v)) : v;
  }
  private scalar(r: number, c: number): Read {
    return this.scalarOf(this.cell(r, c));
  }

  cell(r: number, c: number): Cell | undefined {
    const cells = this.data.rows.get(r)?.cells;
    if (!cells) return undefined;
    const i = this.after(cells, c);
    return cells[i]?.c === c ? cells[i] : undefined;
  }
  /** Index of the first cell at `c` or right of it. */
  private after(cells: Cell[], c: number): number {
    let [low, high] = [0, cells.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (cells[mid].c < c) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  /** The nearest cell with something in it left (-1) or right (1) of column `c`. */
  neighbour(r: number, c: number, way: -1 | 1): Cell | undefined {
    const cells = this.data.rows.get(r)?.cells ?? [];
    let i = way > 0 ? this.after(cells, c + 1) : this.after(cells, c) - 1;
    while (cells[i] && cells[i].value === undefined) i += way;
    return cells[i];
  }

  merge(r: number, c: number): Range | undefined {
    const { rows, columns } = this.mergesAt;
    return rows.get(r)?.find((g) => inside(g, r, c)) ?? columns.get(c)?.find((g) => inside(g, r, c));
  }
  width(c: number): number {
    return c < this.columns ? this.x[c + 1] - this.x[c] : 0;
  }
  height(r: number): number {
    return r < this.rows ? this.y[r + 1] - this.y[r] : 0;
  }

  private addTables(tables: El[], pivots: El[]): void {
    for (const t of tables) {
      const range = readRange(t.str("ref") ?? "");
      const info = t.at("tableStyleInfo");
      const style = this.styles.table(info?.str("name"));
      if (!range || !style || !info) continue;
      const heads = t.num("headerRowCount") ?? 1;
      const totals = t.num("totalsRowCount") ?? 0;
      const body = { ...range, r1: range.r1 + heads, r2: range.r2 - totals };
      const parts: Banded["parts"] = [];
      const add = (name: string, where: Range | ((r: number, c: number) => Range | undefined), when = true) => {
        const p = style.get(name);
        if (p && when) parts.push([p, where]);
      };
      // Bands follow the rows that show, as after a filter.
      let shown: Int32Array | undefined;
      const band = (odd: number) => (r: number): Range | undefined => {
        if (!inside(body, r, range.c1)) return undefined;
        if (!shown) {
          shown = new Int32Array(body.r2 - body.r1 + 1);
          for (let i = 0, n = 0; i < shown.length; i++) shown[i] = this.data.rows.get(body.r1 + i)?.hidden ? n : n++;
        }
        return shown[r - body.r1] % 2 === odd ? { ...range, r1: r, r2: r } : undefined;
      };
      const stripe = (odd: number) => (r: number, c: number): Range | undefined => (inside(body, r, c) && (c - range.c1) % 2 === odd ? { ...body, c1: c, c2: c } : undefined);
      add("wholeTable", range);
      add("firstColumnStripe", stripe(0), info.bool("showColumnStripes"));
      add("secondColumnStripe", stripe(1), info.bool("showColumnStripes"));
      add("firstRowStripe", band(0), info.bool("showRowStripes"));
      add("secondRowStripe", band(1), info.bool("showRowStripes"));
      add("lastColumn", { ...range, c1: range.c2 }, info.bool("showLastColumn"));
      add("firstColumn", { ...range, c2: range.c1 }, info.bool("showFirstColumn"));
      add("headerRow", { ...range, r2: range.r1 + heads - 1 }, heads > 0);
      add("totalRow", { ...range, r1: range.r2 - totals + 1 }, totals > 0);
      this.tables.push({ range, parts });
    }
    for (const t of pivots) {
      const place = t.at("location");
      const range = readRange(place?.str("ref") ?? "");
      const style = this.styles.table(t.at("pivotTableStyleInfo")?.str("name"));
      if (!range || !style) continue;
      const parts: Banded["parts"] = [];
      const [head, total] = [style.get("headerRow"), style.get("totalRow")];
      const heads = Math.max(1, place?.num("firstDataRow") ?? 1);
      if (head) parts.push([head, { ...range, r2: Math.min(range.r2, range.r1 + heads - 1) }]);
      if (total && t.bool("rowGrandTotals") !== false && range.r2 > range.r1 + heads) parts.push([total, { ...range, r1: range.r2 }]);
      this.tables.push({ range, parts });
    }
  }

  /** The style of a cell with what its table and its conditions add. */
  look(r: number, c: number, cell = this.cell(r, c)): Look {
    const { styles } = this;
    const base = styles.cells[cell?.style ?? this.data.rows.get(r)?.style ?? (this.styleOf[c] >= 0 ? this.styleOf[c] : 0)] ?? styles.cells[0];
    const table = this.tables.find((t) => inside(t.range, r, c));
    let out: Look = base;
    if (table) {
      out = { ...base, borders: { ...base.borders } };
      let under: Partial = {};
      const borders: Borders = {};
      for (const [part, where] of table.parts) {
        const g = typeof where === "function" ? where(r, c) : where;
        if (!g || !inside(g, r, c)) continue;
        under = { ...under, ...part, font: { ...under.font, ...part.font } };
        const b = part.borders;
        if (!b) continue;
        const put = (side: "left" | "right" | "top" | "bottom", edge: boolean) => {
          const l = edge ? b[side] : b[side === "left" || side === "right" ? "vertical" : "horizontal"];
          if (l) borders[side] = l;
        };
        put("top", r === g.r1);
        put("bottom", r === g.r2);
        put("left", c === g.c1);
        put("right", c === g.c2);
      }
      // What the cell says itself goes before its table's style.
      out.borders = { ...borders, ...base.borders };
      if (!base.fill && under.fill) out.fill = under.fill;
      const { colour, bold, ...rest } = under.font ?? {};
      const plain = !base.font.colour || (base.font.colour.r === BLACK.r && base.font.colour.g === BLACK.g && base.font.colour.b === BLACK.b);
      out.font = { ...base.font, ...rest, bold: base.font.bold || (bold ?? false), ...(colour && plain ? { colour } : {}) };
    }
    if (!this.conditions.any) return out;
    const outcome = this.conditions.at(r, c);
    if (outcome.changes.length === 0 && !outcome.scale && !outcome.bar && !outcome.icon) return out;
    out = { ...out, outcome };
    // The first rule to say something has the last word.
    for (const p of [...outcome.changes].reverse()) {
      if (p.font) out.font = { ...out.font, ...p.font };
      if (p.fill !== undefined) out.fill = p.fill ?? undefined;
      if (p.borders) out.borders = { ...out.borders, ...p.borders };
      if (p.format) out.format = p.format;
    }
    if (outcome.scale) out.fill = { kind: "solid", colour: outcome.scale };
    return out;
  }

  /** What a cell shows, and the text's place when it asks for none. */
  shown(cell: Cell, look: Look, most?: number): Shown & { side: "left" | "center" | "right"; rich?: Run[] } {
    const v = cell.value;
    if (v === undefined || look.outcome?.bare) return { text: "", side: "left" };
    if (typeof v === "boolean") return { text: this.locale.truth(v), side: "center" };
    if (typeof v === "object") return "error" in v ? { text: this.errors ?? v.error, side: "center" } : { text: plainText(v), rich: v.runs, side: "left" };
    if (v === 0 && !this.zeros) return { text: "", side: "right" };
    if (typeof v === "string") return { ...formatValue(v, look.format, this.locale), side: "left" };
    return { ...formatValue(v, look.format, this.locale, this.epoch1904, most), side: isTextFormat(look.format) ? "left" : "right" };
  }

  pieces(shown: { text: string; colour?: string; rich?: Run[] }, look: Look): Piece[] {
    const named = shown.colour ? this.styles.formatColour(shown.colour) : undefined;
    const font = named ? { ...look.font, colour: named } : look.font;
    if (!shown.rich) return [{ text: shown.text, font }];
    return shown.rich.map(({ text, props }) => ({ text, font: props ? { ...font, bold: false, italic: false, underline: undefined, strike: false, ...this.styles.font(props) } : font }));
  }

  /** Works out the heights of the rows; those the file leaves open follow their text. */
  async settle(type: Typesetter): Promise<void> {
    const format = this.data.root.at("sheetFormatPr");
    const { base } = this.styles;
    const { writer } = type.canvas;
    const count = writer.paragraph_count();
    const tall = new Map<string, number>();
    const lineOf = async (look: Look): Promise<number> => {
      const key = `${look.font.name}/${look.font.size}/${look.font.bold}`;
      let h = tall.get(key);
      if (h === undefined) tall.set(key, (h = (await type.set([{ text: "0", font: look.font }])).height));
      return h;
    };
    const own = await lineOf({ ...this.styles.cells[0], font: base });
    // In whole pixels, with a little air.
    const pixels = (h: number) => (Math.ceil((h * 96) / 72 - 0.01) + 2) * 0.75;
    const standard = format?.num("defaultRowHeight") ?? pixels(own);
    const folded = format?.bool("zeroHeight") ?? false;
    this.standard = folded ? 0 : standard;
    this.heads.h = pixels(own);
    this.y = new Float64Array(this.rows + 1);
    for (let r = 0; r < this.rows; r++) {
      const row = this.data.rows.get(r);
      let h = row ? (row.hidden ? 0 : row.height) : folded ? 0 : standard;
      if (h === undefined) {
        h = standard;
        for (const cell of row!.cells) {
          if (cell.value === undefined) continue;
          const look = this.look(r, cell.c, cell);
          const line = await lineOf(look);
          if (line > own + 0.01) h = Math.max(h, pixels(line));
          const { align } = look;
          const text = plainText(cell.value);
          if ((!align.wrap && !/justify|distributed/.test(align.h) && align.turn === 0) || isNumber(cell.value) || this.merge(r, cell.c)) continue;
          if (align.turn !== 0 && align.turn !== 255) {
            const b = await type.set(this.pieces(this.shown(cell, look), look));
            const t = (Math.abs(align.turn) * Math.PI) / 180;
            h = Math.max(h, b.width * Math.sin(t) + b.height * Math.cos(t) + 3);
          } else if (align.turn === 255) h = Math.max(h, Array.from(text).length * line + 2);
          else {
            const room = this.width(cell.c) - 2 * PAD - align.indent * INDENT;
            if (room > 0 && (text.includes("\n") || text.length * look.font.size * 0.3 > room)) h = Math.max(h, (await type.set(this.pieces(this.shown(cell, look), look), { width: room })).height + 2);
          }
          if (writer.paragraph_count() > count + 500) writer.forget_paragraphs(count);
        }
        h = Math.min(409.5, h);
      }
      this.y[r + 1] = this.y[r] + h;
    }
    writer.forget_paragraphs(count);
    await this.widen(type);
  }

  private standard = 15;
  /** Adds the empty rows and columns an object needs that goes down to (x, y). */
  cover(x: number, y: number): void {
    const [xs, ys] = [Array.from(this.x), Array.from(this.y)];
    while (xs[xs.length - 1] < x - 0.01 && xs.length < 2000) xs.push(xs[xs.length - 1] + this.widthOf(xs.length - 1));
    while (this.standard > 0 && ys[ys.length - 1] < y - 0.01 && ys.length < 1_048_576) ys.push(ys[ys.length - 1] + this.standard);
    [this.x, this.y] = [Float64Array.from(xs), Float64Array.from(ys)];
    [this.columns, this.rows] = [xs.length - 1, ys.length - 1];
    [this.used.c2, this.used.r2] = [this.columns - 1, this.rows - 1];
    this.heads.w = (String(this.rows).length * this.digit + 8) * 0.75;
  }

  /** Adds the empty columns that text of the last ones runs over. */
  private async widen(type: Typesetter): Promise<void> {
    let need = 0;
    for (const [r, { cells, hidden }] of this.data.rows) {
      const cell = cells[cells.map((q) => q.value !== undefined).lastIndexOf(true)];
      if (!cell || hidden || typeof cell.value === "number" || typeof cell.value === "boolean" || this.merge(r, cell.c) || this.width(cell.c) === 0) continue;
      const look = this.look(r, cell.c, cell);
      const text = plainText(cell.value);
      if (look.align.wrap || look.align.turn !== 0 || look.align.shrink || !/^(general|left)$/.test(look.align.h) || this.x[cell.c] + text.length * look.font.size * 1.1 < Math.max(need, this.x[this.columns])) continue;
      const width = await type.measure(text.slice(0, 2000), look.font);
      need = Math.max(need, this.x[cell.c] + width + PAD + look.align.indent * INDENT);
    }
    this.cover(need, 0);
  }

  /** Characters of `size` a number without a format may take in a width. */
  most(width: number, size: number): number {
    return Math.max(1, Math.min(11, Math.floor((width - 2) / ((this.digit * 0.75 * size) / this.styles.base.size))));
  }
}
