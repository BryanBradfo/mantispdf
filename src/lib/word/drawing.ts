import type { Box as Area, Paint, Stroke } from "../pptx/canvas";
import type { Canvas } from "../pptx/canvas";
import { BLACK, hex, WHITE, type Colour } from "../pptx/colour";
import { chain, multiply, rotate, scale, translate, type Matrix } from "../pptx/matrix";
import { Path } from "../pptx/path";
import { PRESETS, type Shape } from "../pptx/presets";
import { SlideRenderer, type Deck, type Host } from "../pptx/render";
import { El } from "../pptx/xml";
import { drawStack, stack, type FlowEnv } from "./flow";
import type { Block } from "./model";
import { length } from "./props";
import { Reader, type Source } from "./reader";
import { phrase, type Anchor, type Box, type PageValues } from "./text";

const EMU = 12_700;
/** Side of the largest object: beyond it a page could not hold it anyway. */
const MAX_SIDE = 14_000;
const emu = (el: El | undefined, name: string) => (el?.num(name) ?? 0) / EMU;

interface TextBox {
  insets: [number, number, number, number];
  align: string;
  turn: 0 | 90 | -90;
  wrap: boolean;
  ink?: Colour;
}

/** Everything drawn in a document that is not text: DrawingML objects, and VML in older files. */
export class Drawings {
  private readonly blocks = new Map<El, Block[]>();
  private readonly renderers = new Map<string, SlideRenderer>();
  private readonly types = new Map<string, El>();
  private readonly paged = new Map<El, { page: boolean; pages: boolean }>();
  /** Page numbers for the text of the shape being drawn. */
  private values: PageValues;

  constructor(
    private readonly doc: Source,
    private readonly deck: Deck,
    private readonly env: FlowEnv,
    private readonly map: El | undefined,
  ) {
    this.values = env.values;
  }

  read(el: El, part: string): { box?: Box; anchors: Anchor[] } {
    this.prepare(el, part);
    const values = { ...this.env.values };
    const during = async (draw: () => Promise<void>) => {
      const before = this.values;
      this.values = values;
      try {
        await draw();
      } finally {
        this.values = before;
      }
    };
    if (el.name === "drawing") {
      const anchors: Anchor[] = [];
      let box: Box | undefined;
      for (const k of el.kids) {
        if (k.at("docPr")?.bool("hidden")) continue;
        if (k.name === "inline") box ??= this.inline(k, part, during);
        else if (k.name === "anchor") anchors.push(this.anchor(k, part, during));
      }
      return { box, anchors };
    }
    return this.vml(el, part, during);
  }

  /** Reads the text of the shapes in document order, once, so that lists go on in it as they should. */
  private prepare(el: El, part: string): void {
    let paged = this.paged.get(el);
    if (!paged) {
      paged = { page: false, pages: false };
      const visit = (e: El) => {
        for (const k of e.kids) {
          if (k.name === "shapetype") this.types.set(`#${k.str("id") ?? ""}`, k);
          if (k.name === "txbxContent" && !this.blocks.has(k)) this.blocks.set(k, new Reader(this.doc, part).read(k));
          const code = k.name === "instrText" ? k.text : k.name === "fldSimple" ? (k.str("w:instr") ?? "") : "";
          if (/\bPAGE\b/.test(code)) paged!.page = true;
          if (/\b(NUMPAGES|SECTIONPAGES|PAGEREF)\b/.test(code)) paged!.pages = true;
          visit(k);
        }
      };
      visit(el);
      this.paged.set(el, paged);
    }
    if (paged.page) this.env.asks.page = true;
    if (paged.pages) this.env.asks.pages = true;
  }

  private renderer(part: string): SlideRenderer {
    let r = this.renderers.get(part);
    if (!r) {
      const host: Host = {
        theme: this.doc.theme,
        map: this.map,
        text: (shape, box, m, ink) => {
          const pr = shape.at("bodyPr");
          const inset = (n: string, fallback: number) => (pr?.num(n) ?? fallback) / EMU;
          const vert = pr?.str("vert") ?? "horz";
          return this.text(shape.at("txbx", "txbxContent"), box, m, {
            insets: [inset("lIns", 91_440), inset("tIns", 45_720), inset("rIns", 91_440), inset("bIns", 45_720)],
            align: pr?.str("anchor") ?? "t", turn: vert === "horz" ? 0 : vert === "vert270" ? -90 : 90, wrap: pr?.str("wrap") !== "none", ink,
          });
        },
      };
      r = new SlideRenderer(this.deck, part, new El("sld", {}), 0, host);
      this.renderers.set(part, r);
    }
    return r;
  }

  private async text(content: El | undefined, box: Area, m: Matrix, { insets: [l, t, r, b], align, turn, wrap, ink }: TextBox): Promise<void> {
    const blocks = content && this.blocks.get(content);
    if (!blocks || blocks.length === 0) return;
    let { x, y, w, h } = { x: box.x + l, y: box.y + t, w: Math.max(1, box.w - l - r), h: box.h - t - b };
    if (turn !== 0) {
      m = turn === -90 ? chain(m, translate(x, y + h), rotate(-90)) : chain(m, translate(x + w, y), rotate(90));
      [x, y, w, h] = [0, 0, Math.max(1, h), w];
    }
    const env: FlowEnv = { ...this.env, values: this.values, pitch: 0, ink };
    if (!wrap) w = Math.max(w, (await stack(blocks, 5000, env)).extent + 1);
    const s = await stack(blocks, w, env);
    const top = align === "ctr" ? (h - s.height) / 2 : align === "b" ? h - s.height : 0;
    await drawStack(this.deck.canvas, s, multiply(m, translate(x, y + top)), this.values.page - 1);
  }

  /** The element of a graphic and how to draw it in a box of the size given. */
  private graphic(holder: El, part: string): (m: Matrix, w: number, h: number) => Promise<void> {
    const graphic = holder.at("graphic");
    const data = graphic?.at("graphicData");
    const el = data?.any("pic", "wsp", "wgp", "wpc") ?? (graphic && data?.any("chart", "relIds") ? new El("graphicFrame", {}, [graphic]) : undefined);
    const click = holder.at("docPr", "hlinkClick")?.str("r:id");
    return async (m, w, h) => {
      if (!el) {
        this.doc.losses.shapes++;
        return;
      }
      await this.renderer(part).place(el, m, w, h);
      const rel = click ? this.doc.pkg.rels(part).get(click) : undefined;
      if (rel?.external && /^(https?:\/\/|mailto:)/i.test(rel.target)) this.deck.canvas.link(m, { x: 0, y: 0, w, h }, { url: rel.target });
    };
  }

  private inline(el: El, part: string, during: (d: () => Promise<void>) => Promise<void>): Box {
    const [w, h] = [Math.min(MAX_SIDE, emu(el.at("extent"), "cx")), Math.min(MAX_SIDE, emu(el.at("extent"), "cy"))];
    const room = el.at("effectExtent");
    const [l, t, r, b] = ["l", "t", "r", "b"].map((n) => Math.min(1000, Math.max(0, emu(room, n))));
    const draw = this.graphic(el, part);
    return { width: w + l + r, ascent: h + t + b, descent: 0, paint: (_, m) => during(() => draw(chain(m, translate(l, -h - b)), w, h)) };
  }

  private anchor(el: El, part: string, during: (d: () => Promise<void>) => Promise<void>): Anchor {
    const [w, h] = [emu(el.at("extent"), "cx"), emu(el.at("extent"), "cy")];
    const place = (name: string) => {
      const p = el.at(name);
      const align = p?.at("align")?.text.trim();
      const of = p?.any("pctPosHOffset", "pctPosVOffset");
      return { from: p?.str("relativeFrom") ?? "", ...(align ? { align } : {}), offset: (Number(p?.at("posOffset")?.text) || 0) / EMU, ...(of ? { of: (Number(of.text) || 0) / 100_000 } : {}) };
    };
    const share = (name: string, value: string) => {
      const p = el.at(name);
      const of = (Number(p?.at(value)?.text) || 0) / 100_000;
      return of > 0 ? { from: p?.str("relativeFrom") ?? "page", of } : undefined;
    };
    const simple = el.bool("simplePos") ? el.at("simplePos") : undefined;
    const wrap = el.kids.find((k) => /^wrap/.test(k.name));
    const kind = wrap?.name === "wrapTopAndBottom" ? "topBottom" : wrap && wrap.name !== "wrapNone" ? "square" : "none";
    const side = wrap?.str("wrapText");
    const room = kind === "square" || kind === "topBottom" ? (wrap?.at("effectExtent") ?? el.at("effectExtent")) : undefined;
    const clear = (d: string, e: string) => Math.max(0, emu(wrap?.str(d) !== undefined ? wrap : el, d)) + Math.max(0, emu(room, e));
    const draw = this.graphic(el, part);
    const a: Anchor = {
      width: w, height: h, wrap: kind, share: { w: share("sizeRelH", "pctWidth"), h: share("sizeRelV", "pctHeight") },
      h: simple ? { from: "page", offset: emu(simple, "x") } : place("positionH"),
      v: simple ? { from: "page", offset: emu(simple, "y") } : place("positionV"),
      side: side === "left" || side === "right" || side === "largest" ? side : "both",
      clear: [clear("distT", "t"), clear("distR", "r"), clear("distB", "b"), clear("distL", "l")],
      behind: (el.bool("behindDoc") ?? false) && kind === "none", order: el.num("relativeHeight") ?? 0,
      paint: (_, m) => during(() => draw(m, a.width, a.height)),
    };
    return a;
  }

  private vml(el: El, part: string, during: (d: () => Promise<void>) => Promise<void>): { box?: Box; anchors: Anchor[] } {
    const anchors: Anchor[] = [];
    let box: Box | undefined;
    for (const k of el.kids) {
      if (!SHAPES.includes(k.name)) continue;
      const css = readCss(k.str("style"));
      if (css.visibility === "hidden" || css.display === "none") continue;
      if (k.str("o:hr") === "t" || k.str("o:hr") === "true") {
        box ??= rule(k, css);
        continue;
      }
      const size = (n: string) => Math.min(MAX_SIDE, Math.max(0, size0(css[n]) ?? 0));
      let [w, h] = [size("width"), size("height")];
      const ends = k.name === "line" ? [point(k.str("from")), point(k.str("to"))] : undefined;
      if (ends) [w, h] = [Math.abs(ends[1][0] - ends[0][0]), Math.abs(ends[1][1] - ends[0][1])];
      const draw = async (m: Matrix, [w1, h1] = [w, h]) => {
        try {
          await this.shape(k, css, part, { x: 0, y: 0, w: w1, h: h1 }, m, ends);
        } catch (e) {
          if (!(e instanceof RangeError || e instanceof TypeError)) throw e;
          this.doc.losses.shapes++;
        }
      };
      if (css.position !== "absolute" && css.position !== "relative") {
        box ??= { width: w, ascent: h, descent: 0, paint: (_, m) => during(() => draw(chain(m, translate(0, -h)))) };
        continue;
      }
      const wrap = k.at("wrap");
      const type = wrap?.str("type");
      const relative = (from: string) => from.replace("-area", "").replace(/^(left|right|top|bottom)-margin$/, "$1Margin");
      const thousandth = (n: string) => (Number.parseFloat(css[n] ?? "") || 0) / 1000;
      const place = (axis: "horizontal" | "vertical", names: [string, string], start: number) => {
        const align = css[`mso-position-${axis}`];
        const from = css[`mso-position-${axis}-relative`] ?? "";
        const offset = (size0(css[names[0]]) ?? 0) + (size0(css[names[1]]) ?? 0) + start;
        const of = thousandth(`mso-${names[1]}-percent`);
        return { from: relative(from), ...(align && align !== "absolute" ? { align } : {}), offset, ...(of ? { of } : {}) };
      };
      const share = (n: string) => {
        const of = ends ? 0 : thousandth(`mso-${n}-percent`);
        return of > 0 ? { from: relative(css[`mso-${n}-relative`] ?? "page"), of } : undefined;
      };
      const near = (n: string, fallback: number) => size0(css[`mso-wrap-distance-${n}`]) ?? fallback;
      const side = wrap?.str("side");
      const z = Number(css["z-index"]) || 0;
      const a: Anchor = {
        width: w, height: h, share: { w: share("width"), h: share("height") }, wrap: type === "topAndBottom" ? "topBottom" : type === "square" || type === "tight" || type === "through" ? "square" : "none",
        h: place("horizontal", ["margin-left", "left"], ends ? Math.min(ends[0][0], ends[1][0]) : 0), v: place("vertical", ["margin-top", "top"], ends ? Math.min(ends[0][1], ends[1][1]) : 0),
        side: side === "left" || side === "right" || side === "largest" ? side : "both", clear: [near("top", 0), near("right", 9), near("bottom", 0), near("left", 9)],
        behind: z < 0, order: z, paint: (_, m) => during(() => draw(m, [a.width, a.height])),
      };
      anchors.push(a);
    }
    return { box, anchors };
  }

  /** Draws a VML shape in `area` of the space `m`. */
  private async shape(el: El, css: Css, part: string, area: Area, outer: Matrix, ends?: [number, number][]): Promise<void> {
    const { canvas } = this.deck;
    const { x, y, w, h } = area;
    const flip = css.flip ?? "";
    const turn = angle(css.rotation);
    const m = chain(outer, translate(x + w / 2, y + h / 2), rotate(turn), scale(flip.includes("x") ? -1 : 1, flip.includes("y") ? -1 : 1), translate(-w / 2, -h / 2));
    const own: Area = { x: 0, y: 0, w, h };
    if (el.name === "group") {
      const [cw, ch] = pair(el.str("coordsize"), [1000, 1000]);
      const [ox, oy] = pair(el.str("coordorigin"), [0, 0]);
      const [kx, ky] = [w / (cw || 1), h / (ch || 1)];
      for (const k of el.kids) {
        if (!SHAPES.includes(k.name)) continue;
        const c = readCss(k.str("style"));
        const at = (n: string) => Number.parseFloat(c[n] ?? "") || 0;
        if (k.name === "line") {
          const [a, b] = [pair(k.str("from"), [0, 0]), pair(k.str("to"), [0, 0])].map(([p, q]): [number, number] => [(p - ox) * kx, (q - oy) * ky]);
          await this.shape(k, c, part, { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) }, m, [a, b]);
        } else await this.shape(k, c, part, { x: (at("left") - ox) * kx, y: (at("top") - oy) * ky, w: at("width") * kx, h: at("height") * ky }, m);
      }
      return;
    }
    const type = this.types.get(el.str("type") ?? "");
    const said = (n: string) => el.str(n) ?? type?.str(n);
    const yes = (v: string | undefined, fallback: boolean) => (v === undefined ? fallback : !/^(f|false|0)$/i.test(v));
    const [fillEl, strokeEl] = [el.at("fill"), el.at("stroke")];
    const opaque = (e: El | undefined) => {
      const raw = e?.str("opacity");
      const v = raw === undefined ? 1 : fraction(raw);
      return Math.min(1, Math.max(0, v));
    };
    const picture = el.at("imagedata");
    const filled = yes(fillEl?.str("on") ?? said("filled"), !picture && el.name !== "line" && el.name !== "polyline");
    const lined = yes(strokeEl?.str("on") ?? said("stroked"), !picture);
    const colour = { ...(vmlColour(said("fillcolor")) ?? WHITE), a: opaque(fillEl) };
    const fill: Paint | undefined = !filled ? undefined : gradient(fillEl, colour) ?? { kind: "solid", colour };
    const line: Stroke | undefined = lined
      ? { paint: { kind: "solid", colour: { ...(vmlColour(said("strokecolor")) ?? BLACK), a: opaque(strokeEl) } }, width: size0(said("strokeweight")) ?? 0.75, cap: 0, join: 0, ...dashes(strokeEl?.str("dashstyle")), ...(arrow(strokeEl?.str("startarrow")) ? { head: arrow(strokeEl?.str("startarrow")) } : {}), ...(arrow(strokeEl?.str("endarrow")) ? { tail: arrow(strokeEl?.str("endarrow")) } : {}) }
      : undefined;

    const words = el.at("textpath");
    if (words && !el.at("textbox") && yes(words.str("on"), true) && words.str("string")) {
      const c = readCss(words.str("style"));
      const face = (c["font-family"] ?? "Arial").replace(/["']/g, "");
      const lines = words.str("string")!.split(/\r?\n/);
      for (const [i, text] of lines.entries()) {
        const p = await phrase(this.env, text, { ascii: face, size: 100, bold: c["font-weight"] === "bold", italic: c["font-style"] === "italic", colour: colour });
        // The words fill the shape from the baseline to the top of the capitals.
        const tall = 74 + (/[gjpqy]/.test(text) ? 21 : 0);
        const each = h / lines.length;
        if (p.width > 0) await p.paint(canvas, chain(m, translate(0, i * each), scale(w / p.width, each / tall), translate(0, 74)));
      }
      return;
    }

    let { outlines, text }: Shape = { outlines: [{ path: new Path().rect(0, 0, w, h) }] };
    if (ends) outlines = [{ path: new Path().move(ends[0][0] - x, ends[0][1] - y).line(ends[1][0] - x, ends[1][1] - y), fill: "none" }];
    else {
      const id = Number(type?.str("o:spt") ?? /_t(\d+)$/.exec(el.str("type") ?? "")?.[1] ?? el.str("o:spt")) || 0;
      const name = el.name === "oval" ? "ellipse" : el.name === "roundrect" ? "roundRect" : el.name === "rect" ? "rect" : PRESET_OF[id];
      const free = el.str("path") ?? (name ? undefined : type?.str("path"));
      const drawn = free && !free.includes("@") ? vmlPath(free, pair(said("coordsize"), [1000, 1000]), pair(said("coordorigin"), [0, 0]), w, h) : undefined;
      if (drawn) outlines = [{ path: drawn }];
      else if (name && Object.prototype.hasOwnProperty.call(PRESETS, name)) {
        const round = el.str("arcsize");
        ({ outlines, text } = PRESETS[name](w || 1e-6, h || 1e-6, (n, fallback) => (name === "roundRect" && n === "adj" && round ? Math.min(0.5, fraction(round)) * 100_000 : fallback)));
      } else if (id > 0 && id !== 75 && id !== 202 && !picture) this.doc.losses.shapes++;
    }
    for (const o of outlines) if (fill && o.fill !== "none") canvas.fill(o.path.segments, m, fill, own);
    if (picture) {
      const rel = this.doc.pkg.rels(part).get(picture.str("r:id") ?? picture.str("o:relid") ?? "");
      const shown = rel && !rel.external ? await this.deck.pictures.show(rel.target, { w, h }) : undefined;
      if (shown) {
        const cut = (n: string) => (picture.str(n) === undefined ? 0 : fraction(picture.str(n)!));
        const crop = { l: cut("cropleft"), t: cut("croptop"), r: cut("cropright"), b: cut("cropbottom") };
        const washed = picture.str("gain") !== undefined && picture.str("blacklevel") !== undefined;
        const alpha = washed ? 0.35 : 1;
        const paint: Paint = "drawing" in shown ? { kind: "drawing", drawing: shown.drawing, alpha, crop } : { kind: "image", image: shown.index, alpha, crop };
        canvas.fill(new Path().rect(0, 0, w, h).segments, m, paint, own);
      } else if (!rel || rel.external) this.doc.losses.pictures++;
    }
    for (const o of outlines) if (line && o.stroke !== false) canvas.stroke(o.path.segments, m, line);

    const box = el.at("textbox");
    const content = box?.at("txbxContent");
    if (box && content) {
      const c = readCss(box.str("style"));
      const inset = (box.str("inset") ?? "").split(",").map((v) => size0(v));
      const flow = c["layout-flow"] === "vertical";
      const [l, t, r, b] = text ?? [0, 0, w, h];
      await this.text(content, { x: l, y: t, w: r - l, h: b - t }, chain(outer, translate(x + w / 2, y + h / 2), rotate(turn), translate(-w / 2, -h / 2)), {
        insets: [inset[0] ?? 7.2, inset[1] ?? 3.6, inset[2] ?? 7.2, inset[3] ?? 3.6], align: { middle: "ctr", bottom: "b" }[css["v-text-anchor"] ?? ""] ?? "t",
        turn: !flow ? 0 : c["mso-layout-flow-alt"] === "bottom-to-top" ? -90 : 90, wrap: css["mso-wrap-style"] !== "none",
      });
    }
  }
}

const SHAPES = ["shape", "rect", "roundrect", "oval", "line", "polyline", "group", "image", "arc", "curve"];
const PRESET_OF: Record<number, string> = {
  1: "rect", 2: "roundRect", 3: "ellipse", 4: "diamond", 5: "triangle", 6: "rtTriangle", 7: "parallelogram", 8: "trapezoid", 9: "hexagon", 10: "octagon", 11: "plus", 12: "star5", 13: "rightArrow", 15: "homePlate", 16: "cube",
  20: "line", 21: "plaque", 22: "can", 23: "donut", 32: "straightConnector1", 33: "bentConnector2", 34: "bentConnector3", 38: "curvedConnector3", 55: "chevron", 61: "wedgeRectCallout", 62: "wedgeRoundRectCallout", 63: "wedgeEllipseCallout",
  65: "foldedCorner", 66: "leftArrow", 67: "downArrow", 68: "upArrow", 69: "leftRightArrow", 70: "upDownArrow", 74: "heart", 85: "leftBracket", 86: "rightBracket", 87: "leftBrace", 88: "rightBrace", 96: "smileyFace",
  106: "cloudCallout", 109: "flowChartProcess", 110: "flowChartDecision", 111: "flowChartInputOutput", 112: "flowChartPredefinedProcess", 114: "flowChartDocument", 116: "flowChartTerminator", 120: "flowChartConnector", 176: "flowChartAlternateProcess",
};

type Css = Record<string, string>;
function readCss(style: string | undefined): Css {
  const out = Object.create(null) as Css;
  for (const part of (style ?? "").split(";")) {
    const at = part.indexOf(":");
    if (at > 0) out[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim();
  }
  return out;
}
/** A VML length: points, or pixels when no unit is given. */
const size0 = (raw: string | undefined): number | undefined => (raw === undefined || raw.trim() === "" ? undefined : length(raw.replace(/(\d)\.$/, "$1"), 4 / 3));
const pair = (raw: string | undefined, fallback: [number, number]): [number, number] => {
  const [a, b] = (raw ?? "").split(/[ ,]+/).map((v) => Number.parseFloat(v));
  return raw ? [Number.isFinite(a) ? a : fallback[0], Number.isFinite(b) ? b : fallback[1]] : fallback;
};
const point = (raw: string | undefined): [number, number] => {
  const [a, b] = (raw ?? "0,0").split(",");
  return [size0(a) ?? 0, size0(b) ?? 0];
};
/** "0.5", "50%" or "32768f" (in 65536ths). */
function fraction(raw: string): number {
  const v = Number.parseFloat(raw) || 0;
  return raw.trim().endsWith("f") ? v / 65_536 : raw.trim().endsWith("%") ? v / 100 : v;
}
/** Degrees, or 65536ths of one with "fd". */
function angle(raw: string | undefined): number {
  const v = Number.parseFloat(raw ?? "") || 0;
  return raw?.trim().endsWith("fd") ? v / 65_536 : v;
}
const NAMES: Record<string, string> = { black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF", yellow: "FFFF00", gray: "808080", silver: "C0C0C0", navy: "000080", maroon: "800000", purple: "800080", teal: "008080", olive: "808000", lime: "00FF00", aqua: "00FFFF", fuchsia: "FF00FF", window: "FFFFFF", windowtext: "000000" };
function vmlColour(raw: string | undefined): Colour | undefined {
  const name = (raw ?? "").trim().split(/\s+/)[0].toLowerCase();
  if (name.startsWith("#")) return hex(name.length === 4 ? [...name.slice(1)].map((c) => c + c).join("") : name.slice(1));
  return hex(Object.prototype.hasOwnProperty.call(NAMES, name) ? NAMES[name] : undefined);
}
function gradient(el: El | undefined, from: Colour): Paint | undefined {
  if (!el || !/^gradient/.test(el.str("type") ?? "")) return undefined;
  const to = { ...(vmlColour(el.str("color2")) ?? WHITE), a: from.a };
  const angle = 90 - (Number.parseFloat(el.str("angle") ?? "0") || 0);
  const middle = el.str("focus") === "50%" || el.str("focus") === "-50%";
  return { kind: "gradient", angle, stops: middle ? [{ at: 0, colour: from }, { at: 0.5, colour: to }, { at: 1, colour: from }] : [{ at: 0, colour: el.str("focus") === "100%" ? to : from }, { at: 1, colour: el.str("focus") === "100%" ? from : to }] };
}
const DASHES: Record<string, number[]> = { dash: [4, 3], "1 1": [1, 1], dot: [1, 1], shortdash: [3, 1], shortdot: [1, 1], longdash: [8, 3], dashdot: [4, 3, 1, 3], shortdashdot: [3, 1, 1, 1], longdashdot: [8, 3, 1, 3], longdashdotdot: [8, 3, 1, 3, 1, 3] };
const dashes = (style: string | undefined): { dash?: number[] } => (style && Object.prototype.hasOwnProperty.call(DASHES, style.toLowerCase()) ? { dash: DASHES[style.toLowerCase()] } : {});
const arrow = (type: string | undefined): Stroke["head"] => (!type || type === "none" ? undefined : { type: type === "oval" || type === "diamond" ? type : type === "open" ? "arrow" : type === "classic" ? "stealth" : "triangle", width: 3, length: 3 });

/** The outline of a VML path that uses no formula. */
function vmlPath(source: string, [cw, ch]: [number, number], [ox, oy]: [number, number], w: number, h: number): Path | undefined {
  const path = new Path();
  const [kx, ky] = [w / (cw || 1), h / (ch || 1)];
  let [px, py] = [0, 0];
  for (const [, op, args] of source.matchAll(/(nf|ns|[a-z])([^a-z]*)/gi)) {
    // An empty place between commas is a zero.
    const n = args.trim() === "" ? [] : args.trim().replace(/\s+/g, ",").split(",").map((v) => Number(v) || 0);
    const relative = op === "t" || op === "r" || op === "v";
    const at = (i: number): [number, number] => [(relative ? px : 0) + (n[i] ?? 0), (relative ? py : 0) + (n[i + 1] ?? 0)];
    const out = ([a, b]: [number, number]): [number, number] => [(a - ox) * kx, (b - oy) * ky];
    if (op === "m" || op === "t") {
      [px, py] = at(0);
      path.move(...out([px, py]));
    } else if (op === "l" || op === "r")
      for (let i = 0; i < n.length; i += 2) {
        [px, py] = at(i);
        path.line(...out([px, py]));
      }
    else if (op === "c" || op === "v")
      for (let i = 0; i + 3 < n.length; i += 6) {
        const [a, b, c] = [at(i), at(i + 2), at(i + 4)];
        path.curve(...out(a), ...out(b), ...out(c));
        [px, py] = c;
      }
    else if (op === "x") path.close();
    else if (op !== "e" && op !== "nf" && op !== "ns") return undefined;
  }
  return path.segments.length > 0 ? path : undefined;
}

/** A horizontal rule: as wide as the text unless it says otherwise. */
function rule(el: El, css: Css): Box {
  const share = Number(el.str("o:hrpct"));
  const width = size0(css.width) || (share > 0 ? (468 * share) / 1000 : 468);
  const h = Math.max(0.5, size0(css.height) ?? 1.5);
  const colour = vmlColour(el.str("fillcolor")) ?? { r: 0.63, g: 0.63, b: 0.63, a: 1 };
  return { width, ascent: h, descent: 0, paint: (canvas: Canvas, m: Matrix) => canvas.fill(new Path().rect(0, -h, width, h).segments, m, { kind: "solid", colour }, { x: 0, y: -h, w: width, h }) };
}
