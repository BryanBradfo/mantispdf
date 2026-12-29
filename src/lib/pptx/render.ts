import { gunzipSync } from "fflate";
import { shade, type Box, type Canvas, type Paint } from "./canvas";
import { drawChart, type NumberWriter } from "./chart";
import { readColour, WHITE, type Colour } from "./colour";
import { Drawing } from "./drawing";
import type { FontBook } from "./fonts";
import { shapeGeometry } from "./geometry";
import { chain, IDENTITY, multiply, rotate, scale, translate, type Matrix } from "./matrix";
import type { Dib } from "./dib";
import { readTiff } from "./tiff";
import { readMetafile } from "./metafile";
import { FontLoadError, OfficeError, type OfficePackage } from "./package";
import { fillElement, readFill, readLine, styleFill, type PaintContext, type Shown, type Soft } from "./paint";
import { Path } from "./path";
import type { Outline, Shape } from "./presets";
import { drawTable } from "./table";
import { drawBody, type TextBase, type TextContext } from "./text";
import { colourContext, Theme } from "./theme";
import { El } from "./xml";

const EMU = 12_700;

/** Turns picture bytes the PDF cannot hold as they are into pixels, no larger than asked. */
export type Decoder = (bytes: Uint8Array, type: string, maxWidth: number, maxHeight: number) => Promise<{ width: number; height: number; pixels: Uint8Array } | null>;

/** What could not be drawn faithfully. */
export interface Losses {
  /** Pictures left out: linked files, unreadable data. */
  pictures: number;
  /** Shapes, charts and diagrams drawn as something simpler, or left out. */
  shapes: number;
}

const TYPES: [string, (b: Uint8Array) => boolean][] = [
  ["image/jpeg", (b) => b[0] === 0xff && b[1] === 0xd8],
  ["image/png", (b) => b[0] === 0x89 && b[1] === 0x50],
  ["image/gif", (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46],
  ["image/bmp", (b) => b[0] === 0x42 && b[1] === 0x4d],
  ["image/tiff", (b) => (b[0] === 0x49 && b[1] === 0x49 && b[2] === 42) || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 42)],
  ["image/webp", (b) => b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45],
];

/** Width and height in a JPEG's frame header. */
function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) i++;
    else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
    else i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  }
  return null;
}

/** Pictures above this many pixels are left out rather than risk the tab's memory. */
const MAX_PIXELS = 100_000_000;

/** Pixels a picture says it has, read from its header so that a huge one is never unpacked. */
export function pixelCount(b: Uint8Array, type: string): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 30) return 0;
  switch (type) {
    case "image/jpeg": {
      const size = jpegSize(b);
      return size ? size.width * size.height : 0;
    }
    case "image/png":
      return v.getUint32(16) * v.getUint32(20);
    case "image/gif":
      return v.getUint16(6, true) * v.getUint16(8, true);
    case "image/bmp":
      return Math.abs(v.getInt32(18, true) * v.getInt32(22, true));
    case "image/tiff":
      return 0; // readTiff has the same limit.
    default: {
      const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
      const u24 = (at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
      if (kind === "VP8X") return (u24(24) + 1) * (u24(27) + 1);
      if (kind === "VP8L") return ((v.getUint32(21, true) & 0x3fff) + 1) * (((v.getUint32(21, true) >> 14) & 0x3fff) + 1);
      return (v.getUint16(26, true) & 0x3fff) * (v.getUint16(28, true) & 0x3fff);
    }
  }
}

/** A gzipped metafile (EMZ, WMZ) unpacked, unless it says it is huge. */
function unzipped(b: Uint8Array): Uint8Array {
  if (b[0] !== 0x1f || b[1] !== 0x8b || b.length < 18) return b;
  const size = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(b.length - 4, true);
  return size > 64 * 1024 * 1024 ? b : gunzipSync(b, { out: new Uint8Array(size) });
}

/** A picture brought down to `most` pixels a side: each one is the mean of those it stands for. */
function fit(d: Dib | null, most: number): Dib | null {
  const by = d ? Math.max(d.width, d.height) / most : 0;
  if (!d || by <= 1) return d;
  const [width, height] = [Math.max(1, Math.round(d.width / by)), Math.max(1, Math.round(d.height / by))];
  const pixels = new Uint8Array(width * height * 4);
  const bounds = (n: number, size: number, i: number) => [Math.floor((i * size) / n), Math.max(Math.floor((i * size) / n) + 1, Math.floor(((i + 1) * size) / n))];
  for (let y = 0; y < height; y++) {
    const [y0, y1] = bounds(height, d.height, y);
    for (let x = 0; x < width; x++) {
      const [x0, x1] = bounds(width, d.width, x);
      const sum = [0, 0, 0, 0];
      for (let j = y0; j < y1; j++) for (let i = (j * d.width + x0) * 4; i < (j * d.width + x1) * 4; i += 4) for (let k = 0; k < 4; k++) sum[k] += d.pixels[i + k];
      pixels.set(sum.map((v) => Math.round(v / ((y1 - y0) * (x1 - x0)))), (y * width + x) * 4);
    }
  }
  return { ...d, width, height, pixels };
}

const ease = (v: number) => {
  const a = Math.min(1, Math.max(0, v));
  return a * a * (3 - 2 * a);
};

/** A plain or graded fill as a small picture, so that its edges can fade too. */
function painted(paint: Paint, box: { w: number; h: number }): { width: number; height: number; pixels: Uint8Array } | null {
  if (paint.kind !== "solid" && paint.kind !== "gradient") return null;
  const k = 160 / Math.max(box.w, box.h);
  const [width, height] = [Math.max(2, Math.round(box.w * k)), Math.max(2, Math.round(box.h * k))];
  const pixels = new Uint8Array(width * height * 4);
  const stops = paint.kind === "gradient" ? paint.stops : [{ at: 0, colour: paint.colour }];
  const turn = ((paint.kind === "gradient" ? (paint.angle ?? 0) : 0) * Math.PI) / 180;
  const half = (Math.abs(width * Math.cos(turn)) + Math.abs(height * Math.sin(turn))) / 2;
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
    const [dx, dy] = [x + 0.5 - width / 2, y + 0.5 - height / 2];
    const at = paint.kind === "gradient" && paint.centre ? Math.hypot(dx / width, dy / height) * Math.SQRT2 : (dx * Math.cos(turn) + dy * Math.sin(turn)) / (2 * half) + 0.5;
    const next = stops.findIndex((s) => s.at >= at);
    const [a, b] = next < 0 ? [stops[stops.length - 1], stops[stops.length - 1]] : [stops[Math.max(0, next - 1)], stops[next]];
    const t = b.at > a.at ? Math.min(1, Math.max(0, (at - a.at) / (b.at - a.at))) : 0;
    pixels.set((["r", "g", "b", "a"] as const).map((c) => Math.round((a.colour[c] + (b.colour[c] - a.colour[c]) * t) * 255)), i);
  }
  return { width, height, pixels };
}

/** Fades the edges of a picture in place. */
function soften({ width, height, pixels }: { width: number; height: number; pixels: Uint8Array }, soft: Soft): void {
  const { l, t, r, b } = soft.crop;
  for (let y = 0, i = 3; y < height; y++) {
    const v = ((y + 0.5) / height - t) / (1 - t - b);
    for (let x = 0; x < width; x++, i += 4) {
      const u = ((x + 0.5) / width - l) / (1 - l - r);
      const k = soft.round ? ease((1 - Math.hypot(u - 0.5, v - 0.5) * 2) / (2 * (soft.x + soft.y))) : ease(Math.min(u, 1 - u) / (2 * soft.x)) * ease(Math.min(v, 1 - v) / (2 * soft.y));
      pixels[i] = Math.round(pixels[i] * k);
    }
  }
}

interface Raster {
  index: number;
  /** A tiny tile is embedded this many times over, each way. */
  times?: number;
  width: number;
  height: number;
}

/** Tiles up to this many pixels are repeated in the picture itself: fewer to draw. */
const SMALL_TILE = 64;
function repeat({ width, height, pixels }: { width: number; height: number; pixels: Uint8Array }, times: number): Uint8Array {
  if (times === 1) return pixels;
  const out = new Uint8Array(pixels.length * times * times);
  const row = width * 4;
  for (let y = 0; y < height * times; y++) {
    const from = (y % height) * row;
    for (let i = 0; i < times; i++) out.set(pixels.subarray(from, from + row), (y * times + i) * row);
  }
  return out;
}

/** The pictures of a deck, each embedded once. */
export class Pictures {
  private readonly cache = new Map<string, Shown | null>();
  /** Pictures already counted as lost. */
  private readonly lost = new Set<string>();
  constructor(
    private readonly pkg: OfficePackage,
    private readonly canvas: Canvas,
    private readonly fonts: FontBook,
    private readonly decode: Decoder,
    private readonly losses: Losses,
  ) {}

  async load(part: string, blip: El, box: { w: number; h: number }, tiled = false, soft?: Soft): Promise<Shown | undefined> {
    const id = blip.str("r:embed") || blip.str("r:link");
    const rel = this.pkg.rels(part).get(blip.str("r:embed") ?? "");
    if (!rel || rel.external) {
      if (id) this.lose(`${part}#${id}`);
      return undefined;
    }
    return this.show(rel.target, box, tiled, soft);
  }

  private lose(key: string): void {
    if (this.lost.has(key)) return;
    this.lost.add(key);
    this.losses.pictures++;
  }

  async show(target: string, box: { w: number; h: number }, tiled = false, soft?: Soft): Promise<Shown | undefined> {
    // 300 dots per inch of the size shown is as fine as print gets.
    const need = tiled ? 4096 : Math.max(64, (Math.max(box.w, box.h) / 72) * 300);
    const bucket = Math.min(4096, 2 ** Math.ceil(Math.log2(need)));
    const key = `${target}/${bucket}${tiled ? "/tile" : ""}${soft ? JSON.stringify(soft) : ""}`;
    let picture = this.cache.get(key) ?? (soft && this.cache.get(target) && !("drawing" in this.cache.get(target)!) ? undefined : this.cache.get(target));
    if (picture === undefined) {
      picture = await this.embed(target, bucket, key, tiled, soft);
    }
    if (!picture) this.lose(target);
    return picture ?? undefined;
  }

  private async embed(target: string, most: number, key: string, tiled: boolean, soft?: Soft): Promise<Shown | null> {
    const raw = this.pkg.bytes(target);
    const type = raw && TYPES.find(([, is]) => is(raw))?.[0];
    const { writer } = this.canvas;
    if (raw && !type) {
      const drawing = await this.metafile(raw);
      this.cache.set(target, drawing);
      return drawing;
    }
    const bytes = raw && type && pixelCount(raw, type) <= MAX_PIXELS ? raw : undefined;
    if (bytes && type === "image/jpeg" && !soft) {
      const size = jpegSize(bytes);
      try {
        if (size && !(tiled && Math.max(size.width, size.height) <= SMALL_TILE)) {
          const picture = { index: writer.add_jpeg(bytes), ...size };
          this.cache.set(target, picture);
          return picture;
        }
      } catch {
        // A JPEG the writer refuses may still decode.
      }
    }
    let picture: Raster | null = null;
    if (bytes && type) {
      try {
        // Browsers do not read TIFF.
        const d = type === "image/tiff" ? fit(readTiff(bytes), most) : await this.decode(bytes, type, most, most);
        const times = d && tiled && Math.max(d.width, d.height) <= SMALL_TILE ? Math.ceil((2 * SMALL_TILE) / Math.max(d.width, d.height)) : 1;
        if (d && soft) soften(d, soft);
        if (d) picture = { index: writer.add_rgba(d.width * times, d.height * times, repeat(d, times)), width: d.width, height: d.height, times };
      } catch {
        picture = null;
      }
    }
    this.cache.set(picture ? key : target, picture);
    return picture;
  }

  /** A Windows drawing, or null for bytes that are none. */
  private async metafile(bytes: Uint8Array): Promise<Shown | null> {
    let file;
    try {
      file = readMetafile(unzipped(bytes));
    } catch {
      return null;
    }
    if (!file) return null;
    const drawing = await Drawing.prepare(file, this.canvas, this.fonts, this.decode);
    if (drawing.incomplete) this.losses.shapes++;
    return { drawing };
  }
}

/** A slide, layout or master with what it takes to draw its shapes. */
interface Sheet {
  part: string;
  root: El;
  paint: PaintContext;
}

export interface Deck {
  pkg: OfficePackage;
  canvas: Canvas;
  fonts: FontBook;
  pictures: Pictures;
  losses: Losses;
  /** `defaultTextStyle` of the presentation. */
  defaults: El | undefined;
  tableStyles: El | undefined;
  width: number;
  height: number;
  /** Page (from 0) of each slide part, for the links between slides. */
  pages: Map<string, number>;
}

/** What another kind of document (Word) gives in place of slides, layouts and masters. */
export interface Host {
  theme: Theme;
  /** Colour names of the document (`clrSchemeMapping`). */
  map: El | undefined;
  /** Writes the numbers of charts. */
  number?: NumberWriter;
  /** Draws the text of a shape, which is written in the document's own way. */
  text(shape: El, box: Box, m: Matrix, colour: Colour | undefined): Promise<void>;
}

/** Placeholder kinds that share a parent on the master. */
const MASTER_KIND: Record<string, string> = { ctrTitle: "title", subTitle: "body", obj: "body", tbl: "body", chart: "body", dgm: "body", media: "body", clipArt: "body", pic: "body", vertTitle: "title", vertBody: "body" };
const kindOf = (ph: El) => ph.str("type") ?? "obj";
const placeholder = (sp: El): El | undefined => sp.kids.find((k) => k.name.startsWith("nv"))?.at("nvPr", "ph");

function findPlaceholder(tree: El | undefined, test: (ph: El) => boolean): El | undefined {
  for (const k of tree?.kids ?? []) {
    const ph = placeholder(k);
    if (ph && test(ph)) return k;
    if (k.name === "grpSp") {
      const hit = findPlaceholder(k, test);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** Position, size and turn of a shape in its parent. */
function frameOf(xfrm: El | undefined): { x: number; y: number; w: number; h: number; m: Matrix } | null {
  const [off, ext] = [xfrm?.at("off"), xfrm?.at("ext")];
  if (!xfrm || !off || !ext) return null;
  const [x, y, w, h] = [off.num("x") ?? 0, off.num("y") ?? 0, Math.max(0, ext.num("cx") ?? 0), Math.max(0, ext.num("cy") ?? 0)].map((v) => v / EMU);
  const flip = scale(xfrm.bool("flipH") ? -1 : 1, xfrm.bool("flipV") ? -1 : 1);
  return { x, y, w, h, m: chain(translate(x + w / 2, y + h / 2), rotate((xfrm.num("rot") ?? 0) / 60_000), flip, translate(-w / 2, -h / 2)) };
}

/** The scale taken out of a matrix and given to the size: outlines are then computed at their true size. */
function settle(m: Matrix, w: number, h: number): { m: Matrix; w: number; h: number } {
  const [sx, sy] = [Math.hypot(m[0], m[1]) || 1, Math.hypot(m[2], m[3]) || 1];
  return { m: [m[0] / sx, m[1] / sx, m[2] / sy, m[3] / sy, m[4], m[5]], w: w * sx, h: h * sy };
}

const BOX = (w: number, h: number): Shape => ({ outlines: [{ path: new Path().rect(0, 0, w, h) }] });
const SHADES = { darken: -0.4, darkenLess: -0.2, lighten: 0.4, lightenLess: 0.2 };
const shaded = (paint: Paint, how: Outline["fill"]): Paint => (how && how !== "none" ? shade(paint, SHADES[how]) : paint);

export class SlideRenderer {
  private readonly sheets: Sheet[];
  private readonly slide: Sheet;
  private readonly layout: Sheet | undefined;
  private readonly master: Sheet | undefined;
  /** SmartArt drawings being drawn: one that holds itself stops there. */
  private readonly open = new Set<string>();

  constructor(
    private readonly deck: Deck,
    private readonly part: string,
    root: El,
    private readonly number: number,
    private readonly host?: Host,
  ) {
    const { pkg, pictures } = deck;
    const layoutPart = pkg.relOfType(part, "slideLayout");
    const masterPart = layoutPart && pkg.relOfType(layoutPart, "slideMaster");
    const master = masterPart ? pkg.part(masterPart) : undefined;
    const themePart = masterPart && pkg.relOfType(masterPart, "theme");
    const themeRoot = themePart ? pkg.part(themePart) : undefined;
    const sheet = (p: string, r: El, map: El | undefined): Sheet => {
      const over = pkg.relOfType(p, "themeOverride");
      const theme = host?.theme ?? new Theme(themeRoot, over ? pkg.part(over) : undefined);
      return { part: p, root: r, paint: { ...colourContext(theme, map), theme, image: (blip, box, tiled, soft) => pictures.load(p, blip, box, tiled, soft) } };
    };
    const clrMap = master?.at("clrMap");
    // A damaged model leaves the slide without what it takes from it.
    if ((masterPart && !master) || (themePart && !themeRoot)) deck.losses.shapes++;
    const override = (r: El | undefined) => r?.at("clrMapOvr", "overrideClrMapping");
    const layout = layoutPart ? pkg.part(layoutPart) : undefined;
    if (layoutPart && !layout) deck.losses.shapes++;
    this.master = master && masterPart ? sheet(masterPart, master, clrMap) : undefined;
    this.layout = layout && layoutPart ? sheet(layoutPart, layout, override(layout) ?? clrMap) : undefined;
    this.slide = sheet(part, root, override(root) ?? override(layout) ?? host?.map ?? clrMap);
    const showsMaster = root.bool("showMasterSp") !== false;
    this.sheets = [
      ...(showsMaster && this.master && layout?.bool("showMasterSp") !== false ? [this.master] : []),
      ...(showsMaster && this.layout ? [this.layout] : []),
      this.slide,
    ];
  }

  /** Draws one element of a document in the box `w` by `h` whose top left corner is the origin of `m`. */
  async place(el: El, m: Matrix, w: number, h: number): Promise<void> {
    const holder = el.any("spPr", "grpSpPr") ?? el;
    const f = frameOf(holder.at("xfrm"));
    const inner = f ? chain(m, scale(f.w > 0 ? w / f.w : 1, f.h > 0 ? h / f.h : 1), translate(-f.x, -f.y)) : m;
    this.fallback = f ? undefined : { x: 0, y: 0, w, h, m: IDENTITY };
    await this.tree(this.slide, new El("", {}, [el]), inner, this.slide.paint);
  }
  /** The frame of an element that does not say its own. */
  private fallback: ReturnType<typeof frameOf> | undefined;

  /** The slide's title, for the bookmarks. */
  static title(root: El): string {
    const sp = findPlaceholder(root.at("cSld", "spTree"), (ph) => /^(ctrT|t|vertT)itle$/.test(kindOf(ph)));
    return (sp?.at("txBody")?.all("p") ?? [])
      .map((p) => p.kids.map((r) => (r.name === "br" ? " " : (r.at("t")?.text ?? ""))).join(""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  async draw(): Promise<void> {
    await this.background(new Path().rect(0, 0, this.deck.width, this.deck.height), IDENTITY);
    for (const sheet of this.sheets) await this.tree(sheet, sheet.root.at("cSld", "spTree"), IDENTITY, sheet.paint);
  }

  private async background(outline: Path, m: Matrix): Promise<void> {
    const { canvas, width, height } = this.deck;
    const page: Box = { x: 0, y: 0, w: width, h: height };
    const whole = new Path().rect(0, 0, width, height).segments;
    for (const sheet of [this.slide, this.layout, this.master]) {
      const bg = sheet?.root.at("cSld", "bg");
      if (!sheet || !bg) continue;
      const own = fillElement(bg.at("bgPr"));
      const ref = bg.at("bgRef");
      let paint: Paint | null | undefined;
      if (own) paint = await readFill(own, sheet.paint, page);
      else if (ref) {
        // Pictures of a theme's background belong to the theme part.
        const themePart = this.master && this.deck.pkg.relOfType(this.master.part, "theme");
        const ctx: PaintContext = { ...sheet.paint, placeholder: readColour(ref, sheet.paint), image: (blip, box, tiled, soft) => this.deck.pictures.load(themePart ?? sheet.part, blip, box, tiled, soft) };
        paint = await readFill(styleFill(ref, sheet.paint.theme), ctx, page);
        if (paint === undefined && ctx.placeholder) paint = { kind: "solid", colour: ctx.placeholder };
      }
      if (paint) {
        const p = paint;
        canvas.clip(outline.segments, m, () => canvas.fill(whole, IDENTITY, p, page));
      }
      return;
    }
    canvas.fill(outline.segments, m, { kind: "solid", colour: WHITE }, page);
  }

  private async tree(sheet: Sheet, tree: El | undefined, m: Matrix, paint: PaintContext): Promise<void> {
    for (const el of tree?.kids ?? []) {
      if (el.name === "wpc") {
        // A drawing canvas: its shapes are placed from its corner.
        this.fallback = undefined;
        await this.tree(sheet, el, m, paint);
        continue;
      }
      if (!["sp", "wsp", "pic", "cxnSp", "grpSp", "wgp", "graphicFrame"].includes(el.name)) continue;
      const nv = el.kids.find((k) => k.name.startsWith("nv"));
      if (nv?.at("cNvPr")?.bool("hidden")) continue;
      // Placeholders of layouts and masters are only models for those of the slide.
      if (sheet !== this.slide && placeholder(el)) continue;
      if (el.name === "grpSp" || el.name === "wgp") {
        this.fallback = undefined;
        await this.group(sheet, el, m, paint);
        continue;
      }
      try {
        if (el.name === "graphicFrame") await this.frame(sheet, el, m, paint);
        else await this.shape(sheet, el, m, paint);
      } catch (e) {
        // One damaged element does not cost the rest of the deck.
        if (e instanceof OfficeError || e instanceof FontLoadError) throw e;
        this.deck.losses.shapes++;
      }
    }
  }

  private async group(sheet: Sheet, el: El, m: Matrix, paint: PaintContext): Promise<void> {
    const xfrm = el.at("grpSpPr", "xfrm");
    const f = frameOf(xfrm);
    let inner = m;
    if (f && xfrm) {
      const [cx, cy] = [(xfrm.at("chOff")?.num("x") ?? 0) / EMU, (xfrm.at("chOff")?.num("y") ?? 0) / EMU];
      const [cw, ch] = [(xfrm.at("chExt")?.num("cx") ?? 0) / EMU, (xfrm.at("chExt")?.num("cy") ?? 0) / EMU];
      inner = chain(m, f.m, scale(cw > 0 ? f.w / cw : 1, ch > 0 ? f.h / ch : 1), translate(-cx, -cy));
    }
    const fill = fillElement(el.at("grpSpPr"));
    const own = fill && fill.name !== "grpFill" ? { ...paint, groupFill: await readFill(fill, paint, f ?? { w: 1, h: 1 }) } : paint;
    await this.tree(sheet, el, inner, own);
  }

  /** The placeholders a shape takes after, the layout's then the master's. */
  private parents(sheet: Sheet, el: El): El[] {
    const ph = placeholder(el);
    if (!ph || sheet !== this.slide) return [];
    const [type, idx] = [kindOf(ph), ph.str("idx")];
    const same = (a: string, b: string) => a === b || (MASTER_KIND[a] ?? a) === (MASTER_KIND[b] ?? b);
    const tree = this.layout?.root.at("cSld", "spTree");
    const layout =
      (idx !== undefined ? findPlaceholder(tree, (p) => p.str("idx") === idx) : undefined) ??
      findPlaceholder(tree, (p) => kindOf(p) === type && (idx === undefined || type !== "obj")) ??
      (idx === undefined ? findPlaceholder(tree, (p) => same(kindOf(p), type)) : undefined);
    const kind = kindOf((layout && placeholder(layout)) ?? ph);
    const master = findPlaceholder(this.master?.root.at("cSld", "spTree"), (p) => same(kindOf(p), kind === "obj" && type !== "obj" ? type : kind));
    return [layout, master].filter((p): p is El => p !== undefined);
  }

  private text(sheet: Sheet, paint: PaintContext, styles: (El | undefined)[], kind: string | undefined, base: TextBase): TextContext {
    const txStyles = this.master?.root.at("txStyles");
    const known = kind === undefined ? undefined : (MASTER_KIND[kind] ?? kind);
    const master = kind === undefined ? undefined : txStyles?.at(known === "title" ? "titleStyle" : known === "body" ? "bodyStyle" : "otherStyle");
    return {
      paint: { ...paint, placeholder: undefined },
      fonts: this.deck.fonts,
      styles: [...styles, master, this.deck.defaults],
      baseAt: styles.length,
      base,
      slideNumber: this.number,
      link: (id, action) => this.link(sheet.part, id, action),
      linkColour: paint.scheme("hlink"),
    };
  }

  private link(part: string, id: string | undefined, action: string | undefined): { url: string } | { page: number } | undefined {
    const { pages } = this.deck;
    const here = pages.get(this.part) ?? 0;
    const jump = /jump=(\w+)/.exec(action ?? "")?.[1];
    if (jump) {
      const page = { firstslide: 0, lastslide: pages.size - 1, nextslide: here + 1, previousslide: here - 1 }[jump];
      return page !== undefined && page >= 0 && page < pages.size ? { page } : undefined;
    }
    const rel = id ? this.deck.pkg.rels(part).get(id) : undefined;
    if (!rel) return undefined;
    if (!rel.external) {
      const page = pages.get(rel.target);
      return page === undefined ? undefined : { page };
    }
    return /^(https?:\/\/|mailto:)/i.test(rel.target.trim()) ? { url: rel.target.trim() } : undefined;
  }

  private async shape(sheet: Sheet, el: El, outer: Matrix, paint: PaintContext): Promise<void> {
    const { canvas, losses } = this.deck;
    const parents = this.parents(sheet, el);
    const spPr = el.at("spPr");
    const props = [spPr, ...parents.map((p) => p.at("spPr"))];
    const f = frameOf(props.find((p) => p?.at("xfrm", "ext"))?.at("xfrm")) ?? this.fallback;
    if (!f) return;
    const { m, w, h } = settle(multiply(outer, f.m), f.w, f.h);
    const box: Box = { x: 0, y: 0, w, h };
    const style = el.at("style");
    const styleColour = (name: string) => {
      const ref = style?.at(name);
      return ref && readColour(ref, paint);
    };

    const holder = props.find((p) => p?.any("prstGeom", "custGeom"));
    const geometry = shapeGeometry(holder, w, h) ?? { shape: BOX(w, h), known: true };
    if (!geometry.known) losses.shapes++;

    const picture = el.name === "pic" ? el.at("blipFill") : undefined;
    // A shape's own style goes before what its placeholder says.
    const themedFill = styleFill(style?.at("fillRef"), paint.theme);
    const fillHolder = fillElement(spPr) || !themedFill ? props.find((p) => fillElement(p)) : undefined;
    let fill: Paint | null | undefined;
    const effects = this.effects(props, style, paint);
    const softness = (effects?.list.at("softEdge")?.num("rad") ?? 0) / EMU;
    const round = holder?.at("prstGeom")?.str("prst") === "ellipse";
    const soft = softness > 0 && w > 0 && h > 0 ? { x: Math.min(0.5, softness / w), y: Math.min(0.5, softness / h), round } : undefined;
    if (picture) fill = await readFill(picture, paint, box, soft);
    else if (el.name !== "cxnSp") {
      if (fillHolder) fill = await readFill(fillElement(fillHolder), paint, box, soft);
      else if (themedFill) fill = await readFill(themedFill, { ...paint, placeholder: styleColour("fillRef") }, box);
    }
    if (soft && fill) {
      const crop = { l: 0, t: 0, r: 0, b: 0 };
      const small = painted(fill, box);
      if (small) {
        soften(small, { ...soft, crop });
        fill = { kind: "image", image: canvas.writer.add_rgba(small.width, small.height, small.pixels), alpha: 1, crop };
      }
    }
    // A picture's own fill shows through its transparent parts.
    const behind = picture && fillElement(spPr) ? await readFill(fillElement(spPr), paint, box) : undefined;
    const lineRef = style?.at("lnRef");
    const themedLine = (lineRef?.num("idx") ?? 0) > 0 ? paint.theme.styles?.at("lnStyleLst")?.kids[(lineRef?.num("idx") ?? 1) - 1] : undefined;
    const line = await readLine([spPr?.at("ln"), ...(themedLine ? [themedLine] : []), ...parents.map((p) => p.at("spPr", "ln"))], paint, styleColour("lnRef"));

    const outlines = geometry.shape.outlines;
    if (effects) this.around(effects, outlines, m, fill ?? behind, line !== null);
    if (el.bool("useBgFill")) for (const o of outlines) if (o.fill !== "none") await this.background(o.path, m);
    const paintAt = (at: Matrix) => {
      for (const o of outlines) {
        if (o.fill !== "none") {
          if (behind) canvas.fill(o.path.segments, at, behind, box);
          if (fill) canvas.fill(o.path.segments, at, shaded(fill, o.fill), box);
        }
        // An outline would show a hard edge where the shape fades.
        if (line && o.stroke !== false && !soft) canvas.stroke(o.path.segments, at, line);
      }
    };
    const mirror = effects?.list.at("reflection");
    if (mirror) {
      const stretch = Math.abs(mirror.pct("sy") ?? 1);
      const base = h + (mirror.num("dist") ?? 0) / EMU;
      const [from, to] = [mirror.pct("stPos") ?? 0, mirror.pct("endPos") ?? 1];
      const stops = [{ at: from, a: mirror.pct("stA") ?? 1 }, { at: Math.max(from, to), a: mirror.pct("endA") ?? 0 }, ...(to < 1 ? [{ at: 1, a: 0 }] : [])];
      canvas.fade(m, [0, base], [0, base + h * stretch], stops, () => paintAt(chain(m, translate(0, base + h * stretch), scale(1, -stretch))));
    }
    paintAt(m);

    const click = el.kids.find((k) => k.name.startsWith("nv"))?.at("cNvPr", "hlinkClick");
    const target = click && this.link(sheet.part, click.str("r:id"), click.str("action"));
    if (target) canvas.link(m, box, target);

    const body = el.at("txBody");
    const foreign = this.host && el.at("txbx") ? this.host : undefined;
    if (!body && !foreign) return;
    const ph = placeholder(el);
    const kind = ph ? kindOf(parents[0] ? (placeholder(parents[0]) ?? ph) : ph) : undefined;
    const fontRef = style?.at("fontRef");
    const fontIdx = fontRef?.str("idx");
    const base: TextBase = { colour: styleColour("fontRef"), ...(fontIdx === "major" ? { font: "+mj-lt" } : fontIdx === "minor" ? { font: "+mn-lt" } : {}) };
    // SmartArt says where its text goes; other shapes through their outline.
    const own = frameOf(el.at("txXfrm"));
    let [l, t, r, b] = geometry.shape.text ?? [0, 0, w, h];
    let place = m;
    if (own) {
      const s = settle(multiply(outer, own.m), own.w, own.h);
      [place, l, t, r, b] = [s.m, 0, 0, s.w, s.h];
    }
    // Text is never mirrored: undo a flip, moving the text box with it.
    if (place[0] * place[3] - place[1] * place[2] < 0) {
      const width = own ? r : w;
      place = chain(place, translate(width, 0), scale(-1, 1));
      [l, r] = [width - r, width - l];
    }
    const room = { x: l, y: t, w: r - l, h: b - t };
    if (foreign) await foreign.text(el, room, place, base.colour);
    if (!body) return;
    const ctx = this.text(sheet, paint, parents.map((p) => p.at("txBody", "lstStyle")), kind, base);
    await drawBody(canvas, body, [body.at("bodyPr"), ...parents.map((p) => p.at("txBody", "bodyPr"))], ctx, { box: room, m: place });
  }

  /** The effects of a shape, its own or its theme's. */
  private effects(props: (El | undefined)[], style: El | undefined, paint: PaintContext): { list: El; paint: PaintContext } | undefined {
    const ref = style?.at("effectRef");
    const idx = ref?.num("idx") ?? 0;
    const own = (idx > 0 ? props.slice(0, 1) : props).find((p) => p?.at("effectLst"))?.at("effectLst");
    const list = own ?? (idx > 0 ? paint.theme.styles?.at("effectStyleLst")?.kids[idx - 1]?.at("effectLst") : undefined);
    return list && { list, paint: { ...paint, placeholder: ref && readColour(ref, paint) } };
  }

  /** What shows around a shape: its shadow, then its glow. */
  private around({ list, paint }: { list: El; paint: PaintContext }, outlines: Outline[], m: Matrix, fill: Paint | null | undefined, lined: boolean): void {
    const { canvas } = this.deck;
    const solid = fill && !(fill.kind === "solid" && fill.colour.a < 0.5);
    const shadow = list.at("outerShdw");
    const shade = shadow && readColour(shadow, paint);
    if (shadow && shade && solid) {
      const [distance, turn] = [(shadow.num("dist") ?? 0) / EMU, ((shadow.num("dir") ?? 0) / 60_000) * (Math.PI / 180)];
      const away = translate(distance * Math.cos(turn), distance * Math.sin(turn));
      for (const o of outlines) if (o.fill !== "none") canvas.shadow(o.path.segments, multiply(away, m), shade, (shadow.num("blurRad") ?? 0) / EMU);
    }
    const glow = list.at("glow");
    const halo = glow && readColour(glow, paint);
    if (glow && halo && (solid || lined)) {
      // The halo reaches its radius on each side of the outline.
      for (const o of outlines) if (o.fill !== "none" || o.stroke !== false) canvas.shadow(o.path.segments, m, halo, (2 * (glow.num("rad") ?? 0)) / EMU, !solid || o.fill === "none");
    }
  }

  private async frame(sheet: Sheet, el: El, outer: Matrix, paint: PaintContext): Promise<void> {
    const { canvas, pkg, losses, tableStyles } = this.deck;
    const f = frameOf(el.at("xfrm") ?? this.parents(sheet, el)[0]?.at("spPr", "xfrm")) ?? this.fallback;
    const data = el.at("graphic", "graphicData");
    if (!f || !data) return;
    const { m, w, h } = settle(multiply(outer, f.m), f.w, f.h);
    const table = data.at("tbl");
    if (table) {
      await drawTable(canvas, table, tableStyles, m, h, paint, (base) => this.text(sheet, paint, [], "other", base));
      return;
    }
    const chart = data.at("chart")?.str("r:id");
    if (chart) {
      const part = pkg.rels(sheet.part).get(chart)?.target;
      const space = part ? pkg.part(part) : undefined;
      if (space && part) {
        const map = space.at("clrMapOvr");
        const over = pkg.relOfType(part, "themeOverride");
        const theme = over ? new Theme(undefined, pkg.part(over)) : paint.theme;
        const own: PaintContext = { ...paint, ...(map || over ? colourContext(theme, map) : {}), theme, image: (blip, box, tiled, soft) => this.deck.pictures.load(part, blip, box, tiled, soft) };
        const drawn = await drawChart(canvas, space, { w, h }, m, own, this.text({ ...sheet, part }, own, [], undefined, {}), this.host?.number);
        if (!drawn || /surfaceChart|surface3DChart/.test(space.at("chart", "plotArea")?.kids.map((k) => k.name).join() ?? "")) losses.shapes++;
      } else losses.shapes++;
      return;
    }
    const diagram = data.at("relIds");
    if (diagram) {
      const rels = pkg.rels(sheet.part);
      const model = rels.get(diagram.str("r:dm") ?? "")?.target;
      const id = model ? pkg.part(model)?.find("dataModelExt")?.str("relId") : undefined;
      const part = (id ? rels.get(id)?.target : undefined) ?? pkg.relOfType(sheet.part, "diagramDrawing");
      const tree = part ? pkg.part(part)?.at("spTree") : undefined;
      if (tree && part && !this.open.has(part)) {
        const inner: PaintContext = { ...paint, image: (blip, box, tiled, soft) => this.deck.pictures.load(part, blip, box, tiled, soft) };
        this.open.add(part);
        try {
          await this.tree({ part, root: tree, paint: inner }, tree, m, inner);
        } finally {
          this.open.delete(part);
        }
      } else losses.shapes++;
      return;
    }
    const pic = data.at("oleObj", "pic");
    if (pic) {
      // The preview picture of an embedded object, in the frame's place.
      const fill = await readFill(pic.at("blipFill"), paint, { w, h });
      if (fill) canvas.fill(new Path().rect(0, 0, w, h).segments, m, fill, { x: 0, y: 0, w, h });
      return;
    }
    // Older files keep the preview in a drawing of their own (VML), under the object's shape number.
    const old = this.preview(sheet.part, data.at("oleObj")?.str("spid"));
    const shown = old && (await this.deck.pictures.show(old, { w, h }));
    if (!shown) {
      if (!old) losses.shapes++;
      return;
    }
    const crop = { l: 0, t: 0, r: 0, b: 0 };
    const fill: Paint = "drawing" in shown ? { kind: "drawing", drawing: shown.drawing, alpha: 1, crop } : { kind: "image", image: shown.index, alpha: 1, crop };
    canvas.fill(new Path().rect(0, 0, w, h).segments, m, fill, { x: 0, y: 0, w, h });
  }

  /** The picture part the VML shape `id` shows. */
  private preview(part: string, id: string | undefined): string | undefined {
    const { pkg } = this.deck;
    const vml = pkg.relOfType(part, "vmlDrawing");
    if (!vml || !id) return undefined;
    const find = (el: El | undefined): El | undefined => {
      for (const k of el?.kids ?? []) {
        if (k.name === "shape" && (k.str("id") === id || k.str("o:spid") === id)) return k;
        const hit = find(k);
        if (hit) return hit;
      }
      return undefined;
    };
    const rel = pkg.rels(vml).get(find(pkg.part(vml))?.at("imagedata")?.str("o:relid") ?? "");
    return rel && !rel.external ? rel.target : undefined;
  }
}
