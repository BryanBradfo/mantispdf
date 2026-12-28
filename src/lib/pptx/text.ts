import type { Canvas, Box } from "./canvas";
import { flatColour } from "./canvas";
import { BLACK, readColour, type Colour } from "./colour";
import { fromSymbolFont, type FontBook, type FontPiece } from "./fonts";
import { chain, multiply, rotate, translate, type Matrix } from "./matrix";
import { fillElement, readFill, type PaintContext } from "./paint";
import { Path } from "./path";
import type { El } from "./xml";

const EMU = 12_700;

/** What text takes from its surroundings when nothing in it says otherwise. */
export interface TextBase {
  colour?: Colour;
  bold?: boolean;
  italic?: boolean;
  /** Typeface name or theme reference. */
  font?: string;
}

export interface TextContext {
  paint: PaintContext;
  fonts: FontBook;
  /** List styles (`lstStyle`, `titleStyle`...), the most specific first; those from `baseAt` on give way to `base`. */
  styles: (El | undefined)[];
  baseAt: number;
  base: TextBase;
  /** Slide number for its field. */
  slideNumber: number;
  link(id: string | undefined, action: string | undefined): { url: string } | { page: number } | undefined;
  linkColour?: Colour;
}

type Target = { url: string } | { page: number };

interface Span {
  piece: FontPiece;
  size: number;
  spacing: number;
  rise: number;
  colour: Colour;
  /** The colour the text would have if it were no link: its bullet's. */
  plain: Colour;
  highlight?: Colour;
  underline?: { double: boolean; colour: Colour };
  strike: boolean;
  link?: Target;
}

interface Paragraph {
  spans: Span[];
  /** Size the paragraph counts with for spacing. */
  size: number;
  empty: boolean;
  align: string;
  rtl: boolean;
  left: number;
  right: number;
  indent: number;
  before: Spacing;
  after: Spacing;
  line: Spacing;
  tabs: number[];
  defaultTab: number;
  bullet?: Bullet;
}
type Spacing = { pct: number } | { pts: number };
type Bullet = { spans: Span[] } | { glyph: Path; width: number; size: number; colour: Colour };

interface PlacedLine {
  id: number;
  index: number;
  x: number;
  y: number;
  ascent: number;
  descent: number;
  runs: { span: number; x: number; width: number }[];
  spans: Span[];
}
interface PlacedGlyph {
  glyph: Path;
  x: number;
  y: number;
  size: number;
  colour: Colour;
}
export interface Flow {
  lines: PlacedLine[];
  glyphs: PlacedGlyph[];
  height: number;
  width: number;
}

const level = (style: El | undefined, n: number): El | undefined => style?.at(`lvl${n + 1}pPr`);

/** The first value a list of holders gives. */
function first<T>(list: (El | undefined)[], get: (el: El) => T | undefined): T | undefined {
  for (const el of list) {
    const v = el && get(el);
    if (v !== undefined) return v;
  }
  return undefined;
}

function spacing(list: (El | undefined)[], name: string, fallback: Spacing): Spacing {
  const el = first(list, (l) => l.at(name));
  const pct = el?.at("spcPct")?.pct("val");
  if (pct !== undefined) return { pct };
  const pts = el?.at("spcPts")?.num("val");
  return pts !== undefined ? { pts: pts / 100 } : fallback;
}

const ROMAN: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];

/** The label of the `n`th item (from 1) of an automatic numbering. */
export function autoNumber(type: string, n: number): string {
  n = Math.max(1, Math.trunc(n) || 1);
  const style = /^(arabic|alphaLc|alphaUc|romanLc|romanUc)/.exec(type)?.[1] ?? "arabic";
  let label = String(n);
  if (style.startsWith("alpha")) label = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.min(20, Math.floor((n - 1) / 26) + 1));
  else if (style.startsWith("roman")) {
    label = "";
    let rest = Math.min(n, 3999);
    for (const [v, r] of ROMAN) for (; rest >= v; rest -= v) label += r;
  }
  if (style.endsWith("Uc")) label = label.toUpperCase();
  if (type.endsWith("ParenBoth")) return `(${label})`;
  if (type.endsWith("ParenR")) return `${label})`;
  if (type.endsWith("Plain")) return label;
  return type.endsWith("Minus") ? `${label} -` : `${label}.`;
}

/** Bullets our light fonts lack, drawn in a unit em (y down from the baseline): outline and advance. */
const GLYPHS: Record<string, () => Path> = {
  "✓": () => new Path().polygon(0.08, -0.32, 0.17, -0.41, 0.31, -0.24, 0.68, -0.7, 0.78, -0.62, 0.32, -0.04),
  "✔": () => new Path().polygon(0.06, -0.32, 0.18, -0.44, 0.31, -0.27, 0.68, -0.72, 0.8, -0.61, 0.32, -0.02),
  "✗": () => new Path().polygon(0.1, -0.58, 0.19, -0.67, 0.4, -0.45, 0.61, -0.67, 0.7, -0.58, 0.49, -0.36, 0.7, -0.14, 0.61, -0.05, 0.4, -0.27, 0.19, -0.05, 0.1, -0.14, 0.31, -0.36),
  "➢": () => new Path().polygon(0.06, -0.66, 0.8, -0.34, 0.06, -0.02, 0.24, -0.34).polygon(0.2, -0.53, 0.29, -0.37, 0.58, -0.37),
  "➔": () => new Path().polygon(0.05, -0.42, 0.5, -0.42, 0.5, -0.6, 0.82, -0.34, 0.5, -0.08, 0.5, -0.26, 0.05, -0.26),
  "◆": () => new Path().polygon(0.08, -0.34, 0.38, -0.64, 0.68, -0.34, 0.38, -0.04),
  "❖": () => {
    const p = new Path();
    for (const [x, y] of [[0, -0.21], [0.21, 0], [0, 0.21], [-0.21, 0]]) p.polygon(0.4 + x - 0.17, -0.34 + y, 0.4 + x, -0.51 + y, 0.4 + x + 0.17, -0.34 + y, 0.4 + x, -0.17 + y);
    return p;
  },
  "★": () => new Path().polygon(...Array.from({ length: 10 }, (_, i) => [0.4 + (i % 2 ? 0.15 : 0.38) * Math.sin((i * Math.PI) / 5), -0.34 - (i % 2 ? 0.15 : 0.38) * Math.cos((i * Math.PI) / 5)]).flat()),
  "☐": () => new Path().rect(0.08, -0.66, 0.62, 0.62).rect(0.13, -0.61, 0.52, 0.52),
  "■": () => new Path().rect(0.06, -0.58, 0.52, 0.52),
};
const SAME_GLYPH: Record<string, string> = { "✘": "✗", "➤": "➢", "➜": "➔", "☑": "✓", "☒": "✗", "✕": "✗", "✖": "✗", "✅": "✔", "◼": "■" };

class Reader {
  constructor(private readonly ctx: TextContext) {}

  /** Run properties from the most specific holder of each, then the base. */
  private async span(rPr: El | undefined, levels: (El | undefined)[], text: string, font?: string): Promise<Span[]> {
    const { ctx } = this;
    const styles = levels.map((l) => l?.at("defRPr"));
    const own = [rPr, ...styles.slice(0, ctx.baseAt)];
    const rest = styles.slice(ctx.baseAt);
    const all = [...own, ...rest];
    const pick = <T>(get: (el: El) => T | undefined, base?: T): T | undefined => first(own, get) ?? base ?? first(rest, get);
    const face = (tag: string) => (el: El) => el.at(tag)?.str("typeface") || undefined;
    const theme = ctx.paint.theme;
    const latin = font || theme.font(pick(face("latin"), ctx.base.font) ?? "+mn-lt");
    const symbol = first([rPr], face("sym"));

    let shown = text;
    const cap = first(all, (e) => e.str("cap"));
    if (cap === "all" || cap === "small") shown = shown.toUpperCase();
    shown = (symbol && /[\uf000-\uf0ff]/.test(shown) ? fromSymbolFont(shown, symbol) : null) ?? fromSymbolFont(shown, latin) ?? shown;

    const colourOf = async (el: El | undefined): Promise<Colour | undefined> => {
      if (el?.name === "noFill") return { ...BLACK, a: 0 };
      const paint = el && el.name !== "blipFill" ? await readFill(el, ctx.paint, { w: 1, h: 1 }) : undefined;
      return paint ? flatColour(paint) : undefined;
    };
    const linkEl = rPr?.at("hlinkClick");
    const link = linkEl && ctx.link(linkEl.str("r:id"), linkEl.str("action"));
    let colour = (await colourOf(first(own, fillElement))) ?? ctx.base.colour ?? (await colourOf(first(rest, fillElement))) ?? ctx.paint.scheme("tx1") ?? BLACK;
    const plain = colour;
    if (link && ctx.linkColour) colour = ctx.linkColour;

    const baseline = first(all, (e) => e.pct("baseline")) ?? 0;
    const full = (first(all, (e) => e.num("sz")) ?? 1800) / 100;
    const size = full * (baseline !== 0 ? 0.66 : 1) * (cap === "small" ? 0.8 : 1);
    const u = first(all, (e) => e.str("u"));
    const underlined = (u !== undefined && u !== "none") || link !== undefined;
    const strike = first(all, (e) => e.str("strike"));
    const pieces = await ctx.fonts.split(shown, {
      latin,
      eastAsian: theme.font(pick(face("ea")) ?? "+mn-ea"),
      complex: theme.font(pick(face("cs")) ?? "+mn-cs"),
      bold: pick((e) => e.bool("b"), ctx.base.bold) ?? false,
      italic: pick((e) => e.bool("i"), ctx.base.italic) ?? false,
      lang: first([rPr], (e) => e.str("altLang") ?? e.str("lang")),
    });
    return pieces.map((piece) => ({
      piece,
      size: Math.min(Math.max(size, 0.5), 4000),
      spacing: (first(all, (e) => e.num("spc")) ?? 0) / 100,
      rise: baseline * full,
      colour,
      plain,
      highlight: readColour(rPr?.at("highlight"), ctx.paint),
      underline: underlined ? { double: u === "dbl", colour } : undefined,
      strike: strike === "sngStrike" || strike === "dblStrike",
      link,
    }));
  }

  async paragraphs(body: El): Promise<Paragraph[]> {
    const { ctx } = this;
    const own = body.at("lstStyle");
    const counters: { type: string; count: number }[] = [];
    const out: Paragraph[] = [];
    for (const p of body.all("p")) {
      const pPr = p.at("pPr");
      const lvl = Math.min(8, Math.max(0, pPr?.num("lvl") ?? 0));
      // The body's own list style counts among the specific ones.
      // Keynote writes a paragraph's run properties in its own `defRPr`.
      const levels = [pPr?.at("defRPr") ? pPr : undefined, level(own, lvl), ...ctx.styles.map((s) => level(s, lvl))];
      const reader = new Reader({ ...ctx, baseAt: ctx.baseAt + 2 });
      const props = [pPr, ...levels];

      const spans: Span[] = [];
      for (const r of p.kids) {
        if (r.name === "r" || r.name === "fld") {
          let text = r.at("t")?.text ?? "";
          if (r.name === "fld" && r.str("type") === "slidenum") text = String(ctx.slideNumber);
          // A line separator typed in a run is a line break too.
          text = text.replace(/[\u000b\u2028]/g, "\n").replace(/\r/g, "");
          if (text) spans.push(...(await reader.span(r.at("rPr"), levels, text)));
        } else if (r.name === "br") spans.push(...(await reader.span(r.at("rPr"), levels, "\n")));
      }
      const empty = !spans.some((s) => s.piece.text !== "" && s.piece.text !== "\n");
      const end = p.at("endParaRPr");
      if (spans.length === 0) spans.push(...(await reader.span(end, levels, "")));
      // A final break leaves an empty line the size of the paragraph's end.
      else if (spans[spans.length - 1].piece.text.endsWith("\n")) spans.push(...(await reader.span(end ?? p.all("r").pop()?.at("rPr"), levels, "")));

      const emu = (name: string) => first(props, (e) => e.num(name));
      const paragraph: Paragraph = {
        spans,
        size: Math.max(...spans.map((s) => s.size)),
        empty,
        align: first(props, (e) => e.str("algn")) ?? "l",
        rtl: first(props, (e) => e.bool("rtl")) ?? false,
        left: (emu("marL") ?? 0) / EMU,
        right: (emu("marR") ?? 0) / EMU,
        indent: (emu("indent") ?? 0) / EMU,
        before: spacing(props, "spcBef", { pts: 0 }),
        after: spacing(props, "spcAft", { pts: 0 }),
        line: spacing(props, "lnSpc", { pct: 1 }),
        tabs: (first(props, (e) => e.at("tabLst"))?.all("tab") ?? []).flatMap((t) => [(t.num("pos") ?? 0) / EMU, t.str("algn") === "ctr" ? 1 : t.str("algn") === "r" ? 2 : 0]),
        defaultTab: Math.max(1, (emu("defTabSz") ?? 914_400) / EMU),
      };

      const bullet = first(props, (e) => e.any("buNone", "buChar", "buAutoNum", "buBlip"));
      counters.length = Math.min(counters.length, lvl + 1);
      if (!empty) {
        const numbered = bullet?.name === "buAutoNum" ? bullet : undefined;
        if (!numbered) counters.length = Math.min(counters.length, lvl);
        else {
          const type = `${numbered.str("type") ?? "arabicPeriod"}/${numbered.num("startAt") ?? 1}`;
          const current = counters[lvl];
          counters[lvl] = current?.type === type ? { type, count: current.count + 1 } : { type, count: numbered.num("startAt") ?? 1 };
        }
        if (bullet && bullet.name !== "buNone") paragraph.bullet = await reader.bullet(bullet, props, levels, spans[0], p, counters[lvl]?.count ?? 1);
      }
      out.push(paragraph);
    }
    return out;
  }

  private async bullet(el: El, props: (El | undefined)[], levels: (El | undefined)[], lead: Span, p: El, n: number): Promise<Bullet | undefined> {
    const { ctx } = this;
    const colourEl = first(props, (e) => e.any("buClr", "buClrTx"));
    const colour = (colourEl?.name === "buClr" ? readColour(colourEl, ctx.paint) : undefined) ?? lead.plain;
    const sizeEl = first(props, (e) => e.any("buSzPct", "buSzPts", "buSzTx"));
    const pct = sizeEl?.name === "buSzPct" ? (sizeEl.pct("val") ?? 1) : 1;
    const size = sizeEl?.name === "buSzPts" ? (sizeEl.num("val") ?? 1800) / 100 : lead.size * pct;
    const fontEl = first(props, (e) => e.any("buFont", "buFontTx"));
    const font = fontEl?.name === "buFont" ? ctx.paint.theme.font(fontEl.str("typeface") ?? "") : "";
    let text = el.name === "buAutoNum" ? autoNumber(el.str("type") ?? "arabicPeriod", n) : el.name === "buBlip" ? "•" : (el.str("char") ?? "•");
    if (!text) return undefined;
    text = fromSymbolFont(text, font) ?? (/^[\uf000-\uf0ff]$/.test(text) ? (fromSymbolFont(text, "Wingdings") ?? "•") : text);
    const key = SAME_GLYPH[text] ?? text;
    if (Object.prototype.hasOwnProperty.call(GLYPHS, key) && !ctx.fonts.covered(text, "Arial")) return { glyph: GLYPHS[key](), width: 0.8 * size, size, colour };
    // Numbers take the style of the text they count, characters their own font.
    const rPr = p.any("r", "fld")?.at("rPr");
    const spans = await this.span(rPr, levels, text, fromSymbolFont("a", font) === null ? font : "Arial");
    return { spans: spans.map((s) => ({ ...s, size, rise: 0, colour, underline: undefined, strike: false, highlight: undefined, link: undefined })) };
  }
}

/** Text ready to be laid out at any scale. */
export class TextBody {
  private constructor(private readonly paragraphs: Paragraph[]) {}

  static async read(body: El, ctx: TextContext): Promise<TextBody> {
    return new TextBody(await new Reader(ctx).paragraphs(body));
  }

  get blank(): boolean {
    return this.paragraphs.every((p) => p.empty);
  }

  /** Lines in columns of `width`; `limit` is the height of a column when there are several. */
  flow(canvas: Canvas, width: number, scale = 1, tighten = 0, columns = 1, gap = 0, limit = Infinity): Flow {
    const lines: PlacedLine[] = [];
    const glyphs: PlacedGlyph[] = [];
    const glyphSides = new Map<PlacedGlyph, number>();
    const endless = !Number.isFinite(width);
    const columnWidth = endless ? 0 : Math.max(0, (width - gap * (columns - 1)) / columns);
    const sides: number[] = [];
    let [column, y, tallest, widest] = [0, 0, 0, 0];
    this.paragraphs.forEach((p, i) => {
      const size = p.size * scale;
      const gapOf = (s: Spacing) => Math.max(0, "pct" in s ? s.pct * size * 1.2 : s.pts * (scale < 1 ? scale : 1)) * (1 - tighten);
      if (y > 0 || i > 0) y += gapOf(p.before);
      const [left, right] = p.rtl ? [p.right, p.left] : [p.left, p.right];
      // The first line starts at the indent, or past the bullet.
      let start = Math.max(0, p.left + p.indent);
      let bulletId = -1;
      let bulletWidth = 0;
      const bulletX = start;
      if (p.bullet) {
        if ("glyph" in p.bullet) bulletWidth = p.bullet.width * scale;
        else {
          const b = this.layout(canvas, p.bullet.spans, scale, Infinity, Infinity, 0, 0, p, false);
          bulletId = b.id;
          bulletWidth = b.lines[0]?.width ?? 0;
        }
        const past = bulletX + bulletWidth;
        start = past <= p.left + 0.5 ? p.left : past + size * 0.25;
      }
      const inner = endless ? Infinity : Math.max(0, columnWidth - left - right);
      const firstInner = endless ? Infinity : Math.max(0, columnWidth - start - (p.rtl ? left : right));
      const laid = this.layout(canvas, p.spans, scale, firstInner, inner, start, p.left, p, p.align === "just" || p.align === "dist");
      const lean = p.align === "ctr" ? 0.5 : p.align === "r" || ((p.align === "just" || p.align === "dist") && p.rtl) ? 1 : 0;
      laid.lines.forEach((line, index) => {
        const natural = line.ascent + line.descent;
        let [ascent, height] = [line.ascent, natural];
        const pct = "pct" in p.line ? Math.max(0.1, p.line.pct - (p.line.pct > tighten + 0.1 ? tighten : 0)) : 0;
        if ("pts" in p.line) {
          height = p.line.pts * scale;
          ascent = height * (line.ascent / natural);
        } else if (pct !== 1) {
          // Spacing opens or tightens above the line.
          ascent += natural * (pct - 1);
          height = natural * pct;
        }
        if (columns > 1 && y > 0 && y + height > limit + 0.5 && column < columns - 1) {
          tallest = Math.max(tallest, y);
          column++;
          y = 0;
        }
        const x0 = column * (columnWidth + gap);
        const offset = index === 0 ? start : p.left;
        const room = endless ? 0 : (index === 0 ? firstInner : inner) - line.width;
        const align = lean;
        const x = endless ? -line.width * align + (align === 0 ? offset : 0) : p.rtl ? x0 + left + room * align : x0 + offset + room * align;
        if (index === 0 && p.bullet) {
          // The bullet keeps its distance from the first line, wherever that is aligned.
          const bx = p.rtl ? x + line.width + (start - bulletX) - bulletWidth : x - (start - bulletX);
          if ("glyph" in p.bullet) glyphs.push({ glyph: p.bullet.glyph, x: bx, y: y + ascent, size: p.bullet.size * scale, colour: p.bullet.colour });
          else lines.push({ id: bulletId, index: 0, x: bx, y: y + ascent, ascent: 0, descent: 0, runs: [], spans: p.bullet.spans });
        }
        lines.push({ id: laid.id, index, x, y: y + ascent, ascent: line.ascent, descent: line.descent, runs: line.runs, spans: p.spans });
        widest = Math.max(widest, line.width + (endless ? offset : 0));
        y += height;
      });
      if (i < this.paragraphs.length - 1) y += gapOf(p.after);
      while (sides.length < lines.length) sides.push(lean);
      if (endless && glyphs.length > 0) glyphSides.set(glyphs[glyphs.length - 1], lean);
    });
    // Text that does not wrap is one block, placed by its first paragraph; the others keep their side of it.
    if (endless) {
      const start = sides[0] ?? 0;
      lines.forEach((l, i) => (l.x += widest * (sides[i] - start)));
      for (const [g, side] of glyphSides) g.x += widest * (side - start);
    }
    return { lines, glyphs, height: Math.max(tallest, y), width: widest };
  }

  private layout(canvas: Canvas, spans: Span[], scale: number, firstWidth: number, width: number, firstX: number, x: number, p: Paragraph, justify: boolean) {
    const wide = (w: number) => (Number.isFinite(w) ? w : 1e6);
    const out = canvas.writer.layout(
      spans.map((s) => s.piece.text),
      spans.map((s) => String(s.piece.font)),
      Float64Array.from(spans.flatMap((s) => [s.size * scale, s.spacing * scale, s.piece.stretch, s.rise * scale, (s.piece.fakeBold ? 1 : 0) + (s.piece.fakeItalic ? 2 : 0), ...(s.piece.box ?? [0, 0])])),
      Float64Array.from([wide(firstWidth), wide(width), firstX, x, p.defaultTab]),
      Float64Array.from(p.tabs),
      p.rtl ? 1 : 0,
      justify ? 0 : -1,
    );
    let i = 0;
    const next = () => out[i++];
    const id = next();
    const lines = Array.from({ length: next() }, () => {
      const [w, ascent, descent] = [next(), next(), next()];
      next();
      const runs = Array.from({ length: next() }, () => ({ span: next(), x: next(), width: next() }));
      return { width: w, ascent, descent, runs };
    });
    return { id, lines };
  }

  draw(canvas: Canvas, flow: Flow, m: Matrix): void {
    const bar = (x: number, y: number, w: number, h: number, colour: Colour) => canvas.fill(new Path().rect(x, y, w, h).segments, m, { kind: "solid", colour }, { x, y, w, h });
    for (const l of flow.lines) for (const r of l.runs) {
      const s = l.spans[r.span];
      if (s.highlight) bar(l.x + r.x, l.y - l.ascent, r.width, l.ascent + l.descent, s.highlight);
    }
    canvas.text(m, (line) => {
      for (const l of flow.lines) line(l.id, l.index, l.x, l.y, l.spans.map((s) => s.colour));
    });
    for (const g of flow.glyphs) canvas.fill(g.glyph.segments, chain(m, translate(g.x, g.y), [g.size, 0, 0, g.size, 0, 0]), { kind: "solid", colour: g.colour }, { x: 0, y: 0, w: 1, h: 1 });
    for (const l of flow.lines) for (const r of l.runs) {
      const s = l.spans[r.span];
      const size = (l.ascent + l.descent) / 1.2;
      const own = Math.min(size, s.size);
      const [x, y] = [l.x + r.x, l.y - s.rise];
      if (s.underline) {
        const t = Math.max(0.4, own * 0.05);
        bar(x, y + own * 0.1, r.width, t, s.underline.colour);
        if (s.underline.double) bar(x, y + own * 0.1 + 2 * t, r.width, t, s.underline.colour);
      }
      if (s.strike) bar(x, y - own * 0.28, r.width, Math.max(0.4, own * 0.05), s.colour);
      if (s.link) canvas.link(m, { x, y: l.y - l.ascent, w: r.width, h: l.ascent + l.descent }, s.link);
    }
  }
}

export interface BodyFrame {
  /** The text rectangle, in the shape's space, before the insets. */
  box: Box;
  /** From the shape's space to the slide, without mirroring. */
  m: Matrix;
}

/** Draws the text of a shape. `bodies` are its `bodyPr` and those it inherits, the most specific first. */
export async function drawBody(canvas: Canvas, body: El, bodies: (El | undefined)[], ctx: TextContext, frame: BodyFrame): Promise<void> {
  const text = await TextBody.read(body, ctx);
  if (text.blank) return;
  const attr = (n: string) => first(bodies, (b) => b.str(n));
  const inset = (n: string, fallback: number) => (first(bodies, (b) => b.num(n)) ?? fallback) / EMU;
  const [l, t, r, b] = [inset("lIns", 91_440), inset("tIns", 45_720), inset("rIns", 91_440), inset("bIns", 45_720)];
  let { x, y, w, h } = frame.box;
  // Insets larger than the shape leave its middle line, not a negative box.
  [x, w] = w > l + r ? [x + l, w - l - r] : [x + (w * l) / (l + r || 1), 0];
  [y, h] = h > t + b ? [y + t, h - t - b] : [y + (h * t) / (t + b || 1), 0];
  let m = frame.m;
  const spin = (first(bodies, (e) => e.num("rot")) ?? 0) / 60_000;
  if (spin) m = chain(m, translate(x + w / 2, y + h / 2), rotate(spin), translate(-x - w / 2, -y - h / 2));
  const vert = attr("vert") ?? "horz";
  if (vert !== "horz") {
    m = vert === "vert270" ? chain(m, translate(x, y + h), rotate(-90)) : chain(m, translate(x + w, y), rotate(90));
    [x, y, w, h] = [0, 0, h, w];
  }
  const wrap = attr("wrap") !== "none";
  const columns = Math.min(16, Math.max(1, first(bodies, (e) => e.num("numCol")) ?? 1));
  const gap = (first(bodies, (e) => e.num("spcCol")) ?? 0) / EMU;
  const fit = first(bodies, (e) => e.any("normAutofit", "noAutofit", "spAutoFit"));
  const shrinks = fit?.name === "normAutofit";
  const scale = (shrinks ? fit.pct("fontScale") : undefined) ?? 1;
  const tighten = (shrinks ? fit.pct("lnSpcReduction") : undefined) ?? 0;
  const lay = (step: number) => text.flow(canvas, wrap ? w : Infinity, scale * 0.96 ** step, step === 0 ? tighten : Math.min(Math.max(0.2, tighten), tighten + 0.02 * step), columns, gap, h);
  let flow = lay(0);
  // The saved scale was found with the original fonts: go on shrinking if ours need more room.
  if (shrinks && flow.height > h + 1 && h > 0 && scale > 0.25) {
    // The first of 24 steps down at which it fits.
    let [low, high] = [1, 24];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (lay(middle).height > h + 1) low = middle + 1;
      else high = middle;
    }
    flow = lay(low);
  }
  const anchor = attr("anchor") ?? "t";
  const top = anchor === "ctr" ? (h - flow.height) / 2 : anchor === "b" ? h - flow.height : 0;
  let left = 0;
  if (!wrap) {
    const align = first([body.at("p")?.at("pPr"), ...[body.at("lstStyle"), ...ctx.styles].map((s) => level(s, 0))], (e) => e.str("algn"));
    left = align === "ctr" ? w / 2 : align === "r" ? w : 0;
    if (first(bodies, (e) => e.bool("anchorCtr")) && left === 0) left = (w - flow.width) / 2;
  } else if (first(bodies, (e) => e.bool("anchorCtr")) && flow.width < w) {
    const shift = Math.min(...flow.lines.filter((q) => q.runs.length > 0).map((q) => q.x));
    left = (w - flow.width) / 2 - (Number.isFinite(shift) ? shift : 0);
  }
  text.draw(canvas, flow, multiply(m, translate(x + left, y + top)));
}
