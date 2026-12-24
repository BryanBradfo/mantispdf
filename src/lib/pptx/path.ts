import { apply, type Matrix } from "./matrix";

export type Segment =
  | readonly ["M" | "L", number, number]
  | readonly ["C", number, number, number, number, number, number]
  | readonly ["Z"];

const RAD = Math.PI / 180;

/** Builds an outline; angles are in degrees, clockwise (the y axis goes down). */
export class Path {
  readonly segments: Segment[] = [];
  private x = 0;
  private y = 0;
  private startX = 0;
  private startY = 0;

  move(x: number, y: number): this {
    this.segments.push(["M", x, y]);
    [this.x, this.y, this.startX, this.startY] = [x, y, x, y];
    return this;
  }
  line(...points: number[]): this {
    for (let i = 0; i + 1 < points.length; i += 2) {
      this.segments.push(["L", points[i], points[i + 1]]);
      [this.x, this.y] = [points[i], points[i + 1]];
    }
    return this;
  }
  curve(x1: number, y1: number, x2: number, y2: number, x: number, y: number): this {
    this.segments.push(["C", x1, y1, x2, y2, x, y]);
    [this.x, this.y] = [x, y];
    return this;
  }
  quad(x1: number, y1: number, x: number, y: number): this {
    const [sx, sy] = [this.x, this.y];
    return this.curve(sx + ((x1 - sx) * 2) / 3, sy + ((y1 - sy) * 2) / 3, x + ((x1 - x) * 2) / 3, y + ((y1 - y) * 2) / 3, x, y);
  }
  /**
   * DrawingML's arcTo: along the ellipse of radii `rx`, `ry` on which the pen now stands at angle
   * `start`, for `sweep` degrees.
   */
  arc(rx: number, ry: number, start: number, sweep: number): this {
    if (sweep === 0 || (rx === 0 && ry === 0)) return this;
    const eccentric = (deg: number) => {
      // The angles are those of the ray from the centre, not of the ellipse's parameter.
      const turns = Math.round(deg / 360) * 360;
      const t = Math.atan2(rx * Math.sin((deg - turns) * RAD), ry * Math.cos((deg - turns) * RAD));
      return rx === 0 || ry === 0 ? deg * RAD : t + turns * RAD;
    };
    const from = eccentric(start);
    let to = eccentric(start + sweep);
    if (Math.abs(sweep) >= 360) to = from + Math.sign(sweep) * 2 * Math.PI;
    else if (sweep > 0 && to < from) to += 2 * Math.PI;
    else if (sweep < 0 && to > from) to -= 2 * Math.PI;
    const [cx, cy] = [this.x - rx * Math.cos(from), this.y - ry * Math.sin(from)];
    const n = Math.max(1, Math.ceil(Math.abs(to - from) / (Math.PI / 2) - 1e-9));
    const step = (to - from) / n;
    const k = (4 / 3) * Math.tan(step / 4);
    for (let i = 0; i < n; i++) {
      const [a, b] = [from + i * step, from + (i + 1) * step];
      const [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
      this.curve(cx + rx * (ca - k * sa), cy + ry * (sa + k * ca), cx + rx * (cb + k * sb), cy + ry * (sb - k * cb), cx + rx * cb, cy + ry * sb);
    }
    return this;
  }
  close(): this {
    this.segments.push(["Z"]);
    [this.x, this.y] = [this.startX, this.startY];
    return this;
  }
  polygon(...points: number[]): this {
    return this.move(points[0], points[1]).line(...points.slice(2)).close();
  }
  rect(x: number, y: number, w: number, h: number): this {
    return this.polygon(x, y, x + w, y, x + w, y + h, x, y + h);
  }
  ellipse(cx: number, cy: number, rx: number, ry: number): this {
    return this.move(cx - rx, cy).arc(rx, ry, 180, 360).close();
  }
}

/** A segment that has points, seen through `m`. */
export function mapSegment(s: Exclude<Segment, readonly ["Z"]>, m: Matrix): Segment {
  if (s[0] === "C") return ["C", ...apply(m, s[1], s[2]), ...apply(m, s[3], s[4]), ...apply(m, s[5], s[6])];
  return [s[0], ...apply(m, s[1], s[2])];
}

/** No page reaches this far; larger numbers would be written with an exponent, which PDF does not know. */
const FAR = 1e6;
/** A matrix as a PDF writes it. */
export const matrixOps = (m: Matrix): string => m.map((v) => (Number.isFinite(v) ? String(+Math.min(FAR, Math.max(-FAR, v)).toFixed(5)).replace(/^(-?)(\d)e-5$/, "$10.0000$2") : "0")).join(" ");
/** Enough decimals for a page, no exponent. */
export function num(v: number): string {
  const r = Math.round(Math.min(FAR, Math.max(-FAR, v)) * 1000) / 1000;
  return Object.is(r, -0) || !Number.isFinite(r) ? "0" : String(r);
}

/** PDF path operators for the outline seen through `m`. */
export function pathOps(segments: readonly Segment[], m: Matrix): string {
  let out = "";
  for (const s of segments) {
    if (s[0] === "Z") out += "h\n";
    else if (s[0] === "C") {
      const p = [apply(m, s[1], s[2]), apply(m, s[3], s[4]), apply(m, s[5], s[6])].flat();
      out += `${p.map(num).join(" ")} c\n`;
    } else {
      const [x, y] = apply(m, s[1], s[2]);
      out += `${num(x)} ${num(y)} ${s[0] === "M" ? "m" : "l"}\n`;
    }
  }
  return out;
}

/** The ends of an open outline and the direction it leaves them in (pointing outward), for arrowheads. */
export function openEnds(segments: readonly Segment[]): { start: [number, number, number]; end: [number, number, number] } | null {
  if (segments.length < 2 || segments.some((s, i) => s[0] === "Z" || (s[0] === "M" && i > 0))) return null;
  const points: [number, number][] = [];
  for (const s of segments) for (let i = 1; i + 1 < s.length; i += 2) points.push([s[i] as number, s[i + 1] as number]);
  const direction = (list: [number, number][]): [number, number, number] => {
    const [x, y] = list[0];
    const other = list.find(([a, b]) => Math.hypot(a - x, b - y) > 1e-6) ?? [x - 1, y];
    return [x, y, Math.atan2(y - other[1], x - other[0])];
  };
  return { start: direction(points), end: direction([...points].reverse()) };
}
