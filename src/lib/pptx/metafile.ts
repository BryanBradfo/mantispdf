import type { Colour } from "./colour";
import { readDib, type Dib, type EncodedDib } from "./dib";
import { apply, chain, growth, multiply, scale, translate, type Matrix } from "./matrix";
import { mapSegment, Path, type Segment } from "./path";

/**
 * Windows metafiles (WMF, and the classic records of EMF): a list of GDI drawing calls, replayed here
 * into plain outlines, pictures and lines of text placed in points from the top left of the picture.
 */
export interface MetaPen {
  colour: Colour;
  width: number;
  dash?: number[];
  cap: 0 | 1 | 2;
  join: 0 | 1 | 2;
}
export interface MetaText {
  text: string;
  font: string;
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  colour: Colour;
  /** The reference point, and which part of the line stands on it. */
  x: number;
  y: number;
  align: 0 | 0.5 | 1;
  vertical: "top" | "baseline" | "bottom";
  /** Degrees clockwise. */
  angle: number;
  /** Length the line had, when the file tells it. */
  width?: number;
}
export type MetaImage = Dib | EncodedDib;
export type MetaItem = { clip: readonly Segment[][] } & (
  | { kind: "fill"; path: Segment[]; colour: Colour; winding: boolean; to?: { colour: Colour; vertical: boolean } }
  | { kind: "stroke"; path: Segment[]; pen: MetaPen }
  | { kind: "text"; text: MetaText }
  /** `m` takes the unit square (y down) to the picture's place; `part` is the piece shown, as fractions. */
  | { kind: "image"; image: MetaImage; m: Matrix; part: [number, number, number, number]; alpha: boolean }
);
export interface Metafile {
  width: number;
  height: number;
  items: MetaItem[];
  /** Something in it could not be drawn. */
  incomplete: boolean;
}

const MAX_ITEMS = 100_000;
const MAX_SEGMENTS = 1_000_000;
const BLACK: Colour = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Colour = { r: 1, g: 1, b: 1, a: 1 };
const grey = (v: number): Colour => ({ r: v, g: v, b: v, a: 1 });
const ref = (v: number): Colour => ({ r: (v & 255) / 255, g: ((v >> 8) & 255) / 255, b: ((v >> 16) & 255) / 255, a: 1 });

interface Pen {
  /** Undefined: draws nothing. */
  colour?: Colour;
  width: number;
  /** The width is in the units of the drawing, not of the device. */
  scaled: boolean;
  style: number;
  dash?: number[];
}
interface Brush {
  colour?: Colour;
}
interface Font {
  face: string;
  height: number;
  weight: number;
  escapement: number;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  charset: number;
}
type Gdi = { pen: Pen } | { brush: Brush } | { font: Font } | { other: true };

const BLACK_PEN: Pen = { colour: BLACK, width: 0, scaled: false, style: 0 };
const SYSTEM_FONT: Font = { face: "Arial", height: -12, weight: 400, escapement: 0, italic: false, underline: false, strike: false, charset: 0 };
const STOCK: Record<number, Gdi> = {
  0: { brush: { colour: WHITE } }, 1: { brush: { colour: grey(0.75) } }, 2: { brush: { colour: grey(0.5) } }, 3: { brush: { colour: grey(0.25) } }, 4: { brush: { colour: BLACK } }, 5: { brush: {} },
  6: { pen: { ...BLACK_PEN, colour: WHITE } }, 7: { pen: BLACK_PEN }, 8: { pen: { ...BLACK_PEN, colour: undefined } },
};

interface State {
  pen: Pen;
  brush: Brush;
  font: Font;
  text: Colour;
  back: Colour;
  align: number;
  winding: boolean;
  rop: number;
  x: number;
  y: number;
  clip: readonly Segment[][];
  // How logical units map to the device.
  mode: number;
  world: Matrix;
  windowOrg: [number, number];
  windowExt: [number, number];
  viewOrg: [number, number];
  viewExt: [number, number];
}

const DASHES: Record<number, number[]> = { 1: [4, 2], 2: [1, 1], 3: [4, 2, 1, 2], 4: [4, 2, 1, 2, 1, 2] };
/** Millimetres in one unit of the fixed mapping modes. */
const FIXED: Record<number, number> = { 2: 0.1, 3: 0.01, 4: 0.254, 5: 0.0254, 6: 25.4 / 1440 };

const SRCCOPY = 0xcc0020;
const SRCAND = 0x8800c6;
const SRCPAINT = 0xee0086;
const SRCINVERT = 0x660046;

/** A device context that writes down what it is told to draw. */
class Recorder {
  readonly items: MetaItem[] = [];
  incomplete = false;
  private segments = 0;
  private readonly stack: State[] = [];
  private path: Segment[] | null = null;
  private open = false;
  private done: Segment[] = [];
  /** Counter-clockwise arcs unless told otherwise. */
  clockwise = false;
  s: State = {
    pen: BLACK_PEN, brush: { colour: WHITE }, font: SYSTEM_FONT, text: BLACK, back: WHITE, align: 0, winding: false, rop: 13, x: 0, y: 0, clip: [],
    mode: 1, world: [1, 0, 0, 1, 0, 0], windowOrg: [0, 0], windowExt: [1, 1], viewOrg: [0, 0], viewExt: [1, 1],
  };

  /** `device` takes device pixels to points; `perMm` is pixels in a millimetre. */
  constructor(
    private readonly device: Matrix,
    private readonly perMm: [number, number],
  ) {}

  get full(): boolean {
    return this.items.length >= MAX_ITEMS || this.segments >= MAX_SEGMENTS;
  }

  /** From logical units to points. */
  get m(): Matrix {
    const { mode, world, windowOrg: o, windowExt: e, viewOrg, viewExt } = this.s;
    let [sx, sy] = [1, 1];
    if (mode === 7 || mode === 8) {
      [sx, sy] = [viewExt[0] / (e[0] || 1), viewExt[1] / (e[1] || 1)];
      if (mode === 7) {
        const least = Math.min(Math.abs(sx), Math.abs(sy));
        [sx, sy] = [Math.sign(sx) * least, Math.sign(sy) * least];
      }
    } else if (FIXED[mode]) [sx, sy] = [FIXED[mode] * this.perMm[0], -FIXED[mode] * this.perMm[1]];
    return chain(this.device, translate(viewOrg[0], viewOrg[1]), scale(sx, sy), translate(-o[0], -o[1]), world);
  }

  save(): void {
    if (this.stack.length < 1000) this.stack.push({ ...this.s });
  }
  restore(n: number): void {
    const at = n < 0 ? this.stack.length + n : n - 1;
    if (at < 0 || at >= this.stack.length) return;
    this.s = this.stack[at];
    this.stack.length = at;
  }

  select(o: Gdi | undefined): void {
    if (!o) return;
    if ("pen" in o) this.s.pen = o.pen;
    else if ("brush" in o) this.s.brush = o.brush;
    else if ("font" in o) this.s.font = o.font;
  }

  private add(item: MetaItem): void {
    if (this.full) {
      this.incomplete = true;
      return;
    }
    this.segments += "path" in item ? item.path.length : 1;
    this.items.push(item);
  }

  /** The pen in points; null when it draws nothing. */
  private pen(m: Matrix): MetaPen | null {
    const { pen, rop } = this.s;
    if (!pen.colour || rop === 11) return null;
    const type = pen.style & 15;
    const width = pen.width * growth(pen.scaled ? m : this.device);
    return {
      colour: pen.colour,
      width,
      cap: ([1, 2, 0] as const)[(pen.style >> 8) & 15] ?? 1,
      join: ([1, 2, 0] as const)[(pen.style >> 12) & 15] ?? 1,
      ...(type === 7 && pen.dash ? { dash: pen.dash } : DASHES[type] ? { dash: DASHES[type] } : {}),
    };
  }

  /** Draws an outline given in logical units, or adds it to the path being built. */
  draw(outline: Path, how: { fill?: boolean; stroke?: boolean }): void {
    const m = this.m;
    const path = outline.segments.map((s) => (s[0] === "Z" ? s : mapSegment(s, m)));
    if (this.path) {
      this.segments += path.length;
      if (!this.full) this.path.push(...path);
      else this.incomplete = true;
      this.open = false;
    } else this.paint(path, how, m);
  }

  private paint(path: Segment[], { fill, stroke }: { fill?: boolean; stroke?: boolean }, m: Matrix): void {
    if (path.length === 0) return;
    const { brush, clip, winding, rop } = this.s;
    if (fill && brush.colour && rop !== 11) this.add({ kind: "fill", path, colour: brush.colour, winding, clip });
    const pen = stroke ? this.pen(m) : null;
    if (pen) this.add({ kind: "stroke", path, pen, clip });
  }

  moveTo(x: number, y: number): void {
    [this.s.x, this.s.y] = [x, y];
    this.open = false;
  }

  /** Goes on from the current point with lines or curves in logical units. */
  extend(points: number[], curves: boolean): void {
    if (points.length < 2) return;
    const m = this.m;
    const start = apply(m, this.s.x, this.s.y);
    const more: Segment[] = [];
    const p = (i: number) => apply(m, points[i], points[i + 1]);
    if (curves) for (let i = 0; i + 5 < points.length; i += 6) more.push(["C", ...p(i), ...p(i + 2), ...p(i + 4)]);
    else for (let i = 0; i + 1 < points.length; i += 2) more.push(["L", ...p(i)]);
    if (this.path) {
      if (this.path.length + more.length > MAX_SEGMENTS) this.incomplete = true;
      else this.path.push(...(this.open ? [] : [["M", ...start] as Segment]), ...more);
      this.open = true;
    } else {
      // Lines drawn one after the other join up into one outline.
      const last = this.items[this.items.length - 1];
      const pen = this.pen(m);
      const same = last?.kind === "stroke" && last.clip === this.s.clip && this.open && pen && JSON.stringify(last.pen) === JSON.stringify(pen);
      if (same && !this.full) {
        last.path.push(...more);
        this.segments += more.length;
      } else this.paint([["M", ...start], ...more], { stroke: true }, m);
      this.open = true;
    }
    [this.s.x, this.s.y] = points.slice(-2);
  }

  beginPath(): void {
    this.path = [];
    this.open = false;
  }
  endPath(): void {
    this.done = this.path ?? [];
    this.path = null;
    this.open = false;
  }
  closeFigure(): void {
    if (this.path && this.path.length > 0) this.path.push(["Z"]);
    this.open = false;
  }
  drawPath(how: { fill?: boolean; stroke?: boolean }): void {
    const path = this.done;
    this.done = [];
    this.paint(path, how, this.m);
  }
  clipToPath(mode: number): void {
    this.clip(this.done, mode);
    this.done = [];
  }

  /** Narrows the clip to `outline` (in points); mode 5 puts it in place of the clip there was. */
  clip(outline: Segment[], mode: number): void {
    const { clip } = this.s;
    if (mode === 5) this.s.clip = [outline];
    else if (mode === 1 && clip.length < 32 && JSON.stringify(clip[clip.length - 1]) !== JSON.stringify(outline)) this.s.clip = [...clip, outline];
  }
  clipRect(l: number, t: number, r: number, b: number): void {
    const m = this.m;
    this.clip(new Path().rect(l, t, r - l, b - t).segments.map((s) => (s[0] === "Z" ? s : mapSegment(s, m))), 1);
  }

  /** Arcs, pies and chords: the part of the ellipse in a box between the rays to two points. */
  arc(kind: "arc" | "arcTo" | "chord" | "pie", [l, t, r, b]: number[], [x1, y1, x2, y2]: number[]): void {
    const [cx, cy, rx, ry] = [(l + r) / 2, (t + b) / 2, Math.abs(r - l) / 2, Math.abs(b - t) / 2];
    if (rx === 0 || ry === 0) return;
    const angle = (x: number, y: number) => (Math.atan2(y - cy, x - cx) * 180) / Math.PI;
    const [from, to] = [angle(x1, y1), angle(x2, y2)];
    const m = this.m;
    const positive = m[0] * m[3] - m[1] * m[2] > 0 === this.clockwise;
    let sweep = to - from;
    if (positive) while (sweep <= 0) sweep += 360;
    else while (sweep >= 0) sweep -= 360;
    this.sweep(kind, cx, cy, rx, ry, from, sweep);
  }

  sweep(kind: "arc" | "arcTo" | "chord" | "pie", cx: number, cy: number, rx: number, ry: number, from: number, sweep: number): void {
    // Where the ray at `from` meets the ellipse.
    const [c, s] = [Math.cos((from * Math.PI) / 180), Math.sin((from * Math.PI) / 180)];
    const d = 1 / Math.hypot(c / rx, s / ry);
    const [x, y] = [cx + d * c, cy + d * s];
    if (kind === "arcTo") {
      this.extend([x, y], false);
      const p = new Path().move(x, y).arc(rx, ry, from, sweep);
      this.extend(p.segments.slice(1).flatMap((q) => q.slice(1) as number[]), true);
      return;
    }
    const p = new Path().move(x, y).arc(rx, ry, from, sweep);
    if (kind === "pie") p.line(cx, cy);
    if (kind !== "arc") p.close();
    this.draw(p, kind === "arc" ? { stroke: true } : { fill: true, stroke: true });
  }

  text(text: string, x: number, y: number, advance: number | undefined): void {
    const { font, align, text: colour } = this.s;
    if (align & 1) [x, y] = [this.s.x, this.s.y];
    const clean = text.replace(/[\0-\x1f]+/g, " ");
    const m = this.m;
    const height = Math.abs(font.height) || 12;
    const down = Math.hypot(m[2], m[3]);
    const size = height * down * (font.height > 0 ? 0.87 : 1);
    if (!clean.trim() || size <= 0) return;
    const mirrored = m[0] * m[3] - m[1] * m[2] < 0;
    // Escapement turns counter-clockwise as seen; the base line follows the x axis of the units.
    const angle = (Math.atan2(m[1], m[0]) * 180) / Math.PI - font.escapement / 10 + (mirrored && m[0] < 0 ? 180 : 0);
    const [px, py] = apply(m, x, y);
    const horizontal = align & 6;
    this.add({
      kind: "text",
      clip: this.s.clip,
      text: {
        text: clean,
        font: font.face,
        size,
        bold: font.weight >= 600,
        italic: font.italic,
        underline: font.underline,
        strike: font.strike,
        colour,
        x: px,
        y: py,
        align: horizontal === 6 ? 0.5 : horizontal === 2 ? 1 : 0,
        vertical: (align & 24) === 24 ? "baseline" : align & 8 ? "bottom" : "top",
        angle,
        ...(advance && advance > 0 ? { width: advance * Math.hypot(m[0], m[1]) } : {}),
      },
    });
    if (align & 1 && advance) this.s.x += advance;
  }

  fillRect(x: number, y: number, w: number, h: number, colour: Colour | undefined, to?: { colour: Colour; vertical: boolean }): void {
    if (!colour) return;
    const m = this.m;
    this.add({ kind: "fill", path: new Path().rect(x, y, w, h).segments.map((s) => (s[0] === "Z" ? s : mapSegment(s, m))), colour, winding: false, clip: this.s.clip, ...(to ? { to } : {}) });
  }

  /** A raster operation with no picture: the brush, black or white over a rectangle. */
  pattern(rop: number, x: number, y: number, w: number, h: number): void {
    if (rop === 0xf00021) this.fillRect(x, y, w, h, this.s.brush.colour);
    else if (rop === 0x42) this.fillRect(x, y, w, h, BLACK);
    else if (rop === 0xff0062) this.fillRect(x, y, w, h, WHITE);
  }

  /** Copies the part `src` (x, y, w, h in pixels from the top) of a picture over a rectangle. */
  blit(image: MetaImage | null, rop: number, [x, y, w, h]: number[], src: number[], alpha = false): void {
    if (!image) {
      this.incomplete = true;
      return;
    }
    if (rop === 0xaa0029 || w === 0 || h === 0) return;
    // Masks and what they cut are matched pixel by pixel: only the part in use counts.
    const mixes = rop === SRCAND || rop === SRCPAINT || rop === SRCINVERT;
    if (mixes && !alpha && "pixels" in image) {
      image = cropped(image, src);
      src = [0, 0, image.width, image.height];
    }
    const part: [number, number, number, number] = [src[0] / image.width, src[1] / image.height, src[2] / image.width, src[3] / image.height];
    const m = chain(this.m, translate(x, y), scale(w, h));
    let shown = image;
    if ("pixels" in image && !alpha) {
      if (rop === SRCAND) shown = tinted(image, (v) => [0, 0, 0, 255 - v]);
      else if (rop === SRCPAINT || rop === SRCINVERT) {
        // A picture with a hole: its mask was just drawn at the same place, as the shadow of what follows.
        const last = this.items[this.items.length - 1];
        const mask = last?.kind === "image" && "pixels" in last.image && last.m.every((v, i) => Math.abs(v - m[i]) < 1e-6) ? last.image : null;
        if (mask && masks.has(mask)) {
          this.items.pop();
          shown = cutOut(image, mask);
        } else shown = tinted(image, (v, r, g, b) => [r, g, b, v]);
      } else shown = opaque(image);
      if (rop === SRCAND) masks.add(shown);
    }
    this.add({ kind: "image", image: shown, m, part, alpha, clip: this.s.clip });
  }
}

/** Pictures that stand for the AND mask of the one to come. */
const masks = new WeakSet<MetaImage>();

function tinted(image: Dib, f: (light: number, r: number, g: number, b: number) => [number, number, number, number]): Dib {
  const pixels = new Uint8Array(image.pixels.length);
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b] = [image.pixels[i], image.pixels[i + 1], image.pixels[i + 2]];
    pixels.set(f(Math.round(0.3 * r + 0.59 * g + 0.11 * b), r, g, b), i);
  }
  return { ...image, pixels };
}

function cropped(image: Dib, [x, y, w, h]: number[]): Dib {
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > image.width || y + h > image.height || (w === image.width && h === image.height)) return image;
  const pixels = new Uint8Array(w * h * 4);
  for (let row = 0; row < h; row++) pixels.set(image.pixels.subarray(((y + row) * image.width + x) * 4, ((y + row) * image.width + x + w) * 4), row * w * 4);
  return { ...image, width: w, height: h, pixels };
}

function opaque(image: Dib): Dib {
  const pixels = image.pixels.slice();
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  return { ...image, pixels };
}

/** `image` seen where `mask` (from `tinted`, opaque where the picture shows) is. */
function cutOut(image: Dib, mask: Dib): Dib {
  const pixels = image.pixels.slice();
  for (let y = 0, i = 0; y < image.height; y++) {
    const row = Math.floor((y * mask.height) / image.height) * mask.width;
    for (let x = 0; x < image.width; x++, i += 4) pixels[i + 3] = mask.pixels[(row + Math.floor((x * mask.width) / image.width)) * 4 + 3];
  }
  return { ...image, pixels };
}

/** One colour for a patterned brush. */
function average(image: MetaImage | null): Brush {
  if (!image || !("pixels" in image)) return { colour: grey(0.5) };
  let [r, g, b] = [0, 0, 0];
  const n = image.pixels.length / 4;
  for (let i = 0; i < image.pixels.length; i += 4) [r, g, b] = [r + image.pixels[i], g + image.pixels[i + 1], b + image.pixels[i + 2]];
  return { colour: { r: r / n / 255, g: g / n / 255, b: b / n / 255, a: 1 } };
}
const brushOf = (style: number, colour: number): Brush => (style === 1 ? {} : { colour: style === 2 ? { ...ref(colour), a: 0.35 } : ref(colour) });

const CHARSETS: Record<number, string> = {
  77: "macintosh", 128: "shift_jis", 129: "euc-kr", 134: "gb18030", 136: "big5", 161: "windows-1253", 162: "windows-1254", 163: "windows-1258", 177: "windows-1255", 178: "windows-1256", 186: "windows-1257", 204: "windows-1251",
  222: "windows-874", 238: "windows-1250",
};
function decode(bytes: Uint8Array, charset: number): string {
  // Symbol fonts keep their codes: the font matching turns them into characters.
  if (charset === 2) return Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  return new TextDecoder(CHARSETS[charset] ?? "windows-1252").decode(bytes);
}
const until0 = (s: string) => s.split("\0")[0];

/** Reads a metafile; null when the bytes are none, or say nothing to draw. */
export function readMetafile(bytes: Uint8Array): Metafile | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (bytes.length >= 88 && view.getUint32(0, true) === 1 && view.getUint32(40, true) === 0x464d4520) return finish(readEmf(bytes, view));
    if (bytes.length >= 18 && isWmf(view)) return finish(readWmf(bytes, view));
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
  }
  return null;
}
const isWmf = (v: DataView) => v.getUint32(0, true) === 0x9ac6cdd7 || ((v.getUint16(0, true) === 1 || v.getUint16(0, true) === 2) && v.getUint16(2, true) === 9);
const finish = (m: Metafile) => (m.items.length > 0 && m.width > 0 && m.height > 0 ? m : null);

/** Runs `each` on every record; one that is cut short or broken is skipped. */
function records(next: () => (() => void) | null, r: Recorder): void {
  for (;;) {
    const run = next();
    if (!run || r.full) {
      if (run) r.incomplete = true;
      return;
    }
    try {
      run();
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      r.incomplete = true;
    }
  }
}

const PER_CM = 72 / 2540;

function readEmf(bytes: Uint8Array, view: DataView): Metafile {
  const i32 = (at: number) => view.getInt32(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const f32 = (at: number) => view.getFloat32(at, true);
  // Pixels and hundredths of a millimetre of the device it was drawn for.
  const device = [i32(72) || 1024, i32(76) || 768];
  const mm = [i32(80) || 320, i32(84) || 240];
  const [ux, uy] = [(mm[0] * 100) / device[0], (mm[1] * 100) / device[1]];
  let frame = [i32(24), i32(28), i32(32), i32(36)];
  if (frame[2] <= frame[0] || frame[3] <= frame[1]) frame = [i32(8) * ux, i32(12) * uy, (i32(16) + 1) * ux, (i32(20) + 1) * uy];
  const r = new Recorder(chain(scale(PER_CM, PER_CM), translate(-frame[0], -frame[1]), scale(ux, uy)), [device[0] / mm[0], device[1] / mm[1]]);
  const objects = new Map<number, Gdi>();

  let at = 0;
  records(() => {
    if (at + 8 > bytes.length) return null;
    const [o, type, size] = [at, u32(at), u32(at + 4)];
    if (size < 8 || type === 14) return null;
    at += size;
    const { s } = r;
    const list = (from: number, n: number, short: boolean): number[] => {
      if (n * (short ? 4 : 8) > size) throw new RangeError("points");
      return Array.from({ length: n * 2 }, (_, i) => (short ? view.getInt16(from + 2 * i, true) : i32(from + 4 * i)));
    };
    const box = () => [i32(o + 8), i32(o + 12), i32(o + 16), i32(o + 20)];
    const dib = (table: number): MetaImage | null => {
      const [info, infoSize, bits, bitsSize] = [0, 4, 8, 12].map((d) => u32(table + d));
      if (infoSize === 0 || info + infoSize > size) return null;
      return readDib(bytes.subarray(o + info, o + info + infoSize), bytes.subarray(o + bits, Math.min(o + size, o + bits + bitsSize)));
    };
    /** Rectangles of a region, as an outline in points; regions are in device pixels. */
    const region = (from: number, bytesUsed: number, m: Matrix): Segment[] => {
      const p = new Path();
      const n = Math.min(u32(from + 8), Math.floor((bytesUsed - 32) / 16));
      for (let i = 0; i < n; i++) {
        const q = from + 32 + 16 * i;
        p.rect(i32(q), i32(q + 4), i32(q + 8) - i32(q), i32(q + 12) - i32(q + 4));
      }
      return p.segments.map((g) => (g[0] === "Z" ? g : mapSegment(g, m)));
    };
    const poly = (points: number[], closed: boolean, curves: boolean) => {
      if (points.length < 4) return new Path();
      const p = new Path().move(points[0], points[1]);
      if (curves) for (let i = 2; i + 5 < points.length; i += 6) p.curve(points[i], points[i + 1], points[i + 2], points[i + 3], points[i + 4], points[i + 5]);
      else p.line(...points.slice(2, 60_000));
      if (!curves) for (let i = 60_000; i + 1 < points.length; i += 2) p.line(points[i], points[i + 1]);
      return closed ? p.close() : p;
    };

    return () => {
      switch (type) {
        case 2: case 85:
          return r.draw(poly(list(o + 28, u32(o + 24), type > 80), false, true), { stroke: true });
        case 3: case 86:
          return r.draw(poly(list(o + 28, u32(o + 24), type > 80), true, false), { fill: true, stroke: true });
        case 4: case 87:
          return r.draw(poly(list(o + 28, u32(o + 24), type > 80), false, false), { stroke: true });
        case 5: case 88: case 6: case 89:
          return r.extend(list(o + 28, u32(o + 24), type > 80), type === 5 || type === 88);
        case 7: case 8: case 90: case 91: {
          const [short, closed, n] = [type > 80, type === 8 || type === 91, u32(o + 24)];
          if (n * 4 > size) return;
          const all = new Path();
          let q = o + 32 + 4 * n;
          for (let i = 0; i < n; i++) {
            const count = u32(o + 32 + 4 * i);
            for (const g of poly(list(q, count, short), closed, false).segments) all.segments.push(g);
            q += count * (short ? 4 : 8);
          }
          return r.draw(all, closed ? { fill: true, stroke: true } : { stroke: true });
        }
        case 9: return void (s.windowExt = [i32(o + 8), i32(o + 12)]);
        case 10: return void (s.windowOrg = [i32(o + 8), i32(o + 12)]);
        case 11: return void (s.viewExt = [i32(o + 8), i32(o + 12)]);
        case 12: return void (s.viewOrg = [i32(o + 8), i32(o + 12)]);
        case 15: return r.fillRect(i32(o + 8), i32(o + 12), 1, 1, ref(u32(o + 16)));
        case 17: return void (s.mode = u32(o + 8));
        case 19: return void (s.winding = u32(o + 8) === 2);
        case 20: return void (s.rop = u32(o + 8));
        case 22: return void (s.align = u32(o + 8));
        case 24: return void (s.text = ref(u32(o + 8)));
        case 25: return void (s.back = ref(u32(o + 8)));
        case 27: return r.moveTo(i32(o + 8), i32(o + 12));
        case 30: {
          const [l, t, right, b] = box();
          return r.clipRect(l, t, right, b);
        }
        case 31: case 32: {
          const [xn, xd, yn, yd] = box();
          const key = type === 31 ? "viewExt" : "windowExt";
          if (xd && yd) s[key] = [(s[key][0] * xn) / xd, (s[key][1] * yn) / yd];
          return;
        }
        case 33: return r.save();
        case 34: return r.restore(i32(o + 8));
        case 35: case 36: {
          const m = Array.from({ length: 6 }, (_, i) => f32(o + 8 + 4 * i)) as unknown as Matrix;
          const mode = type === 35 ? 4 : u32(o + 32);
          if (mode === 1) s.world = [1, 0, 0, 1, 0, 0];
          else if (m.every(Number.isFinite)) s.world = mode === 2 ? multiply(s.world, m) : mode === 3 ? multiply(m, s.world) : m;
          return;
        }
        case 37: {
          const id = u32(o + 8);
          return r.select(id >= 0x80000000 ? (STOCK[id - 0x80000000] ?? { font: SYSTEM_FONT }) : objects.get(id));
        }
        case 38: {
          const style = u32(o + 12);
          return void objects.set(u32(o + 8), { pen: { colour: (style & 15) === 5 ? undefined : ref(u32(o + 24)), width: i32(o + 16), scaled: true, style } });
        }
        case 39: return void objects.set(u32(o + 8), { brush: brushOf(u32(o + 12), u32(o + 16)) });
        case 40: return void objects.delete(u32(o + 8));
        case 41: {
          const radius = u32(o + 16);
          if (radius > 0) r.sweep("arcTo", i32(o + 8), i32(o + 12), radius, radius, -f32(o + 20), -f32(o + 24));
          return;
        }
        case 42: case 43: case 44: {
          const [l, t, right, b] = box();
          return r.draw(boxed(type === 42 ? "ellipse" : "rect", l, t, right, b, type === 44 ? [i32(o + 24), i32(o + 28)] : undefined), { fill: true, stroke: true });
        }
        case 45: case 46: case 47: case 55:
          return r.arc(({ 45: "arc", 46: "chord", 47: "pie", 55: "arcTo" } as const)[type], box(), [24, 28, 32, 36].map((d) => i32(o + d)));
        case 54: return r.extend([i32(o + 8), i32(o + 12)], false);
        case 57: return void (r.clockwise = u32(o + 8) === 2);
        case 59: return r.beginPath();
        case 60: return r.endPath();
        case 61: return r.closeFigure();
        case 62: return r.drawPath({ fill: true });
        case 63: return r.drawPath({ fill: true, stroke: true });
        case 64: return r.drawPath({ stroke: true });
        case 67: return r.clipToPath(u32(o + 8));
        case 68: return r.beginPath(), r.endPath();
        case 71: case 74: {
          const brush = type === 71 ? objects.get(u32(o + 28)) : { brush: s.brush };
          const from = type === 71 ? 32 : 28;
          const path = region(o + from, size - from, r.m);
          if (brush && "brush" in brush && brush.brush.colour && path.length > 0) r.items.push({ kind: "fill", path, colour: brush.brush.colour, winding: true, clip: s.clip });
          return;
        }
        case 75: {
          const used = u32(o + 8);
          if (used < 32) s.clip = [];
          else r.clip(region(o + 16, used, chain(scale(PER_CM, PER_CM), translate(-frame[0], -frame[1]), scale(ux, uy))), u32(o + 12));
          return;
        }
        case 76: case 77: case 114: case 116: {
          const dest = [24, 28, 32, 36].map((d) => i32(o + d));
          const rop = u32(o + 40);
          if (u32(o + 88) === 0) return type < 80 ? r.pattern(rop, dest[0], dest[1], dest[2], dest[3]) : undefined;
          const image = dib(o + 84);
          const part = type === 76 ? [i32(o + 44), i32(o + 48), dest[2], dest[3]] : [i32(o + 44), i32(o + 48), i32(o + 100), i32(o + 104)];
          if (type < 80) return r.blit(image, rop, dest, part);
          if (!image || !("pixels" in image)) return r.blit(null, SRCCOPY, dest, part);
          return r.blit(type === 114 ? blended(image, (rop >> 16) & 255, rop >>> 24 === 1) : keyed(image, rop), SRCCOPY, dest, part, true);
        }
        case 80: case 81: {
          const src = [32, 36, 40, 44].map((d) => i32(o + d));
          const dest = [i32(o + 24), i32(o + 28), type === 81 ? i32(o + 72) : src[2], type === 81 ? i32(o + 76) : src[3]];
          if (u32(o + 52) === 0) return type === 81 ? r.pattern(u32(o + 68), dest[0], dest[1], dest[2], dest[3]) : undefined;
          const image = dib(o + 48);
          return r.blit(image, type === 81 ? u32(o + 68) : SRCCOPY, dest, fromTop(image, src));
        }
        case 82: {
          const f = o + 12;
          const face = until0(new TextDecoder("utf-16le").decode(bytes.subarray(f + 28, Math.min(f + 92, o + size))));
          return void objects.set(u32(o + 8), {
            font: { face, height: i32(f), escapement: i32(f + 8), weight: i32(f + 16), italic: bytes[f + 20] !== 0, underline: bytes[f + 21] !== 0, strike: bytes[f + 22] !== 0, charset: bytes[f + 23] },
          });
        }
        case 83: case 84: {
          const [n, from, options, dx] = [u32(o + 44), u32(o + 48), u32(o + 52), u32(o + 72)];
          if (options & 2) {
            const [l, t, right, b] = [56, 60, 64, 68].map((d) => i32(o + d));
            if (right > l && b > t) r.fillRect(l, t, right - l, b - t, s.back);
          }
          const wide = type === 84;
          if (n === 0 || from + n * (wide ? 2 : 1) > size) return;
          // Glyph numbers of a font we do not have say nothing.
          if (options & 16) return void (r.incomplete = true);
          const raw = bytes.subarray(o + from, o + from + n * (wide ? 2 : 1));
          let advance: number | undefined;
          if (dx > 0 && dx + 4 * n <= size) {
            advance = 0;
            for (let i = 0; i < n; i++) advance += i32(o + dx + 4 * i * (options & 0x2000 ? 2 : 1));
          }
          return r.text(wide ? new TextDecoder("utf-16le").decode(raw) : decode(raw, s.font.charset), i32(o + 36), i32(o + 40), advance);
        }
        case 93: case 94: return void objects.set(u32(o + 8), { brush: average(dib(o + 16)) });
        case 95: {
          const [style, brush, n] = [u32(o + 28), u32(o + 36), u32(o + 48)];
          const width = u32(o + 32);
          const scaled = (style & 0xf0000) === 0x10000;
          const dash = (style & 15) === 7 && n > 0 && n <= 16 && width > 0 ? Array.from({ length: n }, (_, i) => u32(o + 52 + 4 * i) / (scaled ? width : 1)) : undefined;
          const solid = brush === 0 || brush === 2;
          return void objects.set(u32(o + 8), { pen: { colour: (style & 15) === 5 || brush === 1 ? undefined : solid ? ref(u32(o + 40)) : average(dib(o + 12)).colour, width, scaled, style, dash } });
        }
        case 108: {
          const [n, options] = [u32(o + 16), u32(o + 20)];
          const from = o + 36 + (options & 0x100 ? 0 : 16);
          const narrow = (options & 0x200) !== 0;
          if (options & 16) return void (r.incomplete = true);
          if (from + n * (narrow ? 1 : 2) > o + size) return;
          return r.text(new TextDecoder(narrow ? "windows-1252" : "utf-16le").decode(bytes.subarray(from, from + n * (narrow ? 1 : 2))), i32(o + 8), i32(o + 12), undefined);
        }
        case 118: {
          const [vertices, count, mode] = [u32(o + 24), u32(o + 28), u32(o + 32)];
          const meshes = o + 36 + 16 * vertices;
          const vertex = (i: number) => {
            const v = o + 36 + 16 * i;
            const c = (d: number) => view.getUint16(v + d, true) / 65280;
            return { x: i32(v), y: i32(v + 4), colour: { r: Math.min(1, c(8)), g: Math.min(1, c(10)), b: Math.min(1, c(12)), a: 1 } };
          };
          if (mode > 1) return void (r.incomplete = true);
          for (let i = 0; i < count && meshes + 8 * i + 8 <= o + size; i++) {
            const [a, b] = [vertex(u32(meshes + 8 * i)), vertex(u32(meshes + 8 * i + 4))];
            r.fillRect(a.x, a.y, b.x - a.x, b.y - a.y, a.colour, { colour: b.colour, vertical: mode === 1 });
          }
          return;
        }
        case 78: case 79: case 56: case 92: case 72: case 73:
          r.incomplete = true;
      }
    };
  }, r);
  return { width: (frame[2] - frame[0]) * PER_CM, height: (frame[3] - frame[1]) * PER_CM, items: r.items, incomplete: r.incomplete };
}

/** A source rectangle counted from the first row stored, as one counted from the top. */
function fromTop(image: MetaImage | null, [x, y, w, h]: number[]): number[] {
  return image && "bottomUp" in image && image.bottomUp ? [x, image.height - y - h, w, h] : [x, y, w, h];
}

function blended(image: Dib, constant: number, own: boolean): Dib {
  const pixels = image.pixels.slice();
  for (let i = 0; i < pixels.length; i += 4) {
    const a = own ? pixels[i + 3] : 255;
    // The colours come already multiplied by their opacity.
    if (own && a > 0) for (let k = 0; k < 3; k++) pixels[i + k] = Math.min(255, Math.round((pixels[i + k] * 255) / a));
    pixels[i + 3] = Math.round((a * constant) / 255);
  }
  return { ...image, pixels };
}
function keyed(image: Dib, colour: number): Dib {
  const pixels = image.pixels.slice();
  for (let i = 0; i < pixels.length; i += 4) pixels[i + 3] = (pixels[i] | (pixels[i + 1] << 8) | (pixels[i + 2] << 16)) === (colour & 0xffffff) ? 0 : 255;
  return { ...image, pixels };
}

function boxed(kind: "rect" | "ellipse", l: number, t: number, r: number, b: number, corner?: number[]): Path {
  [l, r] = [Math.min(l, r), Math.max(l, r)];
  [t, b] = [Math.min(t, b), Math.max(t, b)];
  if (kind === "ellipse") return new Path().ellipse((l + r) / 2, (t + b) / 2, (r - l) / 2, (b - t) / 2);
  const [rx, ry] = corner ? [Math.min(Math.abs(corner[0]) / 2, (r - l) / 2), Math.min(Math.abs(corner[1]) / 2, (b - t) / 2)] : [0, 0];
  if (rx === 0 || ry === 0) return new Path().rect(l, t, r - l, b - t);
  return new Path().move(l, t + ry).arc(rx, ry, 180, 90).line(r - rx, t).arc(rx, ry, 270, 90).line(r, b - ry).arc(rx, ry, 0, 90).line(l + rx, b).arc(rx, ry, 90, 90).close();
}

function readWmf(bytes: Uint8Array, view: DataView): Metafile {
  const i16 = (at: number) => view.getInt16(at, true);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const placeable = u32(0) === 0x9ac6cdd7;
  const start = (placeable ? 22 : 0) + 18;
  let bounds = placeable ? [i16(6), i16(8), i16(10), i16(12)] : null;
  const inch = placeable ? u16(14) || 1440 : 1440;
  if (!bounds || bounds[0] === bounds[2] || bounds[1] === bounds[3]) {
    // No size given: the first window set is the picture.
    let [ox, oy, ex, ey] = [0, 0, 0, 0];
    for (let at = start; at + 6 <= bytes.length && !(ex && ey); at += u32(at) * 2) {
      if (u32(at) < 3) break;
      if (u16(at + 4) === 0x20b) [oy, ox] = [i16(at + 6), i16(at + 8)];
      if (u16(at + 4) === 0x20c) [ey, ex] = [i16(at + 6), i16(at + 8)];
    }
    bounds = [ox, oy, ox + ex, oy + ey];
  }
  const [width, height] = [(Math.abs(bounds[2] - bounds[0]) / inch) * 72, (Math.abs(bounds[3] - bounds[1]) / inch) * 72];
  const r = new Recorder([1, 0, 0, 1, 0, 0], [1, 1]);
  // The window always fills the picture's box.
  Object.assign(r.s, { mode: 8, viewExt: [width, height], windowOrg: [bounds[0], bounds[1]], windowExt: [bounds[2] - bounds[0], bounds[3] - bounds[1]] });
  const objects: (Gdi | undefined)[] = [];
  const create = (o: Gdi) => {
    const free = objects.indexOf(undefined);
    if (free >= 0) objects[free] = o;
    else if (objects.length < 65_536) objects.push(o);
  };

  let at = start;
  records(() => {
    if (at + 6 > bytes.length) return null;
    const [size, type, o] = [u32(at) * 2, u16(at + 4), at + 6];
    if (size < 6 || type === 0) return null;
    const end = Math.min(bytes.length, at + size);
    at += size;
    const { s } = r;
    const words = (from: number, n: number) => {
      if (from + 2 * n > end) throw new RangeError("record");
      return Array.from({ length: n }, (_, i) => i16(from + 2 * i));
    };
    const outline = (points: number[], closed: boolean) => {
      const p = new Path();
      if (points.length < 4) return p;
      p.move(points[0], points[1]);
      for (let i = 2; i + 1 < points.length; i += 2) p.line(points[i], points[i + 1]);
      return closed ? p.close() : p;
    };
    /** Bottom, right, top, left as written, put in reading order. */
    const box = (from: number) => {
      const [b, right, t, l] = words(from, 4);
      return [l, t, right, b];
    };
    /** Height, width, y and x as written. */
    const place = (from: number) => {
      const [h, w, y, x] = words(from, 4);
      return [x, y, w, h];
    };
    const dib = (from: number) => (from < end ? readDib(bytes.subarray(from, end)) : null);
    return () => {
      switch (type) {
        case 0x20b: return void (s.windowOrg = [i16(o + 2), i16(o)]);
        case 0x20c: return void (s.windowExt = [i16(o + 2) || 1, i16(o) || 1]);
        case 0x20f: return void (s.windowOrg = [s.windowOrg[0] + i16(o + 2), s.windowOrg[1] + i16(o)]);
        case 0x410: {
          const [yd, yn, xd, xn] = words(o, 4);
          if (xd && yd) s.windowExt = [(s.windowExt[0] * xn) / xd, (s.windowExt[1] * yn) / yd];
          return;
        }
        case 0x1e: return r.save();
        case 0x127: return r.restore(i16(o));
        case 0x12d: return r.select(objects[u16(o)]);
        case 0x1f0: return void (u16(o) < objects.length && (objects[u16(o)] = undefined));
        case 0x2fa: {
          const style = u16(o);
          return create({ pen: { colour: (style & 15) === 5 ? undefined : ref(u32(o + 6)), width: i16(o + 2), scaled: true, style } });
        }
        case 0x2fc: return create({ brush: brushOf(u16(o), u32(o + 2)) });
        case 0x2fb: {
          const charset = bytes[o + 13];
          const face = until0(decode(bytes.subarray(o + 18, Math.min(end, o + 50)), charset === 2 ? 0 : charset));
          return create({ font: { face, height: i16(o), escapement: i16(o + 4), weight: i16(o + 8), italic: bytes[o + 10] !== 0, underline: bytes[o + 11] !== 0, strike: bytes[o + 12] !== 0, charset } });
        }
        case 0x142: return create({ brush: average(dib(o + 4)) });
        case 0x1f9: return create({ brush: { colour: grey(0.5) } });
        case 0xf7: case 0x6ff: return create({ other: true });
        case 0x12c: return void (s.clip = []);
        case 0x209: return void (s.text = ref(u32(o)));
        case 0x201: return void (s.back = ref(u32(o)));
        case 0x104: return void (s.rop = u16(o));
        case 0x106: return void (s.winding = u16(o) === 2);
        case 0x12e: return void (s.align = u16(o));
        case 0x214: return r.moveTo(i16(o + 2), i16(o));
        case 0x213: return r.extend([i16(o + 2), i16(o)], false);
        case 0x324: return r.draw(outline(words(o + 2, u16(o) * 2), true), { fill: true, stroke: true });
        case 0x325: return r.draw(outline(words(o + 2, u16(o) * 2), false), { stroke: true });
        case 0x538: {
          const n = u16(o);
          const all = new Path();
          let q = o + 2 + 2 * n;
          for (let i = 0; i < n; i++) {
            const count = u16(o + 2 + 2 * i);
            for (const g of outline(words(q, count * 2), true).segments) all.segments.push(g);
            q += count * 4;
          }
          return r.draw(all, { fill: true, stroke: true });
        }
        case 0x41b: case 0x418: {
          const [l, t, right, b] = box(o);
          return r.draw(boxed(type === 0x418 ? "ellipse" : "rect", l, t, right, b), { fill: true, stroke: true });
        }
        case 0x61c: {
          const [l, t, right, b] = box(o + 4);
          return r.draw(boxed("rect", l, t, right, b, [i16(o + 2), i16(o)]), { fill: true, stroke: true });
        }
        case 0x817: case 0x81a: case 0x830: {
          const [y2, x2, y1, x1] = words(o, 4);
          return r.arc(type === 0x817 ? "arc" : type === 0x81a ? "pie" : "chord", box(o + 8), [x1, y1, x2, y2]);
        }
        case 0x41f: return r.fillRect(i16(o + 6), i16(o + 4), 1, 1, ref(u32(o)));
        case 0x416: {
          const [l, t, right, b] = box(o);
          return r.clipRect(l, t, right, b);
        }
        case 0x61d: {
          const [x, y, w, h] = place(o + 4);
          return r.pattern(u32(o), x, y, w, h);
        }
        case 0x521: {
          const n = u16(o);
          const [y, x] = words(o + 2 + n + (n % 2), 2);
          return r.text(decode(bytes.subarray(o + 2, o + 2 + n), s.font.charset), x, y, undefined);
        }
        case 0xa32: {
          const [y, x, n, options] = words(o, 4);
          let from = o + 8;
          if (options & 6) {
            const [l, t, right, b] = words(from, 4);
            if (options & 2 && right > l && b > t) r.fillRect(l, t, right - l, b - t, s.back);
            from += 8;
          }
          if (n <= 0 || from + n > end) return;
          if (options & 16) return void (r.incomplete = true);
          const dx = from + n + (n % 2);
          const advance = dx + 2 * n <= end ? words(dx, n).reduce((a, b) => a + b, 0) : undefined;
          return r.text(decode(bytes.subarray(from, from + n), s.font.charset), x, y, advance);
        }
        case 0x940: {
          // Without a picture the record is just long enough, with one word unused.
          if (size === 24) {
            const [x, y, w, h] = place(o + 10);
            return r.pattern(u32(o), x, y, w, h);
          }
          const [ySrc, xSrc] = words(o + 4, 2);
          const dest = place(o + 8);
          return r.blit(dib(o + 16), u32(o), dest, [xSrc, ySrc, dest[2], dest[3]]);
        }
        case 0xb41: case 0xf43: {
          const q = o + (type === 0xf43 ? 6 : 4);
          const [h, w, y, x] = words(q, 4);
          const image = dib(q + 16);
          return r.blit(image, u32(o), place(q + 8), type === 0xf43 ? fromTop(image, [x, y, w, h]) : [x, y, w, h]);
        }
        case 0xd33: {
          const [ySrc, xSrc] = words(o + 6, 2);
          const dest = place(o + 10);
          const image = dib(o + 18);
          return r.blit(image, SRCCOPY, dest, fromTop(image, [xSrc, ySrc, dest[2], dest[3]]));
        }
        case 0x922: case 0xb23: case 0x548: case 0x228: case 0x12b: case 0x429:
          r.incomplete = true;
      }
    };
  }, r);
  return { width, height, items: r.items, incomplete: r.incomplete };
}
