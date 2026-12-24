import type { El } from "./xml";
import { Path } from "./path";
import { PRESETS, type Outline, type Shape } from "./presets";

/** Evaluates the guide formulas of a shape (`val`, `pin`, `+-`, `sin`...). */
class Guides {
  private readonly values = new Map<string, number>();
  constructor(w: number, h: number) {
    const s = Math.min(w, h);
    const l = Math.max(w, h);
    const set = (o: Record<string, number>) => Object.entries(o).forEach(([k, v]) => this.values.set(k, v));
    set({ w, h, l: 0, t: 0, r: w, b: h, hc: w / 2, vc: h / 2, ss: s, ls: l, cd2: 10800000, cd4: 5400000, cd8: 2700000, "3cd4": 16200000, "3cd8": 8100000, "5cd8": 13500000, "7cd8": 18900000 });
    for (const n of [2, 3, 4, 5, 6, 8, 10, 12, 16, 32]) set({ [`wd${n}`]: w / n, [`hd${n}`]: h / n, [`ssd${n}`]: s / n });
  }
  value(ref: string | undefined): number {
    if (ref === undefined) return 0;
    const known = this.values.get(ref);
    if (known !== undefined) return known;
    const v = Number(ref);
    return Number.isFinite(v) ? v : 0;
  }
  define(list: El | undefined): void {
    for (const gd of list?.all("gd") ?? []) {
      const name = gd.str("name");
      if (name) this.values.set(name, this.formula(gd.str("fmla") ?? ""));
    }
  }
  private formula(source: string): number {
    const [op, ...refs] = source.trim().split(/\s+/);
    const [x, y, z] = [0, 1, 2].map((i) => this.value(refs[i]));
    const t = (v: number) => (v / 60_000) * (Math.PI / 180);
    const result = (() => {
      switch (op) {
        case "val": return x;
        case "*/": return z === 0 ? 0 : (x * y) / z;
        case "+-": return x + y - z;
        case "+/": return z === 0 ? 0 : (x + y) / z;
        case "?:": return x > 0 ? y : z;
        case "abs": return Math.abs(x);
        case "min": return Math.min(x, y);
        case "max": return Math.max(x, y);
        case "pin": return y < x ? x : y > z ? z : y;
        case "mod": return Math.hypot(x, y, z);
        case "sqrt": return Math.sqrt(Math.max(0, x));
        case "sin": return x * Math.sin(t(y));
        case "cos": return x * Math.cos(t(y));
        case "tan": return x * Math.tan(t(y));
        case "at2": return (Math.atan2(y, x) * 180 * 60_000) / Math.PI;
        case "cat2": return x * Math.cos(Math.atan2(z, y));
        case "sat2": return x * Math.sin(Math.atan2(z, y));
        default: return 0;
      }
    })();
    return Number.isFinite(result) ? result : 0;
  }
}

/** Guides count in EMU: formulas may hold absolute lengths. */
const EMU = 12_700;
const MAX_COMMANDS = 200_000;

function custom(geom: El, w: number, h: number): Shape {
  const g = new Guides(w * EMU, h * EMU);
  g.define(geom.at("avLst"));
  g.define(geom.at("gdLst"));
  const outlines: Outline[] = [];
  let budget = MAX_COMMANDS;
  for (const p of geom.at("pathLst")?.all("path") ?? []) {
    // A path may count in units of its own, stretched over the shape.
    const [pw, ph] = [p.num("w") ?? 0, p.num("h") ?? 0];
    const [sx, sy] = [pw > 0 ? w / pw : 1 / EMU, ph > 0 ? h / ph : 1 / EMU];
    const path = new Path();
    let started = false;
    const points = (el: El) => el.all("pt").flatMap((pt) => [g.value(pt.str("x")) * sx, g.value(pt.str("y")) * sy]);
    for (const c of p.kids) {
      if (--budget < 0) break;
      const v = points(c);
      if (c.name === "moveTo" && v.length >= 2) {
        path.move(v[0], v[1]);
        started = true;
      } else if (!started) continue;
      else if (c.name === "lnTo" && v.length >= 2) path.line(v[0], v[1]);
      else if (c.name === "cubicBezTo" && v.length >= 6) path.curve(v[0], v[1], v[2], v[3], v[4], v[5]);
      else if (c.name === "quadBezTo" && v.length >= 4) path.quad(v[0], v[1], v[2], v[3]);
      else if (c.name === "arcTo") path.arc(g.value(c.str("wR")) * sx, g.value(c.str("hR")) * sy, g.value(c.str("stAng")) / 60_000, g.value(c.str("swAng")) / 60_000);
      else if (c.name === "close") path.close();
    }
    const fill = p.str("fill");
    outlines.push({
      path,
      ...(fill === "none" || fill === "darken" || fill === "darkenLess" || fill === "lighten" || fill === "lightenLess" ? { fill } : {}),
      ...(p.bool("stroke") === false ? { stroke: false as const } : {}),
    });
  }
  const r = geom.at("rect");
  const text: Shape["text"] = r ? [g.value(r.str("l")) / EMU, g.value(r.str("t")) / EMU, g.value(r.str("r")) / EMU, g.value(r.str("b")) / EMU] : undefined;
  return { outlines, text: text && text[2] > text[0] && text[3] > text[1] ? text : undefined };
}

/** The outline of a shape `w` by `h` from its `spPr`; `known` is false for a preset drawn as its box. */
export function shapeGeometry(spPr: El | undefined, w: number, h: number): { shape: Shape; known: boolean } | null {
  const cust = spPr?.at("custGeom");
  if (cust) return { shape: custom(cust, w, h), known: true };
  const prst = spPr?.at("prstGeom");
  if (!prst) return null;
  const adjust = new Map<string, number>();
  for (const gd of prst.at("avLst")?.all("gd") ?? []) {
    const v = Number((gd.str("fmla") ?? "").replace(/^val\s+/, ""));
    if (Number.isFinite(v)) adjust.set(gd.str("name") ?? "", v);
  }
  const name = prst.str("prst") ?? "rect";
  const draw = Object.prototype.hasOwnProperty.call(PRESETS, name) ? PRESETS[name] : undefined;
  // Shapes of no size (a straight line) must not divide by zero.
  const size = (v: number) => (v === 0 ? 1e-6 : v);
  // A one-value shape may name its adjust "adj" or "adj1".
  const get = (n: string, fallback: number) => adjust.get(n) ?? (n === "adj" ? adjust.get("adj1") : undefined) ?? fallback;
  return { shape: (draw ?? PRESETS.rect)(size(w), size(h), get), known: draw !== undefined };
}
