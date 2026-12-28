import { BLACK, hex, mix, WHITE, type Colour } from "../pptx/colour";
import type { Theme } from "../pptx/theme";
import type { El } from "../pptx/xml";

/** A WordprocessingML attribute, with its usual prefix or without any. */
export const attr = (el: El | undefined, name = "val"): string | undefined => el?.str(`w:${name}`) ?? el?.str(name);

/** An on/off element: present without a value means on. */
export function flag(el: El | undefined): boolean | undefined {
  if (!el) return undefined;
  const v = attr(el);
  return v === undefined || !/^(0|false|off|none)$/i.test(v);
}

const UNITS: Record<string, number> = { pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pc: 12, pi: 12, px: 0.75 };

/** A length in points: `per` of its unit to the point, or a number with a unit of its own ("12pt"). */
export function length(raw: string | undefined, per: number): number | undefined {
  const m = /^\s*(-?[\d.]+(?:e-?\d+)?)\s*(pt|in|cm|mm|pc|pi|px)?\s*$/i.exec(raw ?? "");
  if (!m) return undefined;
  const v = Number(m[1]) * (m[2] ? UNITS[m[2].toLowerCase()] : 1 / per);
  return Number.isFinite(v) && Math.abs(v) < 1e6 ? v : undefined;
}
export const twips = (el: El | undefined, name = "val"): number | undefined => length(attr(el, name), 20);

export interface Border {
  style: string;
  /** Points. */
  width: number;
  /** Room between the line and what it surrounds. */
  space: number;
  colour: Colour;
}
/** null: explicitly none. */
export type Side = Border | null;
export type Sides = Partial<Record<"top" | "left" | "bottom" | "right" | "insideH" | "insideV" | "between" | "bar" | "tl2br" | "tr2bl", Side>>;

export interface TabStop {
  pos: number;
  kind: "left" | "center" | "right" | "decimal" | "bar" | "clear";
  leader?: string;
}

export interface RunProps {
  ascii?: string;
  eastAsia?: string;
  complex?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  caps?: boolean;
  smallCaps?: boolean;
  strike?: boolean;
  hidden?: boolean;
  rtl?: boolean;
  /** null: automatic, black or white against what is behind. */
  colour?: Colour | null;
  highlight?: Colour | null;
  shade?: Colour | null;
  underline?: { style: string; colour?: Colour } | null;
  vertical?: string;
  /** Raised by, in points. */
  rise?: number;
  spacing?: number;
  scale?: number;
  /** Smallest size whose letter pairs are drawn closer; never when missing. */
  kern?: number;
  ligatures?: boolean;
  lang?: string;
  border?: Side;
}

export interface ParaProps {
  align?: string;
  left?: number;
  right?: number;
  /** Of the first line from `left`; below 0 for a hanging indent. */
  first?: number;
  before?: number;
  after?: number;
  /** Spacing left to the program, as between HTML paragraphs. */
  beforeAuto?: boolean;
  afterAuto?: boolean;
  line?: number;
  /** `line` is a multiple ("auto"), a least height or an exact one, in points. */
  lineRule?: "auto" | "atLeast" | "exact";
  keepNext?: boolean;
  keepLines?: boolean;
  pageBreakBefore?: boolean;
  widow?: boolean;
  contextual?: boolean;
  tabs?: TabStop[];
  borders?: Sides;
  shade?: Colour | null;
  rtl?: boolean;
  outline?: number;
  numId?: string;
  level?: number;
  snap?: boolean;
  frame?: El;
}

const HIGHLIGHTS: Record<string, string> = {
  black: "000000", blue: "0000FF", cyan: "00FFFF", green: "00FF00", magenta: "FF00FF", red: "FF0000", yellow: "FFFF00", white: "FFFFFF", darkBlue: "000080", darkCyan: "008080",
  darkGreen: "008000", darkMagenta: "800080", darkRed: "800000", darkYellow: "808000", darkGray: "808080", lightGray: "C0C0C0",
};
const THEME_NAMES: Record<string, string> = { text1: "dk1", dark1: "dk1", background1: "lt1", light1: "lt1", text2: "dk2", dark2: "dk2", background2: "lt2", light2: "lt2", hyperlink: "hlink", followedHyperlink: "folHlink" };

export function themeColour(theme: Theme, name: string | undefined): Colour | undefined {
  return name === undefined || name === "none" ? undefined : theme.colour(THEME_NAMES[name] ?? name);
}

/** A colour attribute with its theme twin; null for "auto". The plain value is the one the program worked out. */
function colourOf(el: El, theme: Theme, value: string, themed: string): Colour | null | undefined {
  const raw = attr(el, value);
  const direct = hex(raw?.replace(/^#/, ""));
  return direct ?? themeColour(theme, attr(el, themed)) ?? (raw === "auto" ? null : undefined);
}

/** A shading as one colour: null for none, undefined when nothing is said. */
export function readShade(el: El | undefined, theme: Theme): Colour | null | undefined {
  if (!el) return undefined;
  const pattern = attr(el) ?? "clear";
  if (pattern === "nil") return null;
  const fill = colourOf(el, theme, "fill", "themeFill") ?? null;
  if (pattern === "clear") return fill;
  const ink = colourOf(el, theme, "color", "themeColor") ?? BLACK;
  const pct = /^pct(\d+)$/.exec(pattern);
  return mix(fill ?? WHITE, ink, pattern === "solid" ? 1 : pct ? Number(pct[1]) / 100 : 0.35);
}

export function readBorder(el: El | undefined, theme: Theme): Side | undefined {
  if (!el) return undefined;
  const style = attr(el) ?? "single";
  if (style === "nil" || style === "none") return null;
  const eighths = Math.min(96, Math.max(0, Number(attr(el, "sz") ?? 4) || 0));
  return { style, width: Math.max(0.25, eighths / 8), space: Math.min(31, Math.max(0, Number(attr(el, "space") ?? 0) || 0)), colour: colourOf(el, theme, "color", "themeColor") ?? BLACK };
}

const SIDE_NAMES: Record<string, keyof Sides> = { start: "left", end: "right", left: "left", right: "right", top: "top", bottom: "bottom", insideH: "insideH", insideV: "insideV", between: "between", bar: "bar", tl2br: "tl2br", tr2bl: "tr2bl" };
export function readSides(el: El | undefined, theme: Theme): Sides | undefined {
  if (!el) return undefined;
  const out: Sides = {};
  for (const k of el.kids) {
    const name = Object.prototype.hasOwnProperty.call(SIDE_NAMES, k.name) ? SIDE_NAMES[k.name] : undefined;
    if (name) out[name] = readBorder(k, theme);
  }
  return out;
}

const FONT_THEME: Record<string, (t: Theme) => string> = {
  majorAscii: (t) => t.major.latin, majorHAnsi: (t) => t.major.latin, minorAscii: (t) => t.minor.latin, minorHAnsi: (t) => t.minor.latin,
  majorEastAsia: (t) => t.major.ea, minorEastAsia: (t) => t.minor.ea, majorBidi: (t) => t.major.cs, minorBidi: (t) => t.minor.cs,
};

/** Only the properties the element gives: spreading them over inherited ones overrides just those. */
export function readRun(rPr: El | undefined, theme: Theme): RunProps {
  const out: RunProps = {};
  if (!rPr) return out;
  const set = <K extends keyof RunProps>(key: K, value: RunProps[K] | undefined) => {
    if (value !== undefined) out[key] = value;
  };
  for (const el of rPr.kids) {
    switch (el.name) {
      case "rFonts": {
        const face = (plain: string, themed: string) => {
          const name = attr(el, themed);
          const from = name !== undefined && Object.prototype.hasOwnProperty.call(FONT_THEME, name) ? FONT_THEME[name](theme) : "";
          return from || attr(el, plain) || undefined;
        };
        set("ascii", face("ascii", "asciiTheme") ?? face("hAnsi", "hAnsiTheme"));
        set("eastAsia", face("eastAsia", "eastAsiaTheme"));
        set("complex", face("cs", "cstheme"));
        break;
      }
      case "sz": set("size", length(attr(el), 2)); break;
      case "b": set("bold", flag(el)); break;
      case "i": set("italic", flag(el)); break;
      case "caps": set("caps", flag(el)); break;
      case "smallCaps": set("smallCaps", flag(el)); break;
      case "strike": case "dstrike": if (flag(el) || out.strike === undefined) set("strike", flag(el)); break;
      case "vanish": set("hidden", flag(el)); break;
      case "rtl": set("rtl", flag(el)); break;
      case "color": set("colour", colourOf(el, theme, "val", "themeColor")); break;
      case "highlight": set("highlight", hex(HIGHLIGHTS[attr(el) ?? ""]) ?? null); break;
      case "shd": set("shade", readShade(el, theme)); break;
      case "u": {
        const style = attr(el) ?? "single";
        set("underline", style === "none" ? null : { style, colour: colourOf(el, theme, "color", "themeColor") ?? undefined });
        break;
      }
      case "vertAlign": set("vertical", attr(el)); break;
      case "position": set("rise", length(attr(el), 2)); break;
      case "spacing": set("spacing", twips(el)); break;
      case "w": {
        const v = Number((attr(el) ?? "100").replace("%", "")) / 100;
        set("scale", v >= 0.01 && v <= 6 ? v : 1);
        break;
      }
      case "kern": set("kern", length(attr(el), 2) || Infinity); break;
      case "ligatures": set("ligatures", !/^none$/.test(el.str("w14:val") ?? "none")); break;
      case "lang": set("lang", attr(el) ?? attr(el, "eastAsia")); break;
      case "bdr": set("border", readBorder(el, theme)); break;
    }
  }
  return out;
}

export function readPara(pPr: El | undefined, theme: Theme): ParaProps {
  const out: ParaProps = {};
  if (!pPr) return out;
  const set = <K extends keyof ParaProps>(key: K, value: ParaProps[K] | undefined) => {
    if (value !== undefined) out[key] = value;
  };
  for (const el of pPr.kids) {
    switch (el.name) {
      case "jc": set("align", attr(el)); break;
      case "ind": {
        set("left", twips(el, "left") ?? twips(el, "start"));
        set("right", twips(el, "right") ?? twips(el, "end"));
        const hanging = twips(el, "hanging");
        set("first", hanging ? -hanging : (twips(el, "firstLine") ?? (hanging === 0 ? 0 : undefined)));
        break;
      }
      case "spacing": {
        set("before", twips(el, "before"));
        set("after", twips(el, "after"));
        const auto = (n: string) => (attr(el, n) === undefined ? undefined : /^(1|true|on)$/.test(attr(el, n)!));
        set("beforeAuto", auto("beforeAutospacing"));
        set("afterAuto", auto("afterAutospacing"));
        const rule = attr(el, "lineRule");
        const kind = rule === "exact" || rule === "atLeast" ? rule : "auto";
        const line = kind === "auto" ? length(attr(el, "line"), 240) : twips(el, "line");
        if (line !== undefined) {
          out.line = Math.abs(line);
          out.lineRule = kind;
        }
        break;
      }
      case "keepNext": set("keepNext", flag(el)); break;
      case "keepLines": set("keepLines", flag(el)); break;
      case "pageBreakBefore": set("pageBreakBefore", flag(el)); break;
      case "widowControl": set("widow", flag(el)); break;
      case "contextualSpacing": set("contextual", flag(el)); break;
      case "bidi": set("rtl", flag(el)); break;
      case "snapToGrid": set("snap", flag(el)); break;
      case "outlineLvl": set("outline", Number(attr(el)) || 0); break;
      case "pBdr": set("borders", readSides(el, theme)); break;
      case "shd": set("shade", readShade(el, theme)); break;
      case "framePr": set("frame", el); break;
      case "numPr": {
        set("numId", attr(el.at("numId")));
        const level = Number(attr(el.at("ilvl")));
        if (el.at("ilvl")) set("level", Math.min(8, Math.max(0, level || 0)));
        break;
      }
      case "tabs":
        out.tabs = el.all("tab").flatMap((t): TabStop[] => {
          const pos = twips(t, "pos");
          const kind = attr(t) ?? "left";
          const known = { start: "left", left: "left", num: "left", center: "center", right: "right", end: "right", decimal: "decimal", bar: "bar", clear: "clear" }[kind] as TabStop["kind"] | undefined;
          return pos === undefined ? [] : [{ pos, kind: known ?? "left", leader: attr(t, "leader") }];
        });
        break;
    }
  }
  return out;
}

/** `own` over `base`: tab stops add up (a "clear" one removes its twin), borders go side by side. */
export function overPara(base: ParaProps, own: ParaProps): ParaProps {
  const out = { ...base, ...own };
  if (base.tabs && own.tabs) {
    const same = (a: TabStop, b: TabStop) => Math.abs(a.pos - b.pos) < 0.5;
    out.tabs = [...base.tabs.filter((t) => !own.tabs!.some((o) => same(o, t))), ...own.tabs];
  }
  if (base.borders && own.borders) out.borders = { ...base.borders, ...own.borders };
  // An explicit distance ends the automatic one it inherits.
  if (own.before !== undefined && own.beforeAuto === undefined && base.beforeAuto) out.beforeAuto = base.beforeAuto;
  return out;
}
