import { toVisible, type PageGeometry } from "../redact/search";
import { visibleSize } from "../markdown/extract";

/**
 * One walk over a page's pdf.js operator list: where images are painted, the straight rules and filled
 * rectangles (table borders and shading), the vector art (figures), and the fill colour of every glyph
 * shown (text colour; pdf.js text items do not carry it). Every position is in the visible page space,
 * y measured down from the top, like the text pieces.
 */

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface PaintedImage extends Rect {
  /** pdf.js object id (`page.objs` or, for ids starting with "g_", `page.commonObjs`). */
  id: string;
  /** Inline image data, when the image was inline in the content stream. */
  inline?: unknown;
}

export interface Segment {
  /** "h": y fixed, from x0 to x1; "v": x fixed, from y0 to y1. */
  dir: "h" | "v";
  at: number;
  from: number;
  to: number;
  width: number;
}

export interface Fill extends Rect {
  color: string;
}

export interface PageGraphics {
  images: PaintedImage[];
  segments: Segment[];
  fills: Fill[];
  /** Bounding boxes of curved or many-sided paths (charts, diagrams). */
  art: Rect[];
  /** Every glyph shown, in content order, with its fill colour (`rrggbb`). */
  glyphs: string;
  glyphColors: string[];
}

export interface OperatorListLike {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
}

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** m applied first, then n (PDF: CTM' = m x CTM). */
const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];

const hex = (c: ArrayLike<number>) =>
  Array.from({ length: 3 }, (_, i) => Math.max(0, Math.min(255, Math.round(Number(c[i]) || 0))).toString(16).padStart(2, "0")).join("");

/** A rule is at most this thick (pt) when drawn as a filled rectangle. */
const RULE_MAX = 2.5;

export function readGraphics(list: OperatorListLike, OPS: Record<string, number>, geometry: PageGeometry): PageGraphics {
  const { height } = visibleSize(geometry);
  const toPage = (m: Matrix, x: number, y: number): [number, number] => {
    const [vx, vy] = toVisible(geometry, m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
    return [vx, height - vy];
  };
  const box = (pts: [number, number][]): Rect => ({
    x0: Math.min(...pts.map((p) => p[0])),
    y0: Math.min(...pts.map((p) => p[1])),
    x1: Math.max(...pts.map((p) => p[0])),
    y1: Math.max(...pts.map((p) => p[1])),
  });

  const out: PageGraphics = { images: [], segments: [], fills: [], art: [], glyphs: "", glyphColors: [] };
  let ctm: Matrix = IDENTITY;
  let fill = "000000";
  let lineWidth = 1;
  const stack: { ctm: Matrix; fill: string; lineWidth: number }[] = [];
  const forms: Matrix[] = [];

  /** The path being built: its straight edges and rectangles (page space) and whether it has curves. */
  let path: { rects: Rect[]; lines: [number, number, number, number][]; curves: boolean; points: [number, number][] } | null = null;

  const op = (name: string) => OPS[name];
  const showOps = new Set([op("showText"), op("showSpacedText"), op("nextLineShowText"), op("nextLineSetSpacingShowText")]);
  const strokeOps = new Set([op("stroke"), op("closeStroke")]);
  const fillOps = new Set([op("fill"), op("eoFill")]);
  const bothOps = new Set([op("fillStroke"), op("eoFillStroke"), op("closeFillStroke"), op("closeEOFillStroke")]);

  const paint = (stroke: boolean, filled: boolean) => {
    if (!path) return;
    const p = path;
    path = null;
    const segs = p.lines.length + p.rects.length * 4;
    if (p.curves || segs > 12) {
      if (p.points.length) out.art.push(box(p.points));
      return;
    }
    for (const r of p.rects) {
      const w = r.x1 - r.x0;
      const h = r.y1 - r.y0;
      if (filled && h <= RULE_MAX && w > h) out.segments.push({ dir: "h", at: (r.y0 + r.y1) / 2, from: r.x0, to: r.x1, width: h });
      else if (filled && w <= RULE_MAX && h > w) out.segments.push({ dir: "v", at: (r.x0 + r.x1) / 2, from: r.y0, to: r.y1, width: w });
      else {
        if (filled && fill !== "ffffff") out.fills.push({ ...r, color: fill });
        if (stroke) {
          out.segments.push({ dir: "h", at: r.y0, from: r.x0, to: r.x1, width: lineWidth });
          out.segments.push({ dir: "h", at: r.y1, from: r.x0, to: r.x1, width: lineWidth });
          out.segments.push({ dir: "v", at: r.x0, from: r.y0, to: r.y1, width: lineWidth });
          out.segments.push({ dir: "v", at: r.x1, from: r.y0, to: r.y1, width: lineWidth });
        }
      }
    }
    if (stroke)
      for (const [x0, y0, x1, y1] of p.lines) {
        if (Math.abs(y1 - y0) < 0.5) out.segments.push({ dir: "h", at: (y0 + y1) / 2, from: Math.min(x0, x1), to: Math.max(x0, x1), width: lineWidth });
        else if (Math.abs(x1 - x0) < 0.5) out.segments.push({ dir: "v", at: (x0 + x1) / 2, from: Math.min(y0, y1), to: Math.max(y0, y1), width: lineWidth });
      }
  };

  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i];
    const args = list.argsArray[i] as unknown[] | null;
    if (fn === op("save")) stack.push({ ctm, fill, lineWidth });
    else if (fn === op("restore")) {
      const s = stack.pop();
      if (s) ({ ctm, fill, lineWidth } = s);
    } else if (fn === op("transform")) ctm = multiply(args as unknown as Matrix, ctm);
    else if (fn === op("paintFormXObjectBegin")) {
      forms.push(ctm);
      const m = args?.[0] as Matrix | undefined;
      if (m) ctm = multiply(m, ctm);
    } else if (fn === op("paintFormXObjectEnd")) ctm = forms.pop() ?? ctm;
    else if (fn === op("setFillRGBColor")) fill = hex(args as unknown as ArrayLike<number>);
    else if (fn === op("setLineWidth")) {
      // Line widths scale with the CTM (uniformly enough for rules).
      lineWidth = Number(args?.[0]) * Math.hypot(ctm[0], ctm[1]) || 0;
    } else if (fn === op("constructPath")) {
      const [ops, coords] = args as [number[], number[]];
      path ??= { rects: [], lines: [], curves: false, points: [] };
      let k = 0;
      let cur: [number, number] = [0, 0];
      let startPt: [number, number] = [0, 0];
      for (const o of ops) {
        if (o === op("rectangle")) {
          const [x, y, w, h] = coords.slice(k, k + 4);
          k += 4;
          const pts = [toPage(ctm, x, y), toPage(ctm, x + w, y), toPage(ctm, x + w, y + h), toPage(ctm, x, y + h)];
          path.rects.push(box(pts));
          path.points.push(...pts);
        } else if (o === op("moveTo")) {
          cur = startPt = toPage(ctm, coords[k], coords[k + 1]);
          path.points.push(cur);
          k += 2;
        } else if (o === op("lineTo")) {
          const next = toPage(ctm, coords[k], coords[k + 1]);
          path.lines.push([cur[0], cur[1], next[0], next[1]]);
          path.points.push(next);
          cur = next;
          k += 2;
        } else if (o === op("curveTo")) {
          path.curves = true;
          cur = toPage(ctm, coords[k + 4], coords[k + 5]);
          path.points.push(toPage(ctm, coords[k], coords[k + 1]), toPage(ctm, coords[k + 2], coords[k + 3]), cur);
          k += 6;
        } else if (o === op("curveTo2") || o === op("curveTo3")) {
          path.curves = true;
          cur = toPage(ctm, coords[k + 2], coords[k + 3]);
          path.points.push(toPage(ctm, coords[k], coords[k + 1]), cur);
          k += 4;
        } else if (o === op("closePath")) {
          if (cur[0] !== startPt[0] || cur[1] !== startPt[1]) path.lines.push([cur[0], cur[1], startPt[0], startPt[1]]);
          cur = startPt;
        }
      }
    } else if (strokeOps.has(fn)) paint(true, false);
    else if (fillOps.has(fn)) paint(false, true);
    else if (bothOps.has(fn)) paint(true, true);
    else if (fn === op("endPath")) path = null;
    else if (fn === op("paintImageXObject") || fn === op("paintInlineImageXObject")) {
      const r = box([toPage(ctm, 0, 0), toPage(ctm, 1, 0), toPage(ctm, 1, 1), toPage(ctm, 0, 1)]);
      if (fn === op("paintImageXObject")) out.images.push({ ...r, id: String(args?.[0]) });
      else out.images.push({ ...r, id: `inline${i}`, inline: args?.[0] });
    } else if (showOps.has(fn)) {
      const glyphs = (args?.[args.length - 1] ?? []) as unknown[];
      for (const g of glyphs) {
        const u = (g as { unicode?: string } | null)?.unicode;
        if (typeof u !== "string" || !u.trim()) continue;
        out.glyphs += u;
        for (let c = 0; c < u.length; c++) out.glyphColors.push(fill);
      }
    }
  }
  return out;
}

/**
 * The fill colour of each text item: its characters are found, in order, in the stream of glyphs the
 * page showed (spaces skipped; a character not found within a short window is passed over). An item
 * takes the colour most of its characters had; black is left out (undefined).
 */
export function itemColors(items: ReadonlyArray<{ str?: string }>, g: Pick<PageGraphics, "glyphs" | "glyphColors">): (string | undefined)[] {
  let at = 0;
  const WINDOW = 40;
  return items.map((item) => {
    const counts = new Map<string, number>();
    for (const ch of (item.str ?? "").replace(/\s+/g, "")) {
      const found = g.glyphs.indexOf(ch, at);
      if (found < 0 || found - at > WINDOW) continue;
      const c = g.glyphColors[found];
      counts.set(c, (counts.get(c) ?? 0) + 1);
      at = found + 1;
    }
    let best: string | undefined;
    let n = 0;
    for (const [c, k] of counts) if (k > n) [best, n] = [c, k];
    if (!best) return undefined;
    const [r, gg, b] = [0, 2, 4].map((o) => parseInt(best!.slice(o, o + 2), 16));
    return Math.max(r, gg, b) < 48 ? undefined : best;
  });
}
