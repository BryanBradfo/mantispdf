import { OfficeError } from "../pptx/package";
import type { El } from "../pptx/xml";
import type { Grid } from "./grid";
import { MAX_COLUMN, MAX_ROW, readRange, type Range } from "./sheet";

/** Page sizes by the number a file gives them, upright, in points. */
const PAPERS: Record<number, [number, number]> = {
  1: [612, 792], 2: [612, 792], 3: [792, 1224], 4: [1224, 792], 5: [612, 1008], 6: [396, 612], 7: [522, 756], 8: [841.9, 1190.6], 9: [595.3, 841.9], 10: [595.3, 841.9], 11: [419.5, 595.3], 12: [728.5, 1031.8], 13: [515.9, 728.5], 14: [612, 936], 16: [720, 1008],
  17: [792, 1224],
  18: [612.0, 792], 19: [279.0, 639.0], 20: [297.0, 684.0], 21: [324.0, 747.0], 22: [342.0, 792], 23: [360, 828.0], 24: [1224, 1584], 25: [1584, 2448], 26: [2448, 3168],
  27: [311.8, 623.6], 28: [459.2, 649.1], 29: [918.4, 1298.3], 30: [649.1, 918.4], 31: [323.1, 459.2], 32: [323.1, 649.1], 33: [708.7, 1000.6], 34: [498.9, 708.7], 35: [498.9, 354.3],
  36: [311.8, 652.0], 37: [279.0, 540.0], 38: [261.0, 468.0], 39: [1071.0, 792], 40: [612.0, 864], 41: [612.0, 936], 42: [708.7, 1000.6], 43: [566.9, 419.5], 44: [648, 792],
  45: [720, 792], 46: [1080, 792], 47: [623.6, 623.6], 50: [667.8, 864], 51: [667.8, 1080], 52: [841.7, 1296], 53: [669.0, 912.8], 54: [595.8, 792], 55: [595.3, 841.9],
  56: [667.8, 864], 57: [643.5, 1009.1], 58: [864.6, 1380.5], 59: [612.0, 913.7], 60: [595.3, 935.4], 61: [419.5, 595.3], 62: [515.9, 728.5], 63: [912.8, 1261.4], 64: [493.2, 666.1],
  65: [569.8, 782.4], 66: [1190.6, 1683.8], 67: [841.9, 1190.6], 68: [912.8, 1261.4], 69: [566.9, 419.5], 70: [297.6, 419.5],
};

export interface Setup {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  header: number;
  footer: number;
  /** 1 for the true size. */
  scale: number;
  centred: { across: boolean; down: boolean };
  grid: boolean;
  /** Row numbers and column letters. */
  heads: boolean;
  /** Rows first, then the pages on the right. */
  down: boolean;
  first?: number;
  /** Shrunk by us, so that the columns stay together. */
  shrunk: boolean;
}

export interface Page {
  /** Columns and rows on it, the repeated ones first. */
  columns: number[];
  rows: number[];
  /** The part of the page its own columns and rows start at. */
  ownColumns: number;
  ownRows: number;
  /** Which of the print areas it is from. */
  area: number;
}

/** Where a page may end: before column or row `n`. */
type Breaks = Set<number>;

const breaks = (el: El | undefined): Breaks => new Set((el?.all("brk") ?? []).flatMap((b) => (b.num("id") ? [b.num("id")!] : [])));

/** Cuts what lies from `from` to `to` in stretches that fit in `room`; a line too long for a page gets one of its own. */
function cut(edges: Float64Array, from: number, to: number, room: number, at: Breaks, titles: { from: number; to: number; size: number } | undefined): number[][] {
  const out: number[][] = [];
  let page: number[] = [];
  let size = 0;
  for (let i = from; i <= to; i++) {
    const w = edges[i + 1] - edges[i];
    if (w <= 0 && !at.has(i)) continue;
    // Past the repeated lines, they take their room on every page.
    const taken = titles && page.length > 0 && page[0] > titles.to ? titles.size : 0;
    if (page.length > 0 && (at.has(i) || size + w > room - taken + 0.05)) {
      out.push(page);
      page = [];
      size = 0;
    }
    if (w <= 0) continue;
    page.push(i);
    size += w;
  }
  if (page.length > 0) out.push(page);
  return out;
}

export interface Titles {
  rows?: Range;
  columns?: Range;
}

export class Paper {
  readonly setup: Setup;
  readonly pages: Page[] = [];

  /** `most`: pages to give up after. `together`: shrink a sheet that says nothing of its scale until its columns fit in the page. */
  constructor(
    private readonly grid: Grid,
    root: El,
    areas: Range[] | undefined,
    private readonly titles: Titles,
    { together, letter, most }: { together: boolean; letter: boolean; most: number },
  ) {
    this.setup = readSetup(root, letter);
    const { setup } = this;
    const ps = root.at("pageSetup");
    const chosen = ps?.num("scale") || undefined;
    const { used } = grid;
    const ranges = (areas ?? [used]).map((g) => ({ r1: g.r1, c1: g.c1, r2: Math.min(g.r2, used.r2), c2: Math.min(g.c2, used.c2) })).filter((g) => g.r2 >= g.r1 && g.c2 >= g.c1);
    const [columnBreaks, rowBreaks] = [breaks(root.at("colBreaks")), breaks(root.at("rowBreaks"))];
    const fit = root.at("sheetPr", "pageSetUpPr")?.bool("fitToPage") ?? false;
    if (ranges.length === 0) return;
    if (fit) {
      const [wide, tall] = [ps?.num("fitToWidth") ?? 1, ps?.num("fitToHeight") ?? 1];
      const none: Breaks = new Set();
      const fits = (s: number) => ranges.every((g) => (wide === 0 || this.columnsOf(g, s, none).length <= wide) && (tall === 0 || this.rowsOf(g, s, none).length <= tall));
      let [low, high] = [10, 100];
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (fits(mid / 100)) low = mid;
        else high = mid - 1;
      }
      setup.scale = low / 100;
      columnBreaks.clear();
      rowBreaks.clear();
    } else {
      setup.scale = Math.min(4, Math.max(0.1, (chosen ?? 100) / 100));
      const width = Math.max(...ranges.map((g) => grid.x[g.c2 + 1] - grid.x[g.c1])) + this.heads.w;
      if (together && columnBreaks.size === 0 && chosen === undefined && width > this.room.w) {
        // Nobody chose upright pages: a wide sheet lies down first.
        if (!/portrait|landscape/.test(ps?.str("orientation") ?? "") && width > this.room.w * 1.05) {
          [setup.width, setup.height] = [Math.max(setup.width, setup.height), Math.min(setup.width, setup.height)];
        }
        // Under this the text would be too small to read: then on as few pages across as it takes.
        for (let n = 1; n <= 200; n++) {
          let s = Math.min(100, Math.floor((this.room.w * n * 100) / width));
          while (s >= 45 && ranges.some((g) => this.columnsOf(g, s / 100, columnBreaks).length > n)) s--;
          if (s >= 45) {
            setup.scale = s / 100;
            break;
          }
        }
        setup.shrunk = setup.scale < 1;
      }
    }
    // A column wider than the page would lose its end.
    const widest = Math.max(...ranges.map((g) => widestOf(grid.x, g.c1, g.c2)));
    const highest = Math.max(...ranges.map((g) => widestOf(grid.y, g.r1, g.r2)));
    setup.scale = Math.max(0.05, Math.min(setup.scale, widest > 0 ? this.room.w / (widest + this.heads.w) : 1, highest > 0 ? this.room.h / (highest + this.heads.h) : 1));

    for (const [area, g] of ranges.entries()) {
      const [across, along] = [this.columnsOf(g, setup.scale, columnBreaks), this.rowsOf(g, setup.scale, rowBreaks)];
      if (this.pages.length + across.length * along.length > most) throw new OfficeError("tooBig");
      const add = (columns: number[], rows: number[]) => {
        const ownColumns = titles.columns && columns[0] > titles.columns.c2 ? this.repeated(titles.columns.c1, titles.columns.c2, grid.x) : [];
        const ownRows = titles.rows && rows[0] > titles.rows.r2 ? this.repeated(titles.rows.r1, titles.rows.r2, grid.y) : [];
        this.pages.push({ columns: [...ownColumns, ...columns], rows: [...ownRows, ...rows], ownColumns: ownColumns.length, ownRows: ownRows.length, area });
      };
      if (setup.down) for (const columns of across) for (const rows of along) add(columns, rows);
      else for (const rows of along) for (const columns of across) add(columns, rows);
    }
  }

  /** Room for the cells and their headings, in points of the paper. */
  get room(): { w: number; h: number } {
    const { setup: s } = this;
    return { w: Math.max(36, s.width - s.left - s.right), h: Math.max(36, s.height - s.top - s.bottom) };
  }
  /** What the headings take of it, before the scale. */
  get heads(): { w: number; h: number } {
    return this.setup.heads ? this.grid.heads : { w: 0, h: 0 };
  }
  private repeated(from: number, to: number, edges: Float64Array): number[] {
    return Array.from({ length: Math.min(to, edges.length - 2) - from + 1 }, (_, i) => from + i).filter((i) => edges[i + 1] > edges[i]);
  }
  private titled(from: number | undefined, to: number | undefined, edges: Float64Array, room: number) {
    if (from === undefined || to === undefined || from >= edges.length - 1) return undefined;
    const end = Math.min(to, edges.length - 2);
    const size = edges[end + 1] - edges[from];
    // Titles that leave no room for anything else are not repeated.
    return size < room * 0.75 ? { from, to: end, size } : undefined;
  }
  private columnsOf(g: Range, scale: number, at: Breaks): number[][] {
    const room = this.room.w / scale - this.heads.w;
    const t = this.titled(this.titles.columns?.c1, this.titles.columns?.c2, this.grid.x, room);
    if (!t) delete this.titles.columns;
    return cut(this.grid.x, g.c1, g.c2, room, at, t);
  }
  private rowsOf(g: Range, scale: number, at: Breaks): number[][] {
    const room = this.room.h / scale - this.heads.h;
    const t = this.titled(this.titles.rows?.r1, this.titles.rows?.r2, this.grid.y, room);
    if (!t) delete this.titles.rows;
    return cut(this.grid.y, g.r1, g.r2, room, at, t);
  }
}

function widestOf(edges: Float64Array, from: number, to: number): number {
  let most = 0;
  for (let i = from; i <= to; i++) most = Math.max(most, edges[i + 1] - edges[i]);
  return most;
}

export function readSetup(root: El, letter: boolean): Setup {
  const [ps, pm, po] = [root.at("pageSetup"), root.at("pageMargins"), root.at("printOptions")];
  const [w, h] = PAPERS[ps?.num("paperSize") ?? 0] ?? (letter ? PAPERS[1] : PAPERS[9]);
  const flat = ps?.str("orientation") === "landscape";
  const margin = (name: string, fallback: number, most: number) => Math.min(most, Math.max(0, pm?.num(name) ?? fallback) * 72);
  const [width, height] = flat ? [Math.max(w, h), Math.min(w, h)] : [w, h];
  return {
    width, height,
    left: margin("left", 0.7, width * 0.4), right: margin("right", 0.7, width * 0.4), top: margin("top", 0.75, height * 0.4), bottom: margin("bottom", 0.75, height * 0.4),
    header: margin("header", 0.3, height * 0.4), footer: margin("footer", 0.3, height * 0.4),
    scale: 1, centred: { across: po?.bool("horizontalCentered") ?? false, down: po?.bool("verticalCentered") ?? false }, grid: po?.bool("gridLines") ?? false, heads: po?.bool("headings") ?? false,
    down: ps?.str("pageOrder") !== "overThenDown", first: ps?.bool("useFirstPageNumber") ? ps.num("firstPageNumber") : undefined, shrunk: false,
  };
}

/** The ranges of a defined name ("'My sheet'!$A$1:$C$9,..."); undefined when it is worked out by a formula. */
export function namedRanges(formula: string): Range[] | undefined {
  const out: Range[] = [];
  for (const part of formula.match(/(?:'(?:[^']|'')*'|[^,'])+/g) ?? []) {
    const g = readRange(part.slice(part.lastIndexOf("!") + 1));
    if (!g) return undefined;
    out.push(g);
  }
  return out.length > 0 ? out : undefined;
}
/** Print titles: whole rows, whole columns, or both. */
export function readTitles(formula: string | undefined): Titles {
  const out: Titles = {};
  for (const g of (formula && namedRanges(formula)) || []) {
    if (g.c1 === 0 && g.c2 === MAX_COLUMN) out.rows = g;
    else if (g.r1 === 0 && g.r2 === MAX_ROW) out.columns = g;
  }
  return out;
}
