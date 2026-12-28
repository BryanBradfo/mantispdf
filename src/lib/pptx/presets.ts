import type { Matrix } from "./matrix";
import { mapSegment, Path } from "./path";

/** One outline of a shape; most shapes have one, 3D-looking ones shade some of theirs. */
export interface Outline {
  path: Path;
  fill?: "none" | "darken" | "darkenLess" | "lighten" | "lightenLess";
  stroke?: false;
}
export interface Shape {
  outlines: Outline[];
  /** Where text goes: left, top, right, bottom. */
  text?: [number, number, number, number];
}
/** Adjust values by name, in the units of the file (usually 100000ths). */
export type Adjust = (name: string, fallback: number) => number;
type Draw = (w: number, h: number, a: Adjust) => Shape;

const COS45 = Math.SQRT1_2;
const pin = (min: number, v: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));
const one = (path: Path, text?: Shape["text"]): Shape => ({ outlines: [{ path }], text });

const polygon =
  (points: (w: number, h: number, a: Adjust) => number[], text?: (w: number, h: number, a: Adjust) => Shape["text"]): Draw =>
  (w, h, a) =>
    one(new Path().polygon(...points(w, h, a)), text?.(w, h, a));

/** The first adjust value as a fraction of the short side, half of it at most. */
const corner = (w: number, h: number, a: Adjust, name = "adj", fallback = 16667) => (Math.min(w, h) * pin(0, a(name, fallback), 50000)) / 100_000;

/** A rectangle whose corners are round (r > 0), snipped (r < 0) or square; clockwise from the top left. */
function corners(w: number, h: number, tl: number, tr: number, br: number, bl: number): Path {
  const p = new Path().move(Math.abs(tl), 0).line(w - Math.abs(tr), 0);
  if (tr > 0) p.arc(tr, tr, 270, 90);
  else p.line(w, -tr);
  p.line(w, h - Math.abs(br));
  if (br > 0) p.arc(br, br, 0, 90);
  else p.line(w + br, h);
  p.line(Math.abs(bl), h);
  if (bl > 0) p.arc(bl, bl, 90, 90);
  else p.line(0, h + bl);
  p.line(0, Math.abs(tl));
  if (tl > 0) p.arc(tl, tl, 180, 90);
  return p.close();
}
const inset = (w: number, h: number, d: number): Shape["text"] => [d, d, w - d, h - d];

/** Points of a regular polygon inscribed in the box, the first one at `start` degrees. */
function regular(n: number, start: number, w: number, h: number): number[] {
  const pts = Array.from({ length: n }, (_, i) => {
    const t = ((start + (i * 360) / n) * Math.PI) / 180;
    return [Math.cos(t), Math.sin(t)];
  });
  const [xs, ys] = [pts.map((p) => p[0]), pts.map((p) => p[1])];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return pts.flatMap(([x, y]) => [((x - x0) / (x1 - x0)) * w, ((y - y0) / (y1 - y0)) * h]);
}

const star =
  (n: number, adj: number): Draw =>
  (w, h, a) => {
    const inner = pin(0, a("adj", adj), 50000) / 50000;
    // Five, six, seven and ten points reach the sides of the box; the others lie on its ellipse.
    const fit = n === 5 || n === 6 || n === 7 || n === 10;
    const points = Array.from({ length: 2 * n }, (_, i) => {
      const t = (-90 + (i * 180) / n) * (Math.PI / 180);
      const r = i % 2 === 0 ? 1 : inner;
      return [r * Math.cos(t), r * Math.sin(t)];
    });
    const outer = points.filter((_, i) => i % 2 === 0);
    const [x1, y0, y1] = [Math.max(...outer.map((p) => p[0])), Math.min(...outer.map((p) => p[1])), Math.max(...outer.map((p) => p[1]))];
    const place = ([x, y]: number[]) => (fit ? [w / 2 + (x / x1) * (w / 2), ((y - y0) / (y1 - y0)) * h] : [(w / 2) * (1 + x), (h / 2) * (1 + y)]);
    const d = 0.5 - (inner * COS45) / 2;
    return one(new Path().polygon(...points.flatMap(place)), [w * d, h * d, w * (1 - d), h * (1 - d)]);
  };

/** A right arrow from the head's size; turned and flipped for the other directions. */
function arrow(length: number, thick: number, short: number, a: Adjust, tail: (dx: number, y0: number, y1: number) => number[]): number[] {
  const shaft = pin(0, a("adj1", 50000), 100000) / 200_000;
  const head = (short * pin(0, a("adj2", 50000), (100_000 * length) / short)) / 100_000;
  const [y0, y1, x] = [thick * (0.5 - shaft), thick * (0.5 + shaft), length - head];
  return [...tail(0, y0, y1), x, y1, x, thick, length, thick / 2, x, 0, x, y0];
}
const flat = (x: number, y0: number, y1: number) => [x, y0, x, y1];

function shaftText(length: number, thick: number, short: number, a: Adjust): [number, number, number, number] {
  const shaft = pin(0, a("adj1", 50000), 100000) / 200_000;
  const head = (short * pin(0, a("adj2", 50000), (100_000 * length) / short)) / 100_000;
  return [0, thick * (0.5 - shaft), length - head + head * 2 * shaft, thick * (0.5 + shaft)];
}

const swap = (p: number[]) => p.map((_, i) => p[i ^ 1]);

const doubleArrow = (l: number, t: number, short: number, a: Adjust): number[] => {
  const shaft = pin(0, a("adj1", 50000), 100000) / 200_000;
  const head = (short * pin(0, a("adj2", 50000), (50_000 * l) / short)) / 100_000;
  const [y0, y1] = [t * (0.5 - shaft), t * (0.5 + shaft)];
  return [0, t / 2, head, 0, head, y0, l - head, y0, l - head, 0, l, t / 2, l - head, t, l - head, y1, head, y1, head, t];
};

function cloud(w: number, h: number): Path {
  // Lobes around the box: centre and radii as fractions of its size, clockwise from the left.
  const lobes = [
    [0.13, 0.42, 0.13, 0.17], [0.27, 0.2, 0.17, 0.17], [0.48, 0.15, 0.13, 0.15], [0.67, 0.14, 0.14, 0.14], [0.85, 0.3, 0.14, 0.18],
    [0.87, 0.58, 0.13, 0.18], [0.71, 0.77, 0.15, 0.17], [0.47, 0.83, 0.16, 0.17], [0.24, 0.79, 0.15, 0.17], [0.11, 0.63, 0.11, 0.15],
  ];
  const at = (i: number, t: number) => [lobes[i][0] + lobes[i][2] * Math.cos(t), lobes[i][1] + lobes[i][3] * Math.sin(t)];
  const outside = (i: number, t: number) =>
    lobes.every((l, j) => {
      const [x, y] = at(i, t);
      return j === i || ((x - l[0]) / l[2]) ** 2 + ((y - l[1]) / l[3]) ** 2 >= 1;
    });
  const p = new Path();
  const outline: number[] = [];
  lobes.forEach((l, i) => {
    const away = Math.atan2(l[1] - 0.5, l[0] - 0.5);
    let [from, to] = [away, away];
    while (from > away - 3 && outside(i, from - 0.03)) from -= 0.03;
    while (to < away + 3 && outside(i, to + 0.03)) to += 0.03;
    for (let k = 0; k <= 12; k++) outline.push(...at(i, from + ((to - from) * k) / 12).map((v, axis) => v * (axis === 0 ? w : h)));
  });
  return p.polygon(...outline);
}

/** A callout's point, from the centre of the box. */
const tip = (w: number, h: number, a: Adjust) => [w / 2 + (w * a("adj1", -20833)) / 100_000, h / 2 + (h * a("adj2", 62500)) / 100_000];

/** The wedge of a rectangular callout inserted on the side nearest the point. */
function wedge(w: number, h: number, a: Adjust, r: number): Path {
  const [x, y] = tip(w, h, a);
  const [dx, dy] = [(x - w / 2) / w, (y - h / 2) / h];
  const vertical = Math.abs(dy) >= Math.abs(dx);
  const near = (d: number) => (d > 0 ? [7 / 12, 5 / 6] : [1 / 6, 5 / 12]);
  const [n0, n1] = near(vertical ? dx : dy);
  const side = vertical ? (dy > 0 ? "bottom" : "top") : dx > 0 ? "right" : "left";
  const p = new Path().move(r, 0);
  if (side === "top") p.line(w * n0, 0, x, y, w * n1, 0);
  p.line(w - r, 0).arc(r, r, 270, 90);
  if (side === "right") p.line(w, h * n0, x, y, w, h * n1);
  p.line(w, h - r).arc(r, r, 0, 90);
  if (side === "bottom") p.line(w * n1, h, x, y, w * n0, h);
  p.line(r, h).arc(r, r, 90, 90);
  if (side === "left") p.line(0, h * n1, x, y, 0, h * n0);
  return p.line(0, r).arc(r, r, 180, 90).close();
}

const open = (path: Path): Outline => ({ path, fill: "none" });
const area = (path: Path, fill?: Outline["fill"]): Outline => ({ path, fill, stroke: false });

/** A side bracket: filled without its outline, then drawn open. */
const bracket =
  (draw: (w: number, h: number, a: Adjust, whole?: boolean) => Path, text: (w: number, h: number, a: Adjust) => Shape["text"]): Draw =>
  (w, h, a) => ({ outlines: [area(draw(w, h, a, true)), open(draw(w, h, a))], text: text(w, h, a) });

function brace(w: number, h: number, a: Adjust, left: boolean): Path {
  const s = Math.min(w, h);
  const y2 = (h * pin(0, a("adj2", 50000), 100000)) / 100_000;
  const r = Math.min((s * pin(0, a("adj1", 8333), 100000)) / 100_000, y2 / 2, (h - y2) / 2);
  const m = w / 2;
  return left
    ? new Path().move(w, h).arc(m, r, 90, 90).line(m, y2 + r).arc(m, r, 0, -90).arc(m, r, 90, -90).line(m, r).arc(m, r, 180, 90)
    : new Path().move(0, 0).arc(m, r, 270, 90).line(m, y2 - r).arc(m, r, 180, -90).arc(m, r, 270, -90).line(m, h - r).arc(m, r, 0, 90);
}

/** Adjust angles are in 60000ths of a degree. */
const angle = (a: Adjust, name: string, fallback: number) => (((a(name, fallback) / 60_000) % 360) + 360) % 360;
const onEllipse = (w: number, h: number, deg: number): [number, number] => {
  const t = Math.atan2((w / 2) * Math.sin((deg * Math.PI) / 180), (h / 2) * Math.cos((deg * Math.PI) / 180));
  return [(w / 2) * (1 + Math.cos(t)), (h / 2) * (1 + Math.sin(t))];
};
const sweepBetween = (from: number, to: number) => (((to - from) % 360) + 360) % 360 || 360;

const ellipseText = (w: number, h: number): Shape["text"] => [w * (0.5 - COS45 / 2), h * (0.5 - COS45 / 2), w * (0.5 + COS45 / 2), h * (0.5 + COS45 / 2)];
const ellipse: Draw = (w, h) => one(new Path().ellipse(w / 2, h / 2, w / 2, h / 2), ellipseText(w, h));
const rect: Draw = (w, h) => one(new Path().rect(0, 0, w, h));
const line: Draw = (w, h) => ({ outlines: [open(new Path().move(0, 0).line(w, h))] });
const diamond = polygon((w, h) => [0, h / 2, w / 2, 0, w, h / 2, w / 2, h], (w, h) => [w / 4, h / 4, (w * 3) / 4, (h * 3) / 4]);

const can: Draw = (w, h, a) => {
  const r = (Math.min(w, h) * pin(0, a("adj", 25000), (50000 * h) / Math.min(w, h))) / 200_000;
  const body = () => new Path().move(0, r).arc(w / 2, r, 180, -180).line(w, h - r).arc(w / 2, r, 0, 180).close();
  const lid = () => new Path().ellipse(w / 2, r, w / 2, r);
  return { outlines: [{ path: body() }, { path: lid(), fill: "lighten" }], text: [0, 2 * r, w, h - r] };
};

const plusOutline = (w: number, h: number, x: number, y: number) => [0, y, x, y, x, 0, w - x, 0, w - x, y, w, y, w, h - y, w - x, h - y, w - x, h, x, h, x, h - y, 0, h - y];

function wavy(w: number, h: number, a: Adjust, bottomOnly: boolean): Path {
  const dy = (h * pin(0, a("adj1", 12500), 20000)) / 100_000;
  const [t, b] = [dy, h - dy];
  const d = (dy * 10) / 3;
  const p = new Path().move(0, bottomOnly ? 0 : t);
  if (bottomOnly) p.line(w, 0);
  else p.curve(w / 3, t - d, (w * 2) / 3, t + d, w, t);
  return p.line(w, b).curve((w * 2) / 3, b + d, w / 3, b - d, 0, b).close();
}

const connector =
  (points: (w: number, h: number, a: Adjust) => number[]): Draw =>
  (w, h, a) => {
    const [x, y, ...rest] = points(w, h, a);
    return { outlines: [open(new Path().move(x, y).line(...rest))] };
  };
const at = (a: Adjust, n: number) => a(`adj${n}`, 50000) / 100_000;

/** A gear of `n` teeth. */
const gear =
  (n: number): Draw =>
  (w, h) => {
    const pts: number[] = [];
    for (let i = 0; i < n; i++) {
      for (const [f, r] of [[-0.3, 0.76], [-0.17, 1], [0.17, 1], [0.3, 0.76]]) {
        const t = ((-90 + ((i + f) * 360) / n) * Math.PI) / 180;
        pts.push((w / 2) * (1 + r * Math.cos(t)), (h / 2) * (1 + r * Math.sin(t)));
      }
    }
    return one(new Path().polygon(...pts), [w * 0.25, h * 0.25, w * 0.75, h * 0.75]);
  };

function bentArrow(w: number, h: number, a: Adjust): Path {
  const s = Math.min(w, h);
  const a2 = pin(0, a("adj2", 25000), 50000);
  const half = (s * pin(0, a("adj1", 25000), 2 * a2)) / 200_000;
  const wing = (s * a2) / 100_000;
  const head = (s * pin(0, a("adj3", 25000), 50000)) / 100_000;
  const r = Math.min((s * pin(0, a("adj4", 43750), 100000)) / 100_000, w - head, h - wing + half);
  const inner = Math.max(r - 2 * half, 0);
  const x = w - head;
  return new Path()
    .move(0, h).line(0, wing - half + r).arc(r, r, 180, 90).line(x, wing - half, x, 0, w, wing, x, 2 * wing, x, wing + half, 2 * half + inner, wing + half)
    .arc(inner, inner, 270, -90).line(2 * half, h).close();
}

function uturn(w: number, h: number, a: Adjust): Path {
  const s = Math.min(w, h);
  const a2 = pin(0, a("adj2", 25000), 25000);
  const t = (s * pin(0, a("adj1", 25000), 2 * a2)) / 100_000;
  const wing = (s * a2) / 100_000;
  const head = (s * a("adj3", 25000)) / 100_000;
  const bottom = (h * pin(0, a("adj5", 75000), 100000)) / 100_000;
  const right = w - wing + t / 2;
  const r = Math.min((s * pin(0, a("adj4", 43750), 100000)) / 100_000, right / 2);
  const ri = Math.max(r - t, 0);
  const y = bottom - head;
  return new Path()
    .move(0, h).line(0, r).arc(r, r, 180, 90).line(right - r, 0).arc(r, r, 270, 90).line(right, y, w, y, w - wing, bottom, w - 2 * wing, y, right - t, y, right - t, t + ri)
    .arc(ri, ri, 0, -90).line(t + ri, t).arc(ri, ri, 270, -90).line(t, h).close();
}

/** A shape drawn in another one's mirror: left to right, upside down, or across the diagonal. */
const mirrored =
  (draw: Draw, way: "x" | "y" | "diagonal"): Draw =>
  (w, h, a) => {
    const m: Matrix = way === "x" ? [-1, 0, 0, 1, w, 0] : way === "y" ? [1, 0, 0, -1, 0, h] : [0, 1, 1, 0, 0, 0];
    const { outlines, text } = way === "diagonal" ? draw(h, w, a) : draw(w, h, a);
    const flip = (path: Path) => {
      const p = new Path();
      p.segments.push(...path.segments.map((s) => (s[0] === "Z" ? s : mapSegment(s, m))));
      return p;
    };
    const [l, t, r, b] = text ?? [0, 0, w, h];
    return {
      outlines: outlines.map((o) => ({ ...o, path: flip(o.path) })),
      text: way === "x" ? [w - r, t, w - l, b] : way === "y" ? [l, h - b, r, h - t] : [t, l, b, r],
    };
  };

/** A text box with a line to a point; `points` are the file's defaults, y before x. */
const lineCallout =
  (points: number[], look: { border?: boolean; accent?: boolean } = {}): Draw =>
  (w, h, a) => {
    const at = points.map((v, i) => (a(`adj${i + 1}`, v) * (i % 2 ? w : h)) / 100_000);
    const p = new Path().move(at[1], at[0]);
    for (let i = 2; i < at.length; i += 2) p.line(at[i + 1], at[i]);
    const box = new Path().rect(0, 0, w, h);
    return { outlines: [look.border ? { path: box } : area(box), open(p), ...(look.accent ? [open(new Path().move(at[1], 0).line(at[1], h))] : [])] };
  };
const LINE1 = [18750, -8333, 112500, -38333];
const LINE2 = [18750, -8333, 18750, -16667, 112500, -46667];
const LINE3 = [18750, -8333, 18750, -16667, 100000, -16667, 112963, -8333];

/** A band that comes round from the back and ends in an arrow. */
const curvedRightArrow: Draw = (w, h, a) => {
  const s = Math.min(w, h) / 100_000;
  const wide = s * pin(0, a("adj2", 50000), (50_000 * h) / Math.min(w, h));
  const thick = Math.min(wide, s * pin(0, a("adj1", 25000), 100_000));
  const ry = Math.max(0, h / 2 - (thick + wide) / 4);
  const x = w - pin(0, s * a("adj3", 25000), w);
  const turn = (Math.asin(pin(0, 1 - x / w, 1)) * 180) / Math.PI;
  const edge = (drop: number, from: number, to: number) => Array.from({ length: 25 }, (_, i) => {
    const t = ((from + ((to - from) * i) / 24) * Math.PI) / 180;
    return [w + w * Math.cos(t), ry + drop + ry * Math.sin(t)];
  }).flat();
  const y = edge(0, 180, 90 + turn)[49];
  const wing = (wide - thick) / 2;
  return {
    outlines: [
      { path: new Path().polygon(...edge(0, 180, 270), ...edge(thick, 270, 180)), fill: "darkenLess" },
      { path: new Path().polygon(...edge(0, 180, 90 + turn), x, y - wing, w, h - wide / 2, x, y + thick + wing, ...edge(thick, 90 + turn, 180)) },
    ],
  };
};

const verticalScroll: Draw = (w, h, a) => {
  const d = corner(w, h, a, "adj", 12500);
  const [r, q] = [d / 2, d / 4];
  return {
    outlines: [
      { path: new Path().move(r, h).arc(r, r, 90, 180).line(d, h - d, d, r).arc(r, r, 180, 90).line(w - r, 0).arc(r, r, 270, 180).line(w - d, d, w - d, h - r).arc(r, r, 0, 90).close() },
      area(new Path().move(d + r, 0).arc(r, r, 270, 180).arc(q, q, 90, 180).line(2 * d, r).arc(r, r, 0, -90).close().move(r, h - d).arc(q, q, 270, 180).line(d, h - r).arc(r, r, 0, 90).arc(r, r, 90, 180).close(), "darkenLess"),
      open(new Path().move(d + r, 0).arc(r, r, 270, 180).arc(q, q, 90, 180).line(2 * d, r).move(w - d, d).line(d + r, d).move(r, h - d).arc(q, q, 270, 180).line(d, h - r).move(d, h - d).line(d, h - r).arc(r, r, 0, 90)),
    ],
    text: [d, d, w - d, h - r],
  };
};

/** A ribbon that sags in the middle. */
const ellipseRibbon: Draw = (w, h, a) => {
  const drop = (h * pin(0, a("adj1", 25000), 100_000)) / 100_000;
  const half = (w * pin(25_000, a("adj2", 50000), 75_000)) / 200_000;
  const sag = Math.min(h - drop, (h * pin(0, a("adj3", 12500), 100_000)) / 100_000);
  const tall = h - drop - sag;
  const edge = (from: number, to: number, y: number) => Array.from({ length: 17 }, (_, i) => {
    const x = from + ((to - from) * i) / 16;
    return [x, y + (sag * 4 * x * (w - x)) / (w * w)];
  }).flat();
  const [x1, x2, fold] = [w / 2 - half, w / 2 + half, w / 8];
  const tail = (out: number, end: number, notch: number) => ({ path: new Path().polygon(...edge(out, end, 0), ...edge(end, out, tall), ...edge(notch, notch, tall / 2).slice(0, 2)) });
  return {
    outlines: [
      tail(0, x1 + fold, fold), tail(w, x2 - fold, w - fold),
      { path: new Path().polygon(...edge(x1, x1 + fold, tall), ...edge(x1 + fold, x1, drop + tall).slice(-2)), fill: "darkenLess" },
      { path: new Path().polygon(...edge(x2, x2 - fold, tall), ...edge(x2 - fold, x2, drop + tall).slice(-2)), fill: "darkenLess" },
      { path: new Path().polygon(...edge(x1, x2, drop), ...edge(x2, x1, drop + tall)) },
    ],
    text: [x1, drop + sag, x2, h - sag],
  };
};

const chartMark = (lines: (w: number, h: number) => Path): Draw => (w, h) => ({ outlines: [area(new Path().rect(0, 0, w, h)), open(lines(w, h))] });

/** A button with a sign in its middle; the sign is drawn in a square of side 1. */
const button =
  (sign?: (p: Path, x: (v: number) => number, y: (v: number) => number, k: number) => Path, lines?: typeof sign): Draw =>
  (w, h) => {
    const k = Math.min(w, h) * 0.75;
    const [x, y] = [(v: number) => w / 2 + (v - 0.5) * k, (v: number) => h / 2 + (v - 0.5) * k];
    return {
      outlines: [
        { path: new Path().rect(0, 0, w, h) },
        ...(sign ? [{ path: sign(new Path(), x, y, k), fill: "darken" as const }] : []),
        ...(lines ? [open(lines(new Path(), x, y, k))] : []),
      ],
    };
  };
const mark = (...points: number[]) => (p: Path, x: (v: number) => number, y: (v: number) => number) => p.polygon(...points.map((v, i) => (i % 2 ? y(v) : x(v))));

const circularArrow: Draw = (w, h, a) => {
  const s = Math.min(w, h);
  const thick = (s * pin(0, a("adj1", 12500), 25000)) / 100_000;
  const [from, to] = [angle(a, "adj4", 10800000), angle(a, "adj3", 20457681)];
  const wing = (s * pin(0, a("adj5", 12500), 25000)) / 100_000;
  const [rx, ry] = [w / 2 - wing, h / 2 - wing];
  const mid = (deg: number, d: number): [number, number] => {
    const t = (deg * Math.PI) / 180;
    return [w / 2 + (rx + d) * Math.cos(t), h / 2 + (ry + d) * Math.sin(t)];
  };
  const pts: number[] = [];
  const sweep = sweepBetween(from, to);
  const head = Math.min(sweep, (wing / Math.max(1, (rx + ry) / 2)) * 57.3 * 1.4);
  for (let i = 0; i <= 40; i++) pts.push(...mid(from + ((sweep - head / 2) * i) / 40, thick / 2));
  pts.push(...mid(to - head / 2, wing), ...mid(to + head / 2, 0), ...mid(to - head / 2, -wing));
  for (let i = 40; i >= 0; i--) pts.push(...mid(from + ((sweep - head / 2) * i) / 40, -thick / 2));
  return one(new Path().polygon(...pts));
};

export const PRESETS: Record<string, Draw> = {
  rect,
  line,
  straightConnector1: line,
  lineInv: (w, h) => ({ outlines: [open(new Path().move(0, h).line(w, 0))] }),
  bentConnector2: connector((w, h) => [0, 0, w, 0, w, h]),
  bentConnector3: connector((w, h, a) => [0, 0, w * at(a, 1), 0, w * at(a, 1), h, w, h]),
  bentConnector4: connector((w, h, a) => [0, 0, w * at(a, 1), 0, w * at(a, 1), h * at(a, 2), w, h * at(a, 2), w, h]),
  bentConnector5: connector((w, h, a) => [0, 0, w * at(a, 1), 0, w * at(a, 1), h * at(a, 2), w * at(a, 3), h * at(a, 2), w * at(a, 3), h, w, h]),
  curvedConnector2: (w, h) => ({ outlines: [open(new Path().move(0, 0).curve(w / 2, 0, w, h / 2, w, h))] }),
  curvedConnector3: (w, h, a) => {
    const x = w * at(a, 1);
    return { outlines: [open(new Path().move(0, 0).curve(x / 2, 0, x, h / 4, x, h / 2).curve(x, (h * 3) / 4, (x + w) / 2, h, w, h))] };
  },
  curvedConnector4: (w, h, a) => {
    const [x, y] = [w * at(a, 1), h * at(a, 2)];
    return { outlines: [open(new Path().move(0, 0).curve(x / 2, 0, x, y / 4, x, y / 2).curve(x, y, w, y, w, (y + h) / 2).line(w, h))] };
  },
  curvedConnector5: (w, h, a) => {
    const [x, y, z] = [w * at(a, 1), h * at(a, 2), w * at(a, 3)];
    return { outlines: [open(new Path().move(0, 0).curve(x / 2, 0, x, y / 4, x, y / 2).curve(x, y, z, y, z, (y + h) / 2).curve(z, h, (z + w) / 2, h, w, h))] };
  },

  roundRect: (w, h, a) => {
    const r = corner(w, h, a);
    return one(corners(w, h, r, r, r, r), inset(w, h, r * (1 - COS45)));
  },
  round1Rect: (w, h, a) => one(corners(w, h, 0, corner(w, h, a), 0, 0)),
  round2SameRect: (w, h, a) => {
    const [r, s] = [corner(w, h, a, "adj1"), corner(w, h, a, "adj2", 0)];
    return one(corners(w, h, r, r, s, s));
  },
  round2DiagRect: (w, h, a) => {
    const [r, s] = [corner(w, h, a, "adj1"), corner(w, h, a, "adj2", 0)];
    return one(corners(w, h, r, s, r, s), inset(w, h, Math.max(r, s) * (1 - COS45)));
  },
  snip1Rect: (w, h, a) => one(corners(w, h, 0, -corner(w, h, a), 0, 0)),
  snip2SameRect: (w, h, a) => {
    const [r, s] = [corner(w, h, a, "adj1"), corner(w, h, a, "adj2", 0)];
    return one(corners(w, h, -r, -r, -s, -s));
  },
  snip2DiagRect: (w, h, a) => {
    const [r, s] = [corner(w, h, a, "adj1", 0), corner(w, h, a, "adj2")];
    return one(corners(w, h, -r, -s, -r, -s));
  },
  snipRoundRect: (w, h, a) => one(corners(w, h, corner(w, h, a, "adj1"), -corner(w, h, a, "adj2"), 0, 0)),
  plaque: (w, h, a) => {
    const r = corner(w, h, a);
    const p = new Path().move(0, r).arc(r, r, 90, -90).line(w - r, 0).arc(r, r, 180, -90).line(w, h - r).arc(r, r, 270, -90).line(r, h).arc(r, r, 0, -90).close();
    return one(p, inset(w, h, r * COS45));
  },

  ellipse,
  triangle: (w, h, a) => {
    const x = (w * pin(0, a("adj", 50000), 100000)) / 100_000;
    return one(new Path().polygon(0, h, x, 0, w, h), [x / 2, h / 2, x / 2 + w / 2, h]);
  },
  rtTriangle: polygon((w, h) => [0, h, 0, 0, w, h], (w, h) => [w / 12, (h * 7) / 12, (w * 7) / 12, (h * 11) / 12]),
  diamond,
  parallelogram: (w, h, a) => {
    const s = Math.min(w, h);
    const x = (s * pin(0, a("adj", 25000), (100_000 * w) / s)) / 100_000;
    const d = (x / w) * 0.5 + 1 / 12;
    return one(new Path().polygon(0, h, x, 0, w, 0, w - x, h), [w * d, h * d, w * (1 - d), h * (1 - d)]);
  },
  trapezoid: (w, h, a) => {
    const s = Math.min(w, h);
    const x = (s * pin(0, a("adj", 25000), (50000 * w) / s)) / 100_000;
    return one(new Path().polygon(0, h, x, 0, w - x, 0, w, h), [(x * 2) / 3, ((h / 3) * x * 2) / w, w - (x * 2) / 3, h]);
  },
  nonIsoscelesTrapezoid: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    return one(new Path().polygon(0, h, s * a("adj1", 25000), 0, w - s * a("adj2", 25000), 0, w, h));
  },
  pentagon: polygon((w, h) => regular(5, -90, w, h), (w, h) => [w * 0.19, h * 0.24, w * 0.81, h]),
  hexagon: (w, h, a) => {
    const s = Math.min(w, h);
    const x = (s * pin(0, a("adj", 25000), (50000 * w) / s)) / 100_000;
    return one(new Path().polygon(0, h / 2, x, 0, w - x, 0, w, h / 2, w - x, h, x, h), [x * 0.7, h * 0.15, w - x * 0.7, h * 0.85]);
  },
  heptagon: polygon((w, h) => regular(7, -90, w, h), (w, h) => [w * 0.1, h * 0.2, w * 0.9, h * 0.82]),
  octagon: (w, h, a) => {
    const d = corner(w, h, a, "adj", 29289);
    return one(corners(w, h, -d, -d, -d, -d), inset(w, h, d / 2));
  },
  decagon: polygon((w, h) => regular(10, 0, w, h), (w, h) => [w * 0.12, h * 0.14, w * 0.88, h * 0.86]),
  dodecagon: polygon((w, h) => regular(12, 15, w, h), (w, h) => [w * 0.13, h * 0.13, w * 0.87, h * 0.87]),
  plus: (w, h, a) => {
    const d = corner(w, h, a, "adj", 25000);
    return one(new Path().polygon(...plusOutline(w, h, d, d)), w > h ? [0, d, w, h - d] : [d, 0, w - d, h]);
  },
  star4: star(4, 12500), star5: star(5, 19098), star6: star(6, 28868), star7: star(7, 34601), star8: star(8, 37500), star10: star(10, 42533),
  star12: star(12, 37500), star16: star(16, 37500), star24: star(24, 37500), star32: star(32, 37500),
  irregularSeal1: polygon((w, h) =>
    [50, 27, 67, 0, 66, 25, 84, 21, 77, 35, 98, 38, 81, 50, 100, 62, 77, 61, 84, 84, 64, 68, 60, 91, 47, 70, 39, 100, 35, 73, 22, 81, 26, 66, 0, 69, 17, 54, 0, 40, 22, 36, 2, 11, 34, 29, 39, 11].map((v, i) => (v * (i % 2 ? h : w)) / 100),
    (w, h) => [w * 0.22, h * 0.29, w * 0.76, h * 0.65]),
  irregularSeal2: polygon((w, h) =>
    [53, 20, 68, 9, 67, 26, 85, 15, 76, 31, 100, 29, 82, 44, 97, 53, 79, 57, 87, 74, 69, 68, 70, 86, 57, 73, 52, 93, 43, 77, 34, 100, 33, 80, 17, 87, 24, 72, 1, 72, 17, 58, 0, 50, 20, 45, 5, 26, 31, 33, 34, 16, 45, 28].map((v, i) => (v * (i % 2 ? h : w)) / 100),
    (w, h) => [w * 0.25, h * 0.34, w * 0.71, h * 0.68]),

  rightArrow: (w, h, a) => one(new Path().polygon(...arrow(w, h, Math.min(w, h), a, flat)), shaftText(w, h, Math.min(w, h), a)),
  leftArrow: (w, h, a) => {
    const [, t, r, b] = shaftText(w, h, Math.min(w, h), a);
    return one(new Path().polygon(...arrow(w, h, Math.min(w, h), a, flat).map((v, i) => (i % 2 ? v : w - v))), [w - r, t, w, b]);
  },
  downArrow: (w, h, a) => {
    const [, l, b, r] = shaftText(h, w, Math.min(w, h), a);
    return one(new Path().polygon(...swap(arrow(h, w, Math.min(w, h), a, flat))), [l, 0, r, b]);
  },
  upArrow: (w, h, a) => {
    const [, l, b, r] = shaftText(h, w, Math.min(w, h), a);
    return one(new Path().polygon(...swap(arrow(h, w, Math.min(w, h), a, flat)).map((v, i) => (i % 2 ? h - v : v))), [l, h - b, r, h]);
  },
  leftRightArrow: (w, h, a) => one(new Path().polygon(...doubleArrow(w, h, Math.min(w, h), a)), [0, h * (0.5 - pin(0, a("adj1", 50000), 100000) / 200_000), w, h * (0.5 + pin(0, a("adj1", 50000), 100000) / 200_000)]),
  upDownArrow: (w, h, a) => one(new Path().polygon(...swap(doubleArrow(h, w, Math.min(w, h), a))), [w * (0.5 - pin(0, a("adj1", 50000), 100000) / 200_000), 0, w * (0.5 + pin(0, a("adj1", 50000), 100000) / 200_000), h]),
  notchedRightArrow: (w, h, a) => {
    const notch = (y0: number, y1: number) => ((y1 - y0) / h) * Math.min(w, h) * (pin(0, a("adj2", 50000), 100_000) / 100_000);
    return one(new Path().polygon(...arrow(w, h, Math.min(w, h), a, (x, y0, y1) => [x, y0, notch(y0, y1), h / 2, x, y1])), shaftText(w, h, Math.min(w, h), a));
  },
  stripedRightArrow: (w, h, a) => {
    const s = Math.min(w, h);
    const shaft = pin(0, a("adj1", 50000), 100000) / 200_000;
    const [y0, dy] = [h * (0.5 - shaft), 2 * h * shaft];
    const p = new Path().rect(0, y0, s / 32, dy).rect(s / 16, y0, s / 16, dy).polygon(...arrow(w, h, s, a, () => [(s * 5) / 32, y0, (s * 5) / 32, y0 + dy]));
    return one(p, [(s * 5) / 32, y0, w, y0 + dy]);
  },
  quadArrow: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    const [t, b, c] = [(s * a("adj1", 22500)) / 2, s * a("adj2", 22500), s * a("adj3", 22500)];
    const [x, y] = [w / 2, h / 2];
    return one(new Path().polygon(
      0, y, c, y - b, c, y - t, x - t, y - t, x - t, c, x - b, c, x, 0, x + b, c, x + t, c, x + t, y - t, w - c, y - t, w - c, y - b,
      w, y, w - c, y + b, w - c, y + t, x + t, y + t, x + t, h - c, x + b, h - c, x, h, x - b, h - c, x - t, h - c, x - t, y + t, c, y + t, c, y + b,
    ), [c, y - t, w - c, y + t]);
  },
  homePlate: (w, h, a) => {
    const s = Math.min(w, h);
    const x = w - (s * pin(0, a("adj", 50000), (100_000 * w) / s)) / 100_000;
    return one(new Path().polygon(0, 0, x, 0, w, h / 2, x, h, 0, h), [0, 0, (x + w) / 2, h]);
  },
  chevron: (w, h, a) => {
    const s = Math.min(w, h);
    const d = (s * pin(0, a("adj", 50000), (100_000 * w) / s)) / 100_000;
    return one(new Path().polygon(0, 0, w - d, 0, w, h / 2, w - d, h, 0, h, d, h / 2), w > 2 * d ? [d, 0, w - d, h] : undefined);
  },
  bentArrow: (w, h, a) => one(bentArrow(w, h, a)),
  uturnArrow: (w, h, a) => one(uturn(w, h, a)),
  bentUpArrow: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    const [t, b, c] = [s * pin(0, a("adj1", 25000), 100000), s * pin(0, a("adj2", 25000), 50000), s * pin(0, a("adj3", 25000), 50000)];
    const x = w - b;
    return one(new Path().polygon(0, h - t, x - t / 2, h - t, x - t / 2, c, w - 2 * b, c, x, 0, w, c, x + t / 2, c, x + t / 2, h, 0, h), [0, h - t, x + t / 2, h]);
  },
  rightArrowCallout: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    const [t, b, c, x] = [(s * a("adj1", 25000)) / 2, s * a("adj2", 25000), w - s * a("adj3", 25000), (w * a("adj4", 64977)) / 100_000];
    const y = h / 2;
    return one(new Path().polygon(0, 0, x, 0, x, y - t, c, y - t, c, y - b, w, y, c, y + b, c, y + t, x, y + t, x, h, 0, h), [0, 0, x, h]);
  },
  leftArrowCallout: mirrored((w, h, a) => PRESETS.rightArrowCallout(w, h, a), "x"),
  upArrowCallout: mirrored((w, h, a) => PRESETS.downArrowCallout(w, h, a), "y"),
  upDownArrowCallout: mirrored((w, h, a) => PRESETS.leftRightArrowCallout(w, h, a), "diagonal"),
  downArrowCallout: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    const [t, b, c, y] = [(s * a("adj1", 25000)) / 2, s * a("adj2", 25000), h - s * a("adj3", 25000), (h * a("adj4", 64977)) / 100_000];
    const x = w / 2;
    return one(new Path().polygon(0, 0, w, 0, w, y, x + t, y, x + t, c, x + b, c, x, h, x - b, c, x - t, c, x - t, y, 0, y), [0, 0, w, y]);
  },

  wedgeRectCallout: (w, h, a) => one(wedge(w, h, a, 0)),
  wedgeRoundRectCallout: (w, h, a) => {
    const r = corner(w, h, a, "adj3", 16667);
    return one(wedge(w, h, a, r), inset(w, h, r * (1 - COS45)));
  },
  wedgeEllipseCallout: (w, h, a) => {
    const [x, y] = tip(w, h, a);
    const deg = (Math.atan2((y - h / 2) * w, (x - w / 2) * h) * 180) / Math.PI;
    const edge = (d: number): [number, number] => [(w / 2) * (1 + Math.cos((d * Math.PI) / 180)), (h / 2) * (1 + Math.sin((d * Math.PI) / 180))];
    const pts: number[] = [x, y];
    for (let i = 0; i <= 60; i++) pts.push(...edge(deg + 11 + (338 * i) / 60));
    return one(new Path().polygon(...pts), ellipseText(w, h));
  },
  cloud: (w, h) => one(cloud(w, h), [w * 0.14, h * 0.17, w * 0.74, h * 0.82]),
  cloudCallout: (w, h, a) => {
    const [x, y] = tip(w, h, a);
    const s = Math.min(w, h);
    const bubbles: Path[] = [];
    // Bubbles from the cloud's edge to the point.
    const edge = 1.1 / Math.max(1e-6, Math.hypot((x - w / 2) / (w / 2), (y - h / 2) / (h / 2)));
    if (edge < 1) [[0.15, 0.06], [0.6, 0.045], [1, 0.03]].forEach(([t, r]) => {
      const f = edge + (1 - edge) * t;
      bubbles.push(new Path().ellipse(w / 2 + (x - w / 2) * f, h / 2 + (y - h / 2) * f, s * r, s * r));
    });
    return { ...one(cloud(w, h), [w * 0.14, h * 0.17, w * 0.74, h * 0.82]), outlines: [cloud(w, h), ...bubbles].map((path) => ({ path })) };
  },

  can,
  cube: (w, h, a) => {
    const d = (Math.min(w, h) * pin(0, a("adj", 25000), 100000)) / 100_000;
    return {
      outlines: [
        area(new Path().rect(0, d, w - d, h - d)),
        area(new Path().polygon(0, d, d, 0, w, 0, w - d, d), "lightenLess"),
        area(new Path().polygon(w - d, d, w, 0, w, h - d, w - d, h), "darkenLess"),
        open(new Path().polygon(0, d, d, 0, w, 0, w, h - d, w - d, h, 0, h).move(0, d).line(w - d, d, w, 0).move(w - d, d).line(w - d, h)),
      ],
      text: [0, d, w - d, h],
    };
  },
  bevel: (w, h, a) => {
    const d = corner(w, h, a, "adj", 12500);
    return {
      outlines: [
        area(new Path().rect(d, d, w - 2 * d, h - 2 * d)),
        area(new Path().polygon(0, 0, w, 0, w - d, d, d, d), "lightenLess"),
        area(new Path().polygon(0, h, d, h - d, w - d, h - d, w, h), "darkenLess"),
        area(new Path().polygon(0, 0, d, d, d, h - d, 0, h), "lighten"),
        area(new Path().polygon(w, 0, w, h, w - d, h - d, w - d, d), "darken"),
        open(new Path().rect(0, 0, w, h).rect(d, d, w - 2 * d, h - 2 * d).move(0, 0).line(d, d).move(w, 0).line(w - d, d).move(w, h).line(w - d, h - d).move(0, h).line(d, h - d)),
      ],
      text: inset(w, h, d),
    };
  },
  foldedCorner: (w, h, a) => {
    const d = corner(w, h, a);
    const flap = () => new Path().polygon(w - d, h, w - d * 0.8, h - d * 0.8, w, h - d);
    return { outlines: [{ path: new Path().polygon(0, 0, w, 0, w, h - d, w - d, h, 0, h) }, { path: flap(), fill: "darkenLess" }], text: [0, 0, w, h - d] };
  },
  donut: (w, h, a) => {
    const d = corner(w, h, a, "adj", 25000);
    const p = new Path().ellipse(w / 2, h / 2, w / 2, h / 2);
    if (w > 2 * d && h > 2 * d) p.move(d, h / 2).arc(w / 2 - d, h / 2 - d, 180, -360).close();
    return one(p, ellipseText(w, h));
  },
  noSmoking: (w, h, a) => {
    const d = corner(w, h, a, "adj", 18750);
    const p = new Path().ellipse(w / 2, h / 2, w / 2, h / 2);
    const [rx, ry] = [w / 2 - d, h / 2 - d];
    if (rx <= 0 || ry <= 0) return one(p);
    const slope = Math.atan2(h, w);
    const half = Math.asin(Math.min(1, d / 2 / Math.min(rx, ry)));
    for (const turn of [0, Math.PI]) {
      const pts: number[] = [];
      const [from, to] = [slope + half + turn, slope + Math.PI - half + turn];
      for (let i = 24; i >= 0; i--) {
        const t = from + ((to - from) * i) / 24;
        pts.push(w / 2 + rx * Math.cos(t), h / 2 + ry * Math.sin(t));
      }
      p.polygon(...pts);
    }
    return one(p, ellipseText(w, h));
  },
  blockArc: (w, h, a) => {
    const [from, to] = [angle(a, "adj1", 10800000), angle(a, "adj2", 0)];
    const d = corner(w, h, a, "adj3", 25000);
    const sweep = sweepBetween(from, to);
    const p = new Path().move(...onEllipse(w, h, from)).arc(w / 2, h / 2, from, sweep);
    const [ix, iy] = onEllipse(w - 2 * d, h - 2 * d, to);
    return one(p.line(ix + d, iy + d).arc(w / 2 - d, h / 2 - d, to, -sweep).close());
  },
  pie: (w, h, a) => {
    const [from, to] = [angle(a, "adj1", 0), angle(a, "adj2", 16200000)];
    return one(new Path().move(...onEllipse(w, h, from)).arc(w / 2, h / 2, from, sweepBetween(from, to)).line(w / 2, h / 2).close(), ellipseText(w, h));
  },
  chord: (w, h, a) => {
    const [from, to] = [angle(a, "adj1", 2700000), angle(a, "adj2", 16200000)];
    return one(new Path().move(...onEllipse(w, h, from)).arc(w / 2, h / 2, from, sweepBetween(from, to)).close(), ellipseText(w, h));
  },
  arc: (w, h, a) => {
    const [from, to] = [angle(a, "adj1", 16200000), angle(a, "adj2", 0)];
    const draw = () => new Path().move(...onEllipse(w, h, from)).arc(w / 2, h / 2, from, sweepBetween(from, to));
    return { outlines: [area(draw().line(w / 2, h / 2).close()), open(draw())] };
  },
  teardrop: (w, h, a) => {
    const t = pin(0, a("adj", 100000), 200000) / 100_000;
    const [x, y] = [w / 2 + (w / 2) * t, h / 2 - (h / 2) * t];
    return one(new Path().move(0, h / 2).arc(w / 2, h / 2, 180, 90).quad((w / 2 + x) / 2, 0, x, y).quad(w, (y + h / 2) / 2, w, h / 2).arc(w / 2, h / 2, 0, 180).close(), ellipseText(w, h));
  },
  frame: (w, h, a) => {
    const d = corner(w, h, a, "adj1", 12500);
    return one(new Path().rect(0, 0, w, h).polygon(d, d, d, h - d, w - d, h - d, w - d, d), inset(w, h, d));
  },
  halfFrame: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    const [y, x] = [s * a("adj1", 33333), s * a("adj2", 33333)];
    return one(new Path().polygon(0, 0, w, 0, w - (y * w) / h, y, x, y, x, h - (x * h) / w, 0, h));
  },
  corner: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    const [y, x] = [s * a("adj1", 50000), s * a("adj2", 50000)];
    return one(new Path().polygon(0, 0, x, 0, x, h - y, w, h - y, w, h, 0, h), [0, h - y, w, h]);
  },
  diagStripe: (w, h, a) => {
    const t = pin(0, a("adj", 50000), 100000) / 100_000;
    return one(new Path().polygon(0, h * t, w * t, 0, w, 0, 0, h));
  },
  leftBracket: bracket((w, h, a) => {
    const r = Math.min((Math.min(w, h) * a("adj", 8333)) / 100_000, h / 2);
    return new Path().move(w, h).arc(w, r, 90, 90).line(0, r).arc(w, r, 180, 90);
  }, (w, h) => [w * (1 - COS45), 0, w, h]),
  rightBracket: bracket((w, h, a) => {
    const r = Math.min((Math.min(w, h) * a("adj", 8333)) / 100_000, h / 2);
    return new Path().move(0, 0).arc(w, r, 270, 90).line(w, h - r).arc(w, r, 0, 90);
  }, (w, h) => [0, 0, w * COS45, h]),
  bracketPair: bracket((w, h, a, whole) => {
    const r = corner(w, h, a);
    const left = new Path().move(r, h).arc(r, r, 90, 90).line(0, r).arc(r, r, 180, 90);
    return (whole ? left.line(w - r, 0) : left.move(w - r, 0)).arc(r, r, 270, 90).line(w, h - r).arc(r, r, 0, 90);
  }, (w, h, a) => inset(w, h, corner(w, h, a) * (1 - COS45))),
  leftBrace: bracket((w, h, a) => brace(w, h, a, true), (w, h) => [w * 0.6, 0, w, h]),
  rightBrace: bracket((w, h, a) => brace(w, h, a, false), (w, h) => [0, 0, w * 0.4, h]),
  bracePair: bracket((w, h, a, whole) => {
    const r = corner(w, h, a, "adj", 8333);
    const left = new Path()
      .move(2 * r, h).arc(r, r, 90, 90).line(r, h / 2 + r).arc(r, r, 0, -90).arc(r, r, 90, -90).line(r, r).arc(r, r, 180, 90);
    return (whole ? left.line(w - 2 * r, 0) : left.move(w - 2 * r, 0))
      .arc(r, r, 270, 90).line(w - r, h / 2 - r).arc(r, r, 180, -90).arc(r, r, 270, -90).line(w - r, h - r).arc(r, r, 0, 90);
  }, (w, h, a) => inset(w, h, corner(w, h, a, "adj", 8333) * 1.3)),

  heart: (w, h) => one(new Path().move(w / 2, h / 4).curve(w * 0.708, -h / 3, w * 1.52, h / 4, w / 2, h).curve(-w * 0.52, h / 4, w * 0.292, -h / 3, w / 2, h / 4).close(), [w / 6, h / 4, (w * 5) / 6, (h * 2) / 3]),
  lightningBolt: polygon((w, h) => [39.2, 0, 59.5, 28.1, 51.1, 31.5, 76.6, 55.6, 68.4, 59.4, 100, 100, 46, 68.2, 55.4, 63.6, 23.2, 45, 35.3, 38.7, 0, 18].map((v, i) => (v * (i % 2 ? h : w)) / 100)),
  moon: (w, h, a) => {
    const x = (w * pin(0, a("adj", 50000), 87500)) / 100_000;
    return one(new Path().move(w, h).arc(w, h / 2, 90, 180).curve(x + (w - x) * 0.25, h * 0.15, x, h * 0.32, x, h / 2).curve(x, h * 0.68, x + (w - x) * 0.25, h * 0.85, w, h).close(), [w * 0.15, h * 0.2, x, h * 0.8]);
  },
  sun: (w, h, a) => {
    const d = pin(12500, a("adj", 25000), 46875) / 100_000;
    const p = new Path().ellipse(w / 2, h / 2, w * (0.5 - d), h * (0.5 - d));
    for (let i = 0; i < 8; i++) {
      const t = (i * Math.PI) / 4;
      const ray = (r: number, s: number) => [w / 2 + w * r * Math.cos(t + s), h / 2 + h * r * Math.sin(t + s)];
      p.polygon(...ray(0.5, 0), ...ray(0.5 - d * 0.75, 0.22), ...ray(0.5 - d * 0.75, -0.22));
    }
    return one(p, [w * (0.15 + d * 0.7), h * (0.15 + d * 0.7), w * (0.85 - d * 0.7), h * (0.85 - d * 0.7)]);
  },
  smileyFace: (w, h, a) => {
    const d = (h * pin(-4653, a("adj", 4653), 4653)) / 100_000;
    const eye = (x: number) => ({ path: new Path().ellipse(w * x, h * 0.351, w * 0.052, h * 0.052), fill: "darkenLess" as const });
    return {
      outlines: [{ path: new Path().ellipse(w / 2, h / 2, w / 2, h / 2) }, eye(0.342), eye(0.658), open(new Path().move(w * 0.23, h * 0.765 - d).quad(w / 2, h * 0.765 + 3 * d, w * 0.77, h * 0.765 - d))],
      text: ellipseText(w, h),
    };
  },
  gear6: gear(6),
  gear9: gear(9),
  wave: (w, h, a) => one(wavy(w, h, a, false), [0, h * 0.25, w, h * 0.75]),
  doubleWave: (w, h, a) => one(wavy(w, h, a, false), [0, h * 0.2, w, h * 0.8]),
  ribbon2: (w, h) => ribbon(w, h, false),
  ribbon: (w, h) => ribbon(w, h, true),

  mathPlus: (w, h, a) => {
    const t = (Math.min(w, h) * pin(0, a("adj1", 23520), 73490)) / 200_000;
    const [dx, dy] = [w * 0.1325, h * 0.1325];
    const [x, y] = [w / 2, h / 2];
    return one(new Path().polygon(dx, y - t, x - t, y - t, x - t, dy, x + t, dy, x + t, y - t, w - dx, y - t, w - dx, y + t, x + t, y + t, x + t, h - dy, x - t, h - dy, x - t, y + t, dx, y + t));
  },
  mathMinus: (w, h, a) => {
    const t = (h * pin(0, a("adj1", 23520), 100000)) / 200_000;
    return one(new Path().rect(w * 0.1325, h / 2 - t, w * 0.735, 2 * t));
  },
  mathEqual: (w, h, a) => {
    const [t, gap] = [(h * pin(0, a("adj1", 23520), 36745)) / 100_000, (h * pin(0, a("adj2", 11760), 100000)) / 200_000];
    return one(new Path().rect(w * 0.1325, h / 2 - gap - t, w * 0.735, t).rect(w * 0.1325, h / 2 + gap, w * 0.735, t));
  },
  mathNotEqual: (w, h, a) => {
    const [t, gap] = [(h * pin(0, a("adj1", 23520), 50000)) / 100_000, (h * pin(0, a("adj3", 11760), 100000)) / 200_000];
    const [l, r, s] = [w * 0.1325, w * 0.8675, h * 0.2];
    const [y1, y2, y3, y4] = [h / 2 - gap - t, h / 2 - gap, h / 2 + gap, h / 2 + gap + t];
    // The slash's left and right edge at a height.
    const x = (y: number) => w / 2 - t / 2 + s - (2 * s * y) / h;
    const z = (y: number) => x(y) + t;
    return one(new Path().polygon(
      l, y1, x(y1), y1, x(0), 0, z(0), 0, z(y1), y1, r, y1, r, y2, z(y2), y2, z(y3), y3, r, y3, r, y4, z(y4), y4, z(h), h, x(h), h, x(y4), y4, l, y4, l, y3, x(y3), y3, x(y2), y2, l, y2,
    ));
  },
  mathMultiply: (w, h, a) => {
    const s = Math.min(w, h);
    const t = (s * pin(0, a("adj1", 23520), 51965)) / 200_000 / COS45;
    const [x, y] = [w / 2, h / 2];
    const r = s * 0.35;
    return one(new Path().polygon(x - r - t / 2, y - r + t / 2, x - r + t / 2, y - r - t / 2, x, y - t, x + r - t / 2, y - r - t / 2, x + r + t / 2, y - r + t / 2, x + t, y, x + r + t / 2, y + r - t / 2, x + r - t / 2, y + r + t / 2, x, y + t, x - r + t / 2, y + r + t / 2, x - r - t / 2, y + r - t / 2, x - t, y));
  },
  mathDivide: (w, h, a) => {
    const t = (h * pin(1000, a("adj1", 23520), 36745)) / 200_000;
    const r = (h * pin(1000, a("adj3", 11760), 36745)) / 100_000;
    const gap = t + (h * a("adj2", 5880)) / 100_000 + r;
    return one(new Path().rect(w * 0.1325, h / 2 - t, w * 0.735, 2 * t).ellipse(w / 2, h / 2 - gap, r, r).ellipse(w / 2, h / 2 + gap, r, r));
  },

  flowChartProcess: rect,
  flowChartDecision: diamond,
  flowChartConnector: ellipse,
  flowChartInputOutput: polygon((w, h) => [0, h, w / 5, 0, w, 0, (w * 4) / 5, h], (w, h) => [w / 5, 0, (w * 4) / 5, h]),
  flowChartAlternateProcess: (w, h) => {
    const r = Math.min(w, h) / 6;
    return one(corners(w, h, r, r, r, r), inset(w, h, r * (1 - COS45)));
  },
  flowChartTerminator: (w, h) => one(new Path().move(w * 0.161, 0).line(w * 0.839, 0).arc(w * 0.161, h / 2, 270, 180).line(w * 0.161, h).arc(w * 0.161, h / 2, 90, 180).close(), [w * 0.047, h * 0.146, w * 0.953, h * 0.854]),
  flowChartPreparation: polygon((w, h) => [0, h / 2, w / 5, 0, (w * 4) / 5, 0, w, h / 2, (w * 4) / 5, h, w / 5, h], (w, h) => [w / 5, 0, (w * 4) / 5, h]),
  flowChartManualInput: polygon((w, h) => [0, h / 5, w, 0, w, h, 0, h], (w, h) => [0, h / 5, w, h]),
  flowChartManualOperation: polygon((w, h) => [0, 0, w, 0, (w * 4) / 5, h, w / 5, h], (w, h) => [w / 5, 0, (w * 4) / 5, h]),
  flowChartOffpageConnector: polygon((w, h) => [0, 0, w, 0, w, (h * 4) / 5, w / 2, h, 0, (h * 4) / 5], (w, h) => [0, 0, w, (h * 4) / 5]),
  flowChartPunchedCard: polygon((w, h) => [0, h / 5, w / 5, 0, w, 0, w, h, 0, h], (w, h) => [0, h / 5, w, h]),
  flowChartExtract: polygon((w, h) => [0, h, w / 2, 0, w, h], (w, h) => [w / 4, h / 2, (w * 3) / 4, h]),
  flowChartMerge: polygon((w, h) => [0, 0, w, 0, w / 2, h], (w, h) => [w / 4, 0, (w * 3) / 4, h / 2]),
  flowChartCollate: polygon((w, h) => [0, 0, w, 0, 0, h, w, h]),
  flowChartSort: (w, h) => ({ outlines: [{ path: new Path().polygon(0, h / 2, w / 2, 0, w, h / 2, w / 2, h) }, open(new Path().move(0, h / 2).line(w, h / 2))], text: [w / 4, h / 4, (w * 3) / 4, (h * 3) / 4] }),
  flowChartDocument: (w, h) => one(new Path().move(0, 0).line(w, 0, w, h * 0.802).curve(w / 2, h * 0.802, w / 2, h * 1.106, 0, h * 0.932).close(), [0, 0, w, h * 0.802]),
  flowChartMultidocument: (w, h) => {
    const sheet = (x: number, y: number) => ({ path: new Path().move(x, y).line(x + w * 0.86, y, x + w * 0.86, y + h * 0.66).curve(x + w * 0.43, y + h * 0.66, x + w * 0.43, y + h * 0.9, x, y + h * 0.77).close() });
    return { outlines: [sheet(w * 0.14, 0), sheet(w * 0.07, h * 0.085), sheet(0, h * 0.17)], text: [0, h * 0.17, w * 0.86, h * 0.8] };
  },
  flowChartPredefinedProcess: (w, h) => ({ outlines: [{ path: new Path().rect(0, 0, w, h) }, open(new Path().move(w / 8, 0).line(w / 8, h).move((w * 7) / 8, 0).line((w * 7) / 8, h))], text: [w / 8, 0, (w * 7) / 8, h] }),
  flowChartInternalStorage: (w, h) => ({ outlines: [{ path: new Path().rect(0, 0, w, h) }, open(new Path().move(w / 8, 0).line(w / 8, h).move(0, h / 8).line(w, h / 8))], text: [w / 8, h / 8, w, h] }),
  flowChartSummingJunction: (w, h) => ({ outlines: [{ path: new Path().ellipse(w / 2, h / 2, w / 2, h / 2) }, open(new Path().move(w * 0.146, h * 0.146).line(w * 0.854, h * 0.854).move(w * 0.854, h * 0.146).line(w * 0.146, h * 0.854))] }),
  flowChartOr: (w, h) => ({ outlines: [{ path: new Path().ellipse(w / 2, h / 2, w / 2, h / 2) }, open(new Path().move(w / 2, 0).line(w / 2, h).move(0, h / 2).line(w, h / 2))] }),
  flowChartDelay: (w, h) => one(new Path().move(0, 0).line(w / 2, 0).arc(w / 2, h / 2, 270, 180).line(0, h).close(), [0, h * 0.146, w * 0.854, h * 0.854]),
  flowChartDisplay: (w, h) => one(new Path().move(0, h / 2).line(w / 6, 0, (w * 5) / 6, 0).arc(w / 6, h / 2, 270, 180).line(w / 6, h).close(), [w / 6, 0, (w * 5) / 6, h]),
  flowChartOnlineStorage: (w, h) => one(new Path().move(w / 6, 0).line(w, 0).arc(w / 6, h / 2, 270, -180).line(w / 6, h).arc(w / 6, h / 2, 90, 180).close(), [w / 6, 0, (w * 5) / 6, h]),
  flowChartMagneticDisk: (w, h) => can(w, h, () => (33333 * h) / Math.min(w, h)),
  flowChartMagneticDrum: (w, h) => {
    const r = w / 6;
    return {
      outlines: [{ path: new Path().move(r, 0).line(w - r, 0).arc(r, h / 2, 270, 180).line(r, h).arc(r, h / 2, 90, 180).close() }, open(new Path().move(w - r, h).arc(r, h / 2, 90, 180))],
      text: [r, 0, w - 2 * r, h],
    };
  },
  flowChartMagneticTape: ellipse,
  flowChartPunchedTape: (w, h) => one(wavy(w, h, () => 10000, false), [0, h / 5, w, (h * 4) / 5]),
  pieWedge: (w, h) => one(new Path().move(0, h).arc(w, h, 180, 90).line(w, h).close(), [w * (1 - COS45), h * (1 - COS45), w, h]),
  leftUpArrow: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    const b = s * pin(0, a("adj2", 25000), 50000);
    const [t, c] = [Math.min(b, (s * a("adj1", 25000)) / 2), s * pin(0, a("adj3", 25000), 100_000)];
    const [x, y] = [w - b, h - b];
    return one(new Path().polygon(0, y, c, y - b, c, y - t, x - t, y - t, x - t, c, x - b, c, x, 0, w, c, x + t, c, x + t, y + t, c, y + t, c, h), [c / 2, y - t, x + t, y + t]);
  },
  leftRightUpArrow: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    const b = s * pin(0, a("adj2", 25000), 50000);
    const [t, c] = [Math.min(b, (s * a("adj1", 25000)) / 2), s * pin(0, a("adj3", 25000), 100_000)];
    const [x, y] = [w / 2, h - b];
    return one(new Path().polygon(0, y, c, y - b, c, y - t, x - t, y - t, x - t, c, x - b, c, x, 0, x + b, c, x + t, c, x + t, y - t, w - c, y - t, w - c, y - b, w, y, w - c, h, w - c, y + t, c, y + t, c, h), [c / 2, y - t, w - c / 2, y + t]);
  },
  leftRightArrowCallout: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    const [t, b, c, d] = [(s * a("adj1", 25000)) / 2, s * a("adj2", 25000), s * a("adj3", 25000), (w * a("adj4", 48123)) / 200_000];
    const [x0, x1, y] = [w / 2 - d, w / 2 + d, h / 2];
    return one(new Path().polygon(0, y, c, y - b, c, y - t, x0, y - t, x0, 0, x1, 0, x1, y - t, w - c, y - t, w - c, y - b, w, y, w - c, y + b, w - c, y + t, x1, y + t, x1, h, x0, h, x0, y + t, c, y + t, c, y + b), [x0, 0, x1, h]);
  },
  quadArrowCallout: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    const [t, b, c] = [(s * a("adj1", 18515)) / 2, s * a("adj2", 18515), s * a("adj3", 18515)];
    const k = a("adj4", 48123) / 200_000;
    const [x, y, x0, x1, y0, y1] = [w / 2, h / 2, w * (0.5 - k), w * (0.5 + k), h * (0.5 - k), h * (0.5 + k)];
    return one(new Path().polygon(
      0, y, c, y - b, c, y - t, x0, y - t, x0, y0, x - t, y0, x - t, c, x - b, c, x, 0, x + b, c, x + t, c, x + t, y0, x1, y0, x1, y - t, w - c, y - t, w - c, y - b,
      w, y, w - c, y + b, w - c, y + t, x1, y + t, x1, y1, x + t, y1, x + t, h - c, x + b, h - c, x, h, x - b, h - c, x - t, h - c, x - t, y1, x0, y1, x0, y + t, c, y + t, c, y + b,
    ), [x0, y0, x1, y1]);
  },
  circularArrow,
  leftCircularArrow: mirrored((w, h, a) => circularArrow(w, h, (n, v) => (n === "adj3" ? 10_800_000 - a(n, 1_142_319) : n === "adj4" ? 10_800_000 - a(n, 10_800_000) : a(n, v))), "x"),
  leftRightCircularArrow: (w, h, a) => {
    const s = Math.min(w, h) / 100_000;
    const [t, wing] = [(s * pin(0, a("adj1", 12500), 25000)) / 2, s * pin(0, a("adj5", 12500), 25000)];
    const [from, to] = [angle(a, "adj4", 11942319), angle(a, "adj3", 20457681)];
    const [rx, ry] = [w / 2 - wing, h / 2 - wing];
    const on = (deg: number, d: number) => [w / 2 + (rx + d) * Math.cos((deg * Math.PI) / 180), h / 2 + (ry + d) * Math.sin((deg * Math.PI) / 180)];
    const sweep = sweepBetween(from, to);
    const head = Math.min(sweep / 2, (wing / Math.max(1, (rx + ry) / 2)) * 80);
    const [a0, a1] = [from + head / 2, from + sweep - head / 2];
    const side = (d: number) => Array.from({ length: 41 }, (_, i) => on(a0 + ((a1 - a0) * i) / 40, d));
    return one(new Path().polygon(...on(a0 - head, 0), ...on(a0, wing), ...side(t).flat(), ...on(a1, wing), ...on(a1 + head, 0), ...on(a1, -wing), ...side(-t).reverse().flat(), ...on(a0, -wing)));
  },
  curvedRightArrow,
  curvedLeftArrow: mirrored(curvedRightArrow, "x"),
  curvedDownArrow: mirrored(curvedRightArrow, "diagonal"),
  curvedUpArrow: mirrored(mirrored(curvedRightArrow, "diagonal"), "y"),
  swooshArrow: (w, h, a) => {
    const [t, c] = [(h * pin(1, a("adj1", 25000), 75000)) / 100_000, (Math.min(w, h) * pin(0, a("adj2", 16667), 70000)) / 100_000];
    const x = w - c;
    return one(new Path().move(0, h).quad(w / 6, h / 3, x, c / 2).line(x, 0, w, (c + t) / 2, x, c + t, x, c / 2 + t).quad(w / 4, h / 2, 0, h).close());
  },

  callout1: lineCallout(LINE1), callout2: lineCallout(LINE2), callout3: lineCallout(LINE3),
  accentCallout1: lineCallout(LINE1, { accent: true }), accentCallout2: lineCallout(LINE2, { accent: true }), accentCallout3: lineCallout(LINE3, { accent: true }),
  borderCallout1: lineCallout(LINE1, { border: true }), borderCallout2: lineCallout(LINE2, { border: true }), borderCallout3: lineCallout(LINE3, { border: true }),
  accentBorderCallout1: lineCallout(LINE1, { border: true, accent: true }), accentBorderCallout2: lineCallout(LINE2, { border: true, accent: true }), accentBorderCallout3: lineCallout(LINE3, { border: true, accent: true }),

  verticalScroll,
  horizontalScroll: mirrored(verticalScroll, "diagonal"),
  ellipseRibbon,
  ellipseRibbon2: mirrored(ellipseRibbon, "y"),
  leftRightRibbon: (w, h, a) => {
    const dy = (h * pin(0, a("adj3", 16667), 33333)) / 100_000;
    const tall = h - dy;
    const [t, c] = [(tall * pin(0, a("adj1", 50000), 100_000)) / 200_000, (Math.min(w, h) * pin(0, a("adj2", 50000), 100_000)) / 100_000];
    const [x, f, y0, y1] = [w / 2, w / 32, tall / 2, dy + tall / 2];
    return {
      outlines: [
        { path: new Path().polygon(0, y0, c, 0, c, y0 - t, x + f, y0 - t, x + f, y0 + t, c, y0 + t, c, tall) },
        { path: new Path().polygon(x - f, y0 + t, x + f, y0 + t, x - f, y1 + t), fill: "darkenLess" },
        { path: new Path().polygon(w, y1, w - c, dy, w - c, y1 - t, x - f, y1 - t, x - f, y1 + t, w - c, y1 + t, w - c, h) },
      ],
      text: [c / 2, y0 - t, w - c / 2, y1 + t],
    };
  },
  funnel: (w, h) => {
    const d = Math.min(w, h) / 20;
    return one(new Path().move(0, h / 4).arc(w / 2, h / 4, 180, 180).line(w * 0.64, h * 0.93).arc(w * 0.14, h * 0.07, 0, 180).close().move(d, h / 4).arc(w / 2 - d, Math.max(0, h / 4 - d), 180, -360).close());
  },
  cornerTabs: (w, h) => {
    const d = Math.hypot(w, h) / 20;
    return one(new Path().polygon(0, 0, d, 0, 0, d).polygon(w, 0, w, d, w - d, 0).polygon(w, h, w - d, h, w, h - d).polygon(0, h, 0, h - d, d, h));
  },
  squareTabs: (w, h) => {
    const d = Math.hypot(w, h) / 20;
    return one(new Path().rect(0, 0, d, d).rect(w - d, 0, d, d).rect(w - d, h - d, d, d).rect(0, h - d, d, d));
  },
  plaqueTabs: (w, h) => {
    const d = Math.hypot(w, h) / 20;
    return one(new Path().move(d, 0).arc(d, d, 0, 90).line(0, 0).close().move(w, d).arc(d, d, 90, 90).line(w, 0).close().move(w - d, h).arc(d, d, 180, 90).line(w, h).close().move(0, h - d).arc(d, d, 270, 90).line(0, h).close());
  },
  chartX: chartMark((w, h) => new Path().move(0, 0).line(w, h).move(0, h).line(w, 0)),
  chartPlus: chartMark((w, h) => new Path().move(w / 2, 0).line(w / 2, h).move(0, h / 2).line(w, h / 2)),
  chartStar: chartMark((w, h) => new Path().move(0, 0).line(w, h).move(0, h).line(w, 0).move(w / 2, 0).line(w / 2, h)),
  flowChartOfflineStorage: (w, h) => ({ outlines: [{ path: new Path().polygon(0, 0, w, 0, w / 2, h) }, open(new Path().move(w * 0.4, h * 0.8).line(w * 0.6, h * 0.8))], text: [w / 4, 0, (w * 3) / 4, h / 2] }),

  actionButtonBlank: button(),
  actionButtonForwardNext: button(mark(0, 0, 1, 0.5, 0, 1)),
  actionButtonBackPrevious: button(mark(1, 0, 1, 1, 0, 0.5)),
  actionButtonEnd: button((p, x, y, k) => mark(0, 0, 0.75, 0.5, 0, 1)(p, x, y).rect(x(0.875), y(0), k / 8, k)),
  actionButtonBeginning: button((p, x, y, k) => mark(1, 0, 1, 1, 0.25, 0.5)(p, x, y).rect(x(0), y(0), k / 8, k)),
  actionButtonReturn: button((p, x, y, k) => p.move(x(0), y(0.25)).line(x(0.25), y(0.25), x(0.25), y(0.625)).arc(k / 8, k / 8, 180, -90).line(x(0.5), y(0.75)).arc(k / 8, k / 8, 90, -90).line(x(0.625), y(0.25), x(0.5), y(0.25), x(0.75), y(0), x(1), y(0.25), x(0.875), y(0.25), x(0.875), y(0.625)).arc(k * 0.375, k * 0.375, 0, 90).line(x(0.375), y(1)).arc(k * 0.375, k * 0.375, 90, 90).close()),
  actionButtonDocument: button(mark(0.125, 0, 0.6875, 0, 0.875, 0.1875, 0.875, 1, 0.125, 1), (p, x, y) => p.move(x(0.6875), y(0)).line(x(0.6875), y(0.1875), x(0.875), y(0.1875))),
  actionButtonHome: button((p, x, y) => mark(0.5, 0, 0.69, 0.19, 0.69, 0.06, 0.81, 0.06, 0.81, 0.31, 1, 0.5, 0.875, 0.5, 0.875, 1, 0.125, 1, 0.125, 0.5, 0, 0.5)(p, x, y).polygon(x(0.4375), y(1), x(0.5625), y(1), x(0.5625), y(0.75), x(0.4375), y(0.75))),
  actionButtonInformation: button((p, x, y, k) => p.ellipse(x(0.5), y(0.5), k / 2, k / 2).move(x(0.4), y(0.24)).arc(k / 10, k / 10, 180, -360).close().polygon(x(0.34), y(0.4), x(0.34), y(0.47), x(0.42), y(0.47), x(0.42), y(0.76), x(0.34), y(0.76), x(0.34), y(0.83), x(0.66), y(0.83), x(0.66), y(0.76), x(0.58), y(0.76), x(0.58), y(0.4))),
  actionButtonHelp: button((p, x, y, k) => p.move(x(0.21), y(0.29)).arc(k * 0.29, k * 0.29, 180, 180).curve(x(0.79), y(0.5), x(0.57), y(0.5), x(0.57), y(0.72)).line(x(0.43), y(0.72)).curve(x(0.43), y(0.45), x(0.64), y(0.44), x(0.64), y(0.29)).arc(k * 0.14, k * 0.14, 0, -180).close().ellipse(x(0.5), y(0.89), k * 0.1, k * 0.1)),
  actionButtonSound: button(mark(0, 0.31, 0.31, 0.31, 0.62, 0, 0.62, 1, 0.31, 0.69, 0, 0.69), (p, x, y) => p.move(x(0.75), y(0.31)).line(x(1), y(0.12)).move(x(0.75), y(0.5)).line(x(1), y(0.5)).move(x(0.75), y(0.69)).line(x(1), y(0.88))),
  actionButtonMovie: button(mark(0, 0.25, 0.05, 0.25, 0.09, 0.3, 0.72, 0.3, 0.75, 0.35, 0.75, 0.42, 0.85, 0.42, 0.93, 0.35, 1, 0.35, 1, 0.68, 0.93, 0.68, 0.85, 0.6, 0.75, 0.6, 0.75, 0.75, 0.12, 0.75, 0.12, 0.45, 0.05, 0.45, 0, 0.5)),
};

function ribbon(w: number, h: number, down: boolean): Shape {
  const y = (v: number) => (down ? h - v : v);
  const [x1, x2, d] = [w / 4, (w * 3) / 4, h / 6];
  const tail = (a: number, b: number, notch: number) => ({ path: new Path().polygon(a, y(d), b, y(d), b, y(h), a, y(h), notch, y((h + d) / 2)) });
  return {
    outlines: [tail(0, x1 + w / 8, w / 8), tail(w, x2 - w / 8, (w * 7) / 8), { path: new Path().rect(x1, down ? d : 0, x2 - x1, h - d) }],
    text: down ? [x1, d, x2, h] : [x1, 0, x2, h - d],
  };
}
