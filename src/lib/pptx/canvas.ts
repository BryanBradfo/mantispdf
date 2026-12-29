import type { SlideWriter } from "mantis-wasm";
import type { Colour } from "./colour";
import type { Drawing } from "./drawing";
import { apply, chain, growth, IDENTITY, multiply, scale, translate, type Matrix } from "./matrix";
import { mapSegment, matrixOps, num, openEnds, Path, pathOps, type Segment } from "./path";

export type Writer = SlideWriter;

export interface Stop {
  at: number;
  colour: Colour;
}

export type Paint =
  | { kind: "solid"; colour: Colour }
  | {
      kind: "gradient";
      stops: Stop[];
      /** Degrees clockwise for a linear gradient, or the centre (0 to 1 in the box) of a radial one. */
      angle?: number;
      scaled?: boolean;
      centre?: [number, number];
    }
  | { kind: "image"; image: number; alpha: number; crop: Crop; tile?: { width: number; height: number; x: number; y: number } }
  | { kind: "drawing"; drawing: Drawing; alpha: number; crop: Crop };

/** Parts of the picture cut off each side, as fractions (negative: room around it). */
export interface Crop {
  l: number;
  t: number;
  r: number;
  b: number;
}

export interface Stroke {
  paint: Paint;
  width: number;
  /** Dash pattern in multiples of the width. */
  dash?: number[];
  cap: 0 | 1 | 2;
  join: 0 | 1 | 2;
  head?: ArrowEnd;
  tail?: ArrowEnd;
}
export interface ArrowEnd {
  type: "triangle" | "stealth" | "diamond" | "oval" | "arrow";
  width: number;
  length: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const rgb = (c: Colour) => `${num(c.r)} ${num(c.g)} ${num(c.b)}`;
export const fillOps = (c: Colour) => `${rgb(c)} rg ${rgb(c)} RG`;

/** The one colour that stands for a paint where a gradient cannot go. */
export function flatColour(paint: Paint): Colour | undefined {
  if (paint.kind === "solid") return paint.colour;
  return paint.kind === "gradient" ? paint.stops[Math.floor(paint.stops.length / 2)]?.colour : undefined;
}

/** Stops from 0 to 1, each a little after the one before (two at one place make a sharp edge). */
export function spread(stops: readonly Stop[]): Stop[] {
  const list = stops.map((s) => ({ ...s, at: Math.min(1, Math.max(0, s.at)) }));
  const [first, last] = [list[0], list[list.length - 1]];
  if (first.at > 0) list.unshift({ ...first, at: 0 });
  if (last.at < 1) list.push({ ...last, at: 1 });
  for (let i = list.length - 2; i >= 0; i--) list[i].at = Math.min(list[i].at, list[i + 1].at - 1e-4);
  const kept = list.filter((s, i) => s.at >= 0 || (list[i + 1]?.at ?? 0) > 0);
  kept[0].at = 0;
  return kept;
}

/** The paint darker (`by` below 0) or lighter; pictures stay as they are. */
export function shade(paint: Paint, by: number): Paint {
  if (by === 0 || paint.kind === "image" || paint.kind === "drawing") return paint;
  const g = (v: number) => (by < 0 ? v * (1 + by) : v + (1 - v) * by);
  const f = (c: Colour): Colour => ({ r: g(c.r), g: g(c.g), b: g(c.b), a: c.a });
  return paint.kind === "solid" ? { ...paint, colour: f(paint.colour) } : { ...paint, stops: paint.stops.map((s) => ({ ...s, colour: f(s.colour) })) };
}

const MAX_TILES = 2500;

/** Draws on the writer's current page in points, the y axis going down from the top left. */
export class Canvas {
  private page: Matrix = IDENTITY;
  /** How much larger than itself all is drawn, lines and text too. */
  private zoom = 1;
  /** Heights of the pages links may point into; `begin` fills them in as it goes. */
  heights: number[] = [];
  private pages = 0;
  constructor(readonly writer: Writer) {}

  begin(width: number, height: number, title: string): void {
    this.writer.begin_page(width, height, title);
    this.page = [1, 0, 0, -1, 0, height];
    this.heights[this.pages++] = height;
  }

  private alpha(fill: number, stroke = fill): string {
    return fill >= 0.9995 && stroke >= 0.9995 ? "" : `/${this.writer.use_alpha(fill, stroke)} gs\n`;
  }

  /** Fills `outline` (seen through `m`); gradients and pictures are placed on `box`. */
  fill(outline: readonly Segment[], m: Matrix, paint: Paint, box: Box, winding = false): void {
    if (outline.length === 0) return;
    const toPage = multiply(this.page, m);
    const path = pathOps(outline, toPage);
    if (paint.kind === "solid") {
      if (paint.colour.a > 0) this.writer.ops(`q\n${this.alpha(paint.colour.a)}${rgb(paint.colour)} rg\n${path}${winding ? "f" : "f*"}\nQ\n`);
    } else if (paint.kind === "gradient") this.writer.ops(`q\n${path}W* n\n${this.gradient(paint, toPage, box)}Q\n`);
    else if (paint.kind === "drawing") {
      const { l, t, r, b } = paint.crop;
      const [kw, kh] = [1 - l - r, 1 - t - b];
      if (kw <= 0 || kh <= 0) return;
      const [w, h] = [box.w / kw, box.h / kh];
      this.group(`${path}W* n\n`, () => paint.drawing.draw(this, chain(m, translate(box.x - l * w, box.y - t * h), scale(w / paint.drawing.width, h / paint.drawing.height)), paint.alpha));
    } else this.writer.ops(`q\n${path}W* n\n${this.picture(paint, toPage, box)}Q\n`);
  }

  private gradient(paint: Extract<Paint, { kind: "gradient" }>, m: Matrix, box: Box): string {
    const { stops } = paint;
    if (stops.length < 2 || box.w <= 0 || box.h <= 0) {
      const c = flatColour(paint);
      if (!c) return "";
      return `${this.alpha(c.a)}${rgb(c)} rg\n${pathOps(new Path().rect(box.x, box.y, box.w, box.h).segments, m)}f\n`;
    }
    const [cx, cy] = [box.x + box.w / 2, box.y + box.h / 2];
    let coords: number[];
    let list = stops;
    if (paint.centre) {
      const [x, y] = [box.x + box.w * paint.centre[0], box.y + box.h * paint.centre[1]];
      const far = Math.max(...[0, 1].flatMap((i) => [0, 1].map((j) => Math.hypot(box.x + box.w * i - x, box.y + box.h * j - y))));
      const [px, py] = apply(m, x, y);
      coords = [px, py, 0, px, py, far * growth(m)];
    } else {
      let t = ((paint.angle ?? 0) * Math.PI) / 180;
      if (paint.scaled) t = Math.atan2(Math.sin(t) * box.h, Math.cos(t) * box.w);
      const half = (Math.abs(box.w * Math.cos(t)) + Math.abs(box.h * Math.sin(t))) / 2;
      const [dx, dy] = [half * Math.cos(t), half * Math.sin(t)];
      coords = [...apply(m, cx - dx, cy - dy), ...apply(m, cx + dx, cy + dy)];
      // The bands stay square to the axis even where the shape is stretched: good enough.
    }
    list = spread(list);
    const first = this.writer.add_shading(Float64Array.from(coords), Float64Array.from(list.flatMap((s) => [s.at, s.colour.r, s.colour.g, s.colour.b])), false);
    let gs = "";
    const opacity = list[0].colour.a;
    if (list.every((s) => s.colour.a === opacity)) gs = this.alpha(opacity);
    else gs = `/${this.writer.use_mask(this.writer.add_shading(Float64Array.from(coords), Float64Array.from(list.flatMap((s) => [s.at, s.colour.a])), true))} gs\n`;
    return `${gs}/${this.writer.use_shading(first)} sh\n`;
  }

  private picture(paint: Extract<Paint, { kind: "image" }>, m: Matrix, box: Box): string {
    const name = this.writer.use_image(paint.image);
    // An image fills the unit square with its first row on top (y = 1).
    const place = (x: number, y: number, w: number, h: number) => `q ${matrixOps(chain(m, translate(x, y), scale(w, h), [1, 0, 0, -1, 0, 1]))} cm /${name} Do Q\n`;
    let out = this.alpha(paint.alpha);
    if (paint.tile && paint.tile.width > 0.5 && paint.tile.height > 0.5) {
      const { width: w, height: h } = paint.tile;
      const [x0, y0] = [box.x + (paint.tile.x % w) - (paint.tile.x > 0 ? w : 0), box.y + (paint.tile.y % h) - (paint.tile.y > 0 ? h : 0)];
      const count = Math.ceil((box.w + w) / w) * Math.ceil((box.h + h) / h);
      if (count <= MAX_TILES) {
        for (let y = y0; y < box.y + box.h; y += h) for (let x = x0; x < box.x + box.w; x += w) out += place(x, y, w, h);
        return out;
      }
    }
    const { l, t, r, b } = paint.crop;
    const [kw, kh] = [1 - l - r, 1 - t - b];
    if (kw <= 0 || kh <= 0) return "";
    const [w, h] = [box.w / kw, box.h / kh];
    return out + place(box.x - l * w, box.y - t * h, w, h);
  }

  stroke(outline: readonly Segment[], m: Matrix, stroke: Stroke): void {
    const colour = flatColour(stroke.paint);
    if (!colour || colour.a <= 0 || outline.length === 0) return;
    const toPage = multiply(this.page, m);
    // Line widths do not follow a group's scale, as in the presentation. Zero means a hairline.
    const width = Math.max(stroke.width, 0.25) * this.zoom;
    const ends = stroke.head || stroke.tail ? openEnds(outline.map((s) => (s[0] === "Z" ? s : mapSegment(s, toPage)))) : null;
    let path = outline.map((s) => (s[0] === "Z" ? s : mapSegment(s, toPage)));
    let heads = "";
    for (const [end, arrow, last] of [[ends?.start, stroke.head, false], [ends?.end, stroke.tail, true]] as const) {
      if (!end || !arrow) continue;
      const drawn = arrowHead(end, arrow, width);
      heads += drawn.ops;
      if (drawn.back > 0) path = shorten(path, end, drawn.back, last);
    }
    const dash = stroke.dash?.length ? `[${stroke.dash.map((d) => num(d * width)).join(" ")}] 0 d ` : "";
    this.writer.ops(
      `q\n${this.alpha(colour.a)}${rgb(colour)} RG ${rgb(colour)} rg ${num(width)} w ${stroke.cap} J ${stroke.join} j ${dash}\n${pathOps(path, IDENTITY)}S\n${dash ? "[] 0 d " : ""}${heads}Q\n`,
    );
  }

  /** A soft shadow: the outline spread in faint layers that add up to it. */
  shadow(outline: readonly Segment[], m: Matrix, colour: Colour, blur: number, hollow = false): void {
    const toPage = multiply(this.page, m);
    const path = pathOps(outline, toPage);
    if (blur < 0.5) {
      this.writer.ops(`q\n${this.alpha(colour.a)}${rgb(colour)} rg\n${path}${hollow ? "n" : "f"}\nQ\n`);
      return;
    }
    const layers = 8;
    const each = 1 - (1 - Math.min(colour.a, 0.98)) ** (1 / layers);
    let ops = `q\n${this.alpha(each)}${fillOps(colour)} 1 j\n`;
    for (let i = layers; i >= 1; i--) ops += `${num((blur * i) / layers)} w\n${path}${hollow ? "S" : "B"}\n`;
    this.writer.ops(`${ops}Q\n`);
  }

  /** Runs `draw` with everything outside `outline` hidden. */
  clip(outline: readonly Segment[], m: Matrix, draw: () => void): void {
    this.group(`${pathOps(outline, multiply(this.page, m))}W n\n`, draw);
  }

  /** Draws with the origin at (x, y) and everything at `k` times its size, line widths and text included. */
  async scaled(x: number, y: number, k: number, draw: () => Promise<void>): Promise<void> {
    const [page, zoom] = [this.page, this.zoom];
    this.page = multiply(page, [k, 0, 0, k, x, y]);
    this.zoom = zoom * k;
    try {
      await draw();
    } finally {
      [this.page, this.zoom] = [page, zoom];
    }
  }

  /** `clip` for a drawing that takes time (pictures to load, text to lay out). */
  async within(outline: readonly Segment[], m: Matrix, draw: () => Promise<void>): Promise<void> {
    this.writer.ops(`q\n${pathOps(outline, multiply(this.page, m))}W n\n`);
    try {
      await draw();
    } finally {
      this.writer.ops("Q\n");
    }
  }

  /** Runs `draw` in a graphics state of its own, closed even when drawing fails. */
  private group(ops: string, draw: () => void): void {
    this.writer.ops(`q\n${ops}`);
    try {
      draw();
    } finally {
      this.writer.ops("Q\n");
    }
  }

  /** Runs `draw` with its opacity going along `stops` from one point to another. */
  fade(m: Matrix, from: [number, number], to: [number, number], stops: { at: number; a: number }[], draw: () => void): void {
    const toPage = multiply(this.page, m);
    const list = spread(stops.map((s) => ({ at: s.at, colour: { r: 0, g: 0, b: 0, a: s.a } })));
    const mask = this.writer.add_shading(Float64Array.from([...apply(toPage, ...from), ...apply(toPage, ...to)]), Float64Array.from(list.flatMap((s) => [s.at, s.colour.a])), true);
    this.group(`/${this.writer.use_mask(mask)} gs\n`, draw);
  }

  /** Draws text in the frame `m`: `draw` gets a function placing a line's baseline in it, with a colour a span, or a run of the line (`runs`). */
  text(m: Matrix, draw: (line: (paragraph: number, line: number, x: number, y: number, colours: Colour[]) => void) => void, runs = false): void {
    const frame = multiply(this.page, m);
    // The glyphs stand upright in a y-up space of their own.
    const upright: Matrix = [frame[0], frame[1], -frame[2], -frame[3], frame[4], frame[5]];
    this.group(`${matrixOps(upright)} cm\n`, () =>
      draw((paragraph, line, x, y, colours) => {
        const ops = colours.map((c) => `${this.alpha(c.a)}${fillOps(c)}`);
        if (runs) this.writer.text_runs(paragraph, line, x, -y, ops);
        else this.writer.text(paragraph, line, x, -y, ops);
      }),
    );
  }

  /** `y`: the height to show on the page, from its top. */
  link(m: Matrix, box: Box, target: { url: string } | { page: number; y?: number }): void {
    const p = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([i, j]) => apply(multiply(this.page, m), box.x + box.w * i, box.y + box.h * j));
    const [xs, ys] = [p.map((q) => q[0]), p.map((q) => q[1])];
    const rect = Float64Array.from([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    if ("url" in target) this.writer.link_url(rect, target.url);
    else if (target.y !== undefined) this.writer.link_place(rect, target.page, this.heights[target.page] - target.y);
    else this.writer.link_page(rect, target.page);
  }
}

/** An arrowhead at a line's end (page space), and how far the line stops before its point. */
function arrowHead([x, y, t]: [number, number, number], arrow: ArrowEnd, width: number): { ops: string; back: number } {
  const unit = Math.max(width, 2);
  const [l, w] = [arrow.length * unit, arrow.width * unit];
  const m: Matrix = [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), x, y];
  const shape = (p: Path) => pathOps(p.segments, m);
  switch (arrow.type) {
    case "triangle":
      return { ops: `${shape(new Path().polygon(0, 0, -l, w / 2, -l, -w / 2))}f\n`, back: l * 0.9 };
    case "stealth":
      return { ops: `${shape(new Path().polygon(0, 0, -l, w / 2, -l * 0.65, 0, -l, -w / 2))}f\n`, back: l * 0.6 };
    case "diamond":
      return { ops: `${shape(new Path().polygon(l / 2, 0, 0, w / 2, -l / 2, 0, 0, -w / 2))}f\n`, back: 0 };
    case "oval":
      return { ops: `${shape(new Path().ellipse(0, 0, l / 2, w / 2))}f\n`, back: 0 };
    case "arrow":
      return { ops: `${shape(new Path().move(-l, w / 2).line(0, 0, -l, -w / 2))}S\n`, back: 0 };
  }
}

/** Pulls the end of a line back so its square end does not show past the arrow's point. */
function shorten(path: Segment[], [x, y, t]: [number, number, number], by: number, last: boolean): Segment[] {
  const at = last ? path.length - 1 : 0;
  const s = path[at];
  const [nx, ny] = [x - by * Math.cos(t), y - by * Math.sin(t)];
  const out = [...path];
  if (s[0] === "C") out[at] = ["C", s[1], s[2], s[3], s[4], nx, ny];
  else if (s[0] !== "Z") out[at] = [s[0], nx, ny];
  return out;
}
