import type { Paint } from "../pptx/canvas";
import { BLACK, fromHsl, hex, mix, toHsl, WHITE, type Colour } from "../pptx/colour";
import type { Theme } from "../pptx/theme";
import type { El } from "../pptx/xml";
import { builtInFormat } from "./format";

export interface Font {
  name: string;
  size: number;
  bold: boolean;
  italic: boolean;
  underline?: "single" | "double";
  strike: boolean;
  /** Left out when automatic. */
  colour?: Colour;
  vertical?: "superscript" | "subscript";
}
export interface Line {
  style: string;
  /** In points. */
  width: number;
  colour: Colour;
}
export type Side = "left" | "right" | "top" | "bottom";
export interface Borders {
  left?: Line;
  right?: Line;
  top?: Line;
  bottom?: Line;
  up?: Line;
  down?: Line;
  /** Between the cells of a styled range. */
  vertical?: Line;
  horizontal?: Line;
}
export interface Align {
  h: string;
  v: string;
  wrap: boolean;
  shrink: boolean;
  indent: number;
  /** Degrees up (below 0: down); 255 for letters on top of each other. */
  turn: number;
  rtl?: boolean;
}
export interface Style {
  font: Font;
  fill?: Paint;
  borders: Borders;
  align: Align;
  format: string;
}
/** A style that says only what it changes. */
export interface Partial {
  font?: globalThis.Partial<Font>;
  fill?: Paint | null;
  borders?: Borders;
  format?: string;
}
/** The parts of a table style, by the names the file gives them. */
export type TableStyle = Map<string, Partial>;

const INDEXED =
  "000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333".split(" ");
const THEME = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
const WIDTHS: Record<string, number> = { hair: 0.25, thin: 0.6, medium: 1.3, thick: 2, double: 0.5, dotted: 0.6, dashed: 0.6, dashDot: 0.6, dashDotDot: 0.6, mediumDashed: 1.3, mediumDashDot: 1.3, mediumDashDotDot: 1.3, slantDashDot: 1.3 };
/** The names our border drawing knows. */
const LINES: Record<string, string> = { hair: "dotted", dotted: "dotted", double: "double", dashed: "dashSmallGap", mediumDashed: "dashed", dashDot: "dotDash", mediumDashDot: "dotDash", slantDashDot: "dotDash", dashDotDot: "dotDotDash", mediumDashDotDot: "dotDotDash" };
/** Share of the pattern's own colour in the patterns a fill may have. */
const PATTERNS: Record<string, number> = { darkGray: 0.75, mediumGray: 0.5, lightGray: 0.25, gray125: 0.125, gray0625: 0.0625, darkHorizontal: 0.5, darkVertical: 0.5, darkDown: 0.5, darkUp: 0.5, darkGrid: 0.6, darkTrellis: 0.7, lightHorizontal: 0.25, lightVertical: 0.25, lightDown: 0.25, lightUp: 0.25, lightGrid: 0.4, lightTrellis: 0.45 };

/** Lighter (`t` over 0) or darker, as a spreadsheet's tints. */
export function tint(c: Colour, t: number): Colour {
  if (!t) return c;
  const [h, s, l] = toHsl(c);
  return fromHsl(h, s, Math.min(1, Math.max(0, t < 0 ? l * (1 + t) : l * (1 - t) + t)), c.a);
}

const solid = (colour: Colour): Paint => ({ kind: "solid", colour });
const on = (el: El | undefined) => (el ? (el.bool("val") ?? true) : undefined);

export class Styles {
  private readonly palette: Colour[];
  private readonly fonts: Font[];
  private readonly fills: (Paint | undefined)[];
  private readonly borders: Borders[];
  private readonly formats = new Map<number, string>();
  private readonly dxfs: El[];
  private readonly named = new Map<string, El>();
  private readonly read = new Map<number, Partial>();
  private readonly tables = new Map<string, TableStyle | undefined>();
  readonly cells: Style[];
  /** The font of cells that ask for nothing: column widths count its digits. */
  readonly base: Font;

  constructor(
    root: El | undefined,
    readonly theme: Theme,
  ) {
    const own = root?.at("colors", "indexedColors")?.all("rgbColor").map((c) => c.str("rgb")?.slice(-6));
    this.palette = INDEXED.map((c, i) => hex(own?.[i]) ?? hex(c)!);
    for (const f of root?.at("numFmts")?.all("numFmt") ?? []) this.formats.set(f.num("numFmtId") ?? -1, f.str("formatCode") ?? "General");
    const plain: Font = { name: "Calibri", size: 11, bold: false, italic: false, strike: false };
    this.fonts = (root?.at("fonts")?.all("font") ?? []).map((f) => ({ ...plain, ...this.font(f) }));
    if (this.fonts.length === 0) this.fonts.push(plain);
    this.fills = (root?.at("fills")?.all("fill") ?? []).map((f) => this.fill(f, false) ?? undefined);
    this.borders = (root?.at("borders")?.all("border") ?? []).map((b) => this.border(b));
    this.dxfs = root?.at("dxfs")?.all("dxf") ?? [];
    for (const t of root?.at("tableStyles")?.all("tableStyle") ?? []) this.named.set(t.str("name") ?? "", t);
    this.cells = (root?.at("cellXfs")?.all("xf") ?? []).map((xf) => this.cell(xf));
    if (this.cells.length === 0) this.cells.push(this.cell(undefined));
    this.base = this.fonts[root?.at("cellStyleXfs")?.all("xf")[0]?.num("fontId") ?? 0] ?? this.fonts[0];
  }

  colour(el: El | undefined): Colour | undefined {
    if (!el) return undefined;
    const [theme, indexed] = [el.num("theme"), el.num("indexed")];
    const c = theme !== undefined ? this.theme.colour(THEME[theme] ?? "dk1") : (hex(el.str("rgb")?.slice(-6)) ?? (indexed === undefined || indexed > 63 ? undefined : this.palette[indexed]));
    return c && tint(c, el.num("tint") ?? 0);
  }

  /** A colour a number format names. */
  formatColour(name: string): Colour | undefined {
    const n = /(\d+)$/.exec(name);
    if (n) return this.palette[Number(n[1]) + 7];
    return hex({ black: "000000", blue: "0000FF", cyan: "00FFFF", green: "00FF00", magenta: "FF00FF", red: "FF0000", white: "FFFFFF", yellow: "FFFF00" }[name.toLowerCase()]);
  }

  font(el: El): globalThis.Partial<Font> {
    const out: globalThis.Partial<Font> = {};
    const name = el.any("name", "rFont")?.str("val");
    if (name) out.name = name;
    const size = el.at("sz")?.num("val");
    if (size) out.size = Math.min(409, Math.max(1, size));
    const [b, i, strike] = [on(el.at("b")), on(el.at("i")), on(el.at("strike"))];
    if (b !== undefined) out.bold = b;
    if (i !== undefined) out.italic = i;
    if (strike !== undefined) out.strike = strike;
    const u = el.at("u");
    if (u) out.underline = u.str("val") === "none" ? undefined : /^double/.test(u.str("val") ?? "") ? "double" : "single";
    const colour = this.colour(el.at("color"));
    if (colour) out.colour = colour;
    const vertical = el.at("vertAlign")?.str("val");
    if (vertical === "superscript" || vertical === "subscript") out.vertical = vertical;
    return out;
  }

  /** `changes`: the fill of a style that changes another, where a plain ground is the "back" colour. */
  private fill(el: El | undefined, changes: boolean): Paint | null | undefined {
    const pattern = el?.at("patternFill");
    if (pattern) {
      const type = pattern.str("patternType") ?? (changes ? "solid" : "none");
      if (type === "none") return changes ? null : undefined;
      const [front, back] = [this.colour(pattern.at("fgColor")), this.colour(pattern.at("bgColor"))];
      if (type === "solid") {
        const c = changes ? (back ?? front) : (front ?? BLACK);
        return c && solid(c);
      }
      return solid(mix(back ?? WHITE, front ?? BLACK, PATTERNS[type] ?? 0.5));
    }
    const gradient = el?.at("gradientFill");
    const stops = (gradient?.all("stop") ?? []).map((s) => ({ at: s.num("position") ?? 0, colour: this.colour(s.at("color")) ?? WHITE })).sort((a, b) => a.at - b.at);
    if (!gradient || stops.length === 0) return undefined;
    if (gradient.str("type") === "path") return { kind: "gradient", stops, centre: [gradient.num("left") ?? 0.5, gradient.num("top") ?? 0.5] };
    return { kind: "gradient", stops, angle: gradient.num("degree") ?? 0 };
  }

  private border(el: El | undefined): Borders {
    const out: Borders = {};
    const line = (b: El | undefined): Line | undefined => {
      const style = b?.str("style");
      if (!style || style === "none") return undefined;
      return { style: LINES[style] ?? "single", width: WIDTHS[style] ?? 0.6, colour: this.colour(b?.at("color")) ?? BLACK };
    };
    const put = (key: keyof Borders, l: Line | undefined) => l && (out[key] = l);
    put("left", line(el?.any("left", "start")));
    put("right", line(el?.any("right", "end")));
    put("top", line(el?.at("top")));
    put("bottom", line(el?.at("bottom")));
    put("vertical", line(el?.at("vertical")));
    put("horizontal", line(el?.at("horizontal")));
    if (el?.bool("diagonalUp")) put("up", line(el.at("diagonal")));
    if (el?.bool("diagonalDown")) put("down", line(el.at("diagonal")));
    return out;
  }

  private cell(xf: El | undefined): Style {
    const a = xf?.at("alignment");
    const id = xf?.num("numFmtId") ?? 0;
    const turn = a?.num("textRotation") ?? 0;
    const order = a?.num("readingOrder");
    return {
      font: this.fonts[xf?.num("fontId") ?? 0] ?? this.fonts[0],
      fill: this.fills[xf?.num("fillId") ?? 0],
      borders: this.borders[xf?.num("borderId") ?? 0] ?? {},
      format: this.formats.get(id) ?? builtInFormat(id),
      align: {
        h: a?.str("horizontal") ?? "general", v: a?.str("vertical") ?? "bottom", wrap: a?.bool("wrapText") ?? false, shrink: a?.bool("shrinkToFit") ?? false,
        indent: Math.max(0, Math.min(250, a?.num("indent") ?? 0)), turn: turn === 255 ? 255 : turn > 90 ? 90 - Math.min(180, turn) : Math.max(0, turn), ...(order ? { rtl: order === 2 } : {}),
      },
    };
  }

  /** One of the styles that only change something, for conditions and tables. */
  change(index: number | undefined): Partial | undefined {
    const el = index === undefined ? undefined : this.dxfs[index];
    if (!el || index === undefined) return undefined;
    let out = this.read.get(index);
    if (!out) this.read.set(index, (out = this.partial(el)));
    return out;
  }
  /** The changes a `dxf` element lists. */
  partial(el: El): Partial {
    const [font, fill, border, format] = [el.at("font"), el.at("fill"), el.at("border"), el.at("numFmt")?.str("formatCode")];
    return { ...(font ? { font: this.font(font) } : {}), ...(fill ? { fill: this.fill(fill, true) } : {}), ...(border ? { borders: this.border(border) } : {}), ...(format ? { format } : {}) };
  }

  table(name: string | undefined): TableStyle | undefined {
    if (!name) return undefined;
    if (!this.tables.has(name)) {
      const own = this.named.get(name);
      const parts = own?.all("tableStyleElement").flatMap((e): [string, Partial][] => {
        const change = this.change(e.num("dxfId"));
        return change ? [[e.str("type") ?? "", change]] : [];
      });
      this.tables.set(name, parts ? new Map(parts) : builtInTable(name, this.theme));
    }
    return this.tables.get(name);
  }
}

/** The table styles every spreadsheet program has, which files only name. */
function builtInTable(name: string, theme: Theme): TableStyle | undefined {
  const m = /^(TableStyle|PivotStyle)(Light|Medium|Dark)(\d+)$/.exec(name);
  if (!m) return undefined;
  const n = Number(m[3]);
  const text = theme.colour("dk1") ?? BLACK;
  const paper = theme.colour("lt1") ?? WHITE;
  const accent = (i: number) => (i === 0 ? text : (theme.colour(`accent${i}`) ?? text));
  const c = accent((n - 1) % 7);
  const plain = (n - 1) % 7 === 0;
  const light = (by: number) => (plain ? tint(paper, by === 0.8 ? -0.15 : by === 0.6 ? -0.35 : -0.5) : tint(c, by));
  const line = (colour: Colour, style = "thin"): Line => ({ style: LINES[style] ?? "single", width: WIDTHS[style], colour });
  const frame = (l: Line): Borders => ({ left: l, right: l, top: l, bottom: l });
  const bold = { bold: true };
  const parts: [string, Partial][] = [];
  const put = (part: string, p: Partial) => parts.push([part, p]);
  if (m[1] === "PivotStyle") {
    const a = accent(m[2] === "Light" && n >= 15 && n <= 21 ? n - 15 : (n - 1) % 7);
    const ground = solid(a === text ? tint(paper, -0.15) : tint(a, 0.8));
    const edge = line(a === text ? text : tint(a, 0.4));
    put("headerRow", { font: bold, fill: ground, borders: { bottom: edge } });
    put("totalRow", { font: bold, fill: ground, borders: { top: edge } });
    return new Map(parts);
  }
  const reversed = { bold: true, colour: paper };
  if (m[2] === "Light") {
    if (n <= 7) {
      const l = line(c);
      put("wholeTable", { font: plain ? {} : { colour: tint(c, -0.25) }, borders: { top: l, bottom: l } });
      put("headerRow", { font: bold, borders: { bottom: l } });
      put("totalRow", { font: bold, borders: { top: l } });
      put("firstRowStripe", { fill: solid(light(0.8)) });
      put("firstColumnStripe", { fill: solid(light(0.8)) });
    } else if (n <= 14) {
      const l = line(c);
      put("wholeTable", { borders: frame(l) });
      put("headerRow", { font: reversed, fill: solid(c) });
      put("totalRow", { font: bold, borders: { top: line(c, "double") } });
      put("firstRowStripe", { borders: { top: l, bottom: l } });
      put("firstColumnStripe", { borders: { left: l, right: l } });
    } else {
      const l = line(c);
      put("wholeTable", { borders: { ...frame(l), vertical: l, horizontal: l } });
      put("headerRow", { font: bold, borders: { bottom: line(c, "medium") } });
      put("totalRow", { font: bold, borders: { top: line(c, "double") } });
      put("firstRowStripe", { fill: solid(light(0.8)) });
      put("firstColumnStripe", { fill: solid(light(0.8)) });
    }
    put("firstColumn", { font: bold });
    put("lastColumn", { font: bold });
  } else if (m[2] === "Medium") {
    if (n <= 7) {
      const l = line(plain ? text : tint(c, 0.4));
      put("wholeTable", { borders: { ...frame(l), horizontal: l } });
      put("headerRow", { font: reversed, fill: solid(c) });
      put("totalRow", { font: bold, borders: { top: line(plain ? text : c, "double") } });
      put("firstRowStripe", { fill: solid(light(0.8)) });
      put("firstColumnStripe", { fill: solid(light(0.8)) });
      put("firstColumn", { font: bold });
      put("lastColumn", { font: bold });
    } else if (n <= 14) {
      const l = line(paper);
      const thick = line(paper, "thick");
      put("wholeTable", { fill: solid(light(0.8)), borders: { ...frame(l), vertical: l, horizontal: l } });
      put("headerRow", { font: reversed, fill: solid(c), borders: { bottom: thick } });
      put("totalRow", { font: reversed, fill: solid(c), borders: { top: thick } });
      put("firstColumn", { font: reversed, fill: solid(c) });
      put("lastColumn", { font: reversed, fill: solid(c) });
      put("firstRowStripe", { fill: solid(light(0.6)) });
      put("firstColumnStripe", { fill: solid(light(0.6)) });
    } else if (n <= 21) {
      const l = line(text, "medium");
      put("wholeTable", { borders: { top: l, bottom: l } });
      put("headerRow", { font: reversed, fill: solid(c), borders: { bottom: l } });
      put("totalRow", { borders: { top: line(text, "double") } });
      put("firstColumn", { font: reversed, fill: solid(c) });
      put("lastColumn", { font: reversed, fill: solid(c) });
      put("firstRowStripe", { fill: solid(tint(paper, -0.15)) });
      put("firstColumnStripe", { fill: solid(tint(paper, -0.15)) });
    } else {
      const l = line(plain ? text : tint(c, 0.4));
      put("wholeTable", { fill: solid(light(0.8)), borders: { ...frame(l), vertical: l, horizontal: l } });
      put("headerRow", { font: bold });
      put("totalRow", { font: bold, borders: { top: line(text, "medium") } });
      put("firstColumn", { font: bold });
      put("lastColumn", { font: bold });
      put("firstRowStripe", { fill: solid(light(0.6)) });
      put("firstColumnStripe", { fill: solid(light(0.6)) });
    }
  } else if (n <= 7) {
    const ground = plain ? tint(text, 0.45) : c;
    const deep = solid(plain ? tint(text, 0.25) : tint(c, -0.25));
    put("wholeTable", { font: { colour: paper }, fill: solid(ground) });
    put("headerRow", { font: reversed, fill: solid(text), borders: { bottom: line(paper, "medium") } });
    put("totalRow", { font: reversed, fill: solid(plain ? tint(text, 0.15) : tint(c, -0.5)), borders: { top: line(paper, "medium") } });
    for (const part of ["firstColumn", "lastColumn", "firstRowStripe", "firstColumnStripe"]) put(part, { fill: deep });
  } else {
    const [a, head] = n === 8 ? [text, text] : [accent((n - 9) * 2 + 1), accent((n - 9) * 2 + 2)];
    const by = (t: number) => solid(n === 8 ? tint(paper, t === 0.8 ? -0.15 : -0.35) : tint(a, t));
    put("wholeTable", { fill: by(0.8) });
    put("headerRow", { font: { colour: paper }, fill: solid(head) });
    put("totalRow", { font: bold, borders: { top: line(text, "double") } });
    put("firstRowStripe", { fill: by(0.6) });
    put("firstColumnStripe", { fill: by(0.6) });
  }
  return new Map(parts);
}
