import type { Canvas, Stroke } from "../pptx/canvas";
import type { Colour } from "../pptx/colour";
import { apply, type Matrix } from "../pptx/matrix";
import { Path } from "../pptx/path";
import type { Border } from "./props";

export type Draw = (canvas: Canvas) => void | Promise<void>;

/** Where a bookmark or a heading ended up. */
export interface Place {
  page: number;
  /** From the top of the page. */
  y: number;
}

interface Band {
  x: number;
  y: number;
  w: number;
  h: number;
  colour: Colour;
}

const upright = (m: Matrix) => m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1;

/**
 * What one page shows, noted while the layout is settled and drawn afterwards: grounds and borders
 * first, then the text, so that no ground covers the line before it.
 */
export class Sink {
  private readonly under: (Draw | Band)[] = [];
  private readonly over: Draw[] = [];
  private readonly back: { order: number; draw: Draw }[] = [];
  private readonly front: { order: number; draw: Draw }[] = [];

  constructor(
    readonly page: number,
    private readonly marks: (name: string, place: Place) => void,
    private readonly headings: (title: string, level: number, place: Place) => void,
  ) {}

  /** A floating object, behind everything or over it; `order` ranks those of one side. */
  float(behind: boolean, order: number, draw: Draw): void {
    (behind ? this.back : this.front).push({ order, draw });
  }

  ground(draw: Draw): void {
    this.under.push(draw);
  }
  text(draw: Draw): void {
    this.over.push(draw);
  }

  /** A filled rectangle; those that go on where the last one stops make one, without a seam. */
  fill(m: Matrix, x: number, y: number, w: number, h: number, colour: Colour): void {
    if (w <= 0 || h <= 0) return;
    if (!upright(m)) {
      this.under.push((c) => c.fill(new Path().rect(x, y, w, h).segments, m, { kind: "solid", colour }, { x, y, w, h }));
      return;
    }
    const band: Band = { x: x + m[4], y: y + m[5], w, h, colour };
    const last = this.under[this.under.length - 1];
    if (last && typeof last !== "function" && Math.abs(last.x - band.x) < 0.01 && Math.abs(last.w - w) < 0.01 && Math.abs(last.y + last.h - band.y) < 0.05 && last.colour.r === colour.r && last.colour.g === colour.g && last.colour.b === colour.b && last.colour.a === colour.a) last.h = band.y + h - last.y;
    else this.under.push(band);
  }

  line(m: Matrix, x1: number, y1: number, x2: number, y2: number, border: Border): void {
    this.under.push((c) => {
      for (const { path, stroke } of borderStrokes(x1, y1, x2, y2, border)) c.stroke(path.segments, m, stroke);
    });
  }

  mark(name: string, m: Matrix, y: number): void {
    this.marks(name, { page: this.page, y: apply(m, 0, y)[1] });
  }
  heading(title: string, level: number, m: Matrix, y: number): void {
    this.headings(title, level, { page: this.page, y: apply(m, 0, y)[1] });
  }

  async draw(canvas: Canvas): Promise<void> {
    const ranked = (list: { order: number; draw: Draw }[]) => [...list].sort((a, b) => a.order - b.order);
    for (const { draw } of ranked(this.back)) await draw(canvas);
    for (const d of this.under) {
      if (typeof d === "function") await d(canvas);
      else canvas.fill(new Path().rect(d.x, d.y, d.w, d.h).segments, [1, 0, 0, 1, 0, 0], { kind: "solid", colour: d.colour }, d);
    }
    for (const d of this.over) await d(canvas);
    for (const { draw } of ranked(this.front)) await draw(canvas);
  }
}

const DASHES: Record<string, number[]> = { dotted: [1, 2], dashed: [4, 3], dashSmallGap: [4, 1.5], dotDash: [4, 2, 1, 2], dotDotDash: [4, 2, 1, 2, 1, 2], dashDotStroked: [4, 2, 1, 2] };
/** Lines and gaps of a compound border, as shares of its width. */
const RAILS: Record<string, number[]> = {
  double: [1, 1, 1], triple: [1, 1, 1, 1, 1], thinThickSmallGap: [1, 1, 3], thickThinSmallGap: [3, 1, 1], thinThickThinSmallGap: [1, 1, 3, 1, 1],
  thinThickMediumGap: [1, 2, 3], thickThinMediumGap: [3, 2, 1], thinThickThinMediumGap: [1, 2, 3, 2, 1], thinThickLargeGap: [1, 3, 3], thickThinLargeGap: [3, 3, 1], thinThickThinLargeGap: [1, 3, 3, 3, 1],
};

/** Room a border takes across: for a double line, `width` is that of one of them. */
export function borderSize(b: Border | null | undefined): number {
  if (!b) return 0;
  return b.style === "double" ? b.width * 3 : b.style === "triple" ? b.width * 5 : b.width;
}

export function borderStrokes(x1: number, y1: number, x2: number, y2: number, b: Border): { path: Path; stroke: Stroke }[] {
  const base = { paint: { kind: "solid", colour: b.colour }, join: 0 } as const;
  const rails = Object.prototype.hasOwnProperty.call(RAILS, b.style) ? RAILS[b.style] : undefined;
  const length = Math.hypot(x2 - x1, y2 - y1);
  if (length <= 0) return [];
  if (rails) {
    const size = borderSize(b);
    const unit = size / rails.reduce((a, v) => a + v, 0);
    const [nx, ny] = [-(y2 - y1) / length, (x2 - x1) / length];
    let at = -size / 2;
    return rails.flatMap((r, i) => {
      const middle = at + (r * unit) / 2;
      at += r * unit;
      return i % 2 ? [] : [{ path: new Path().move(x1 + nx * middle, y1 + ny * middle).line(x2 + nx * middle, y2 + ny * middle), stroke: { ...base, width: r * unit, cap: 0 as const } }];
    });
  }
  const dash = Object.prototype.hasOwnProperty.call(DASHES, b.style) ? DASHES[b.style] : undefined;
  const path = new Path().move(x1, y1);
  if (/^(wave|doubleWave)$/.test(b.style)) {
    const n = Math.max(1, Math.round(length / 3));
    for (let i = 1; i <= n; i++) path.line(x1 + ((x2 - x1) * i) / n + (i % 2 ? (y2 - y1) / length : 0), y1 + ((y2 - y1) * i) / n + (i % 2 && i < n ? 1.2 : 0));
  } else path.line(x2, y2);
  return [{ path, stroke: { ...base, width: b.width, cap: dash ? 0 : 2, ...(dash ? { dash } : {}) } }];
}
