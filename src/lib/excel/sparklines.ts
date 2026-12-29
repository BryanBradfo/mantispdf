import type { Box, Canvas, Paint } from "../pptx/canvas";
import { BLACK, type Colour } from "../pptx/colour";
import type { Matrix } from "../pptx/matrix";
import { Path } from "../pptx/path";
import type { El } from "../pptx/xml";
import { readRange, type Range } from "./sheet";
import type { Styles } from "./styles";

/** A small chart in a cell. */
export interface Sparkline {
  at: Range;
  group: El;
  /** Numbers along it; `null` where a cell is empty. */
  values: (number | null)[];
  least: number;
  most: number;
}

const MAX_POINTS = 20_000;

/** `cells` gives the numbers of a range of a sheet, along its rows or its columns. */
export function readSparklines(root: El, cells: (sheet: string | undefined, range: Range) => (number | null)[]): Sparkline[] {
  const out: Sparkline[] = [];
  for (const ext of root.at("extLst")?.all("ext") ?? [])
    for (const group of ext.at("sparklineGroups")?.all("sparklineGroup") ?? []) {
      const list = (group.at("sparklines")?.all("sparkline") ?? []).flatMap((s): Omit<Sparkline, "least" | "most">[] => {
        const [f, at] = [s.at("f")?.text ?? "", readRange(s.at("sqref")?.text ?? "")];
        const cut = f.lastIndexOf("!");
        const range = readRange(f.slice(cut + 1));
        if (!at || !range || (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1) > MAX_POINTS) return [];
        const raw = cells(cut < 0 ? undefined : f.slice(0, cut).replace(/^'|'$/g, "").replace(/''/g, "'"), range);
        const empty = group.str("displayEmptyCellsAs") ?? "zero";
        return [{ at, group, values: empty === "zero" ? raw.map((v) => v ?? 0) : empty === "span" ? raw.filter((v) => v !== null) : raw }];
      });
      const ends = (values: (number | null)[]) => values.reduce(([a, b], v) => (v === null ? [a, b] : [Math.min(a, v), Math.max(b, v)]), [Infinity, -Infinity]);
      const all = list.map((s) => ends(s.values));
      const [low, high] = [Math.min(...all.map((e) => e[0])), Math.max(...all.map((e) => e[1]))];
      list.forEach((s, i) => {
        const pick = (which: "min" | "max", own: number, shared: number) => {
          const type = group.str(`${which}AxisType`);
          return type === "group" ? shared : type === "custom" ? (group.num(which === "min" ? "manualMin" : "manualMax") ?? own) : own;
        };
        const [least, most] = [pick("min", all[i][0], low), pick("max", all[i][1], high)];
        if (Number.isFinite(least) && Number.isFinite(most)) out.push({ ...s, least, most });
      });
    }
  return out;
}

export function drawSparkline({ group, values, least, most }: Sparkline, box: Box, canvas: Canvas, m: Matrix, styles: Styles): void {
  const type = group.str("type");
  const b = { x: box.x + 3, y: box.y + 2.5, w: box.w - 6, h: box.h - 5 };
  if (b.w <= 0 || b.h <= 0 || values.length === 0) return;
  const colour = (name: string): Colour | undefined => styles.colour(group.at(name));
  const series = colour("colorSeries") ?? BLACK;
  const solid = (c: Colour): Paint => ({ kind: "solid", colour: c });
  const shown = values.filter((v) => v !== null);
  const [low, high] = [Math.min(...shown), Math.max(...shown)];
  const [first, last] = [values.findIndex((v) => v !== null), values.map((v) => v !== null).lastIndexOf(true)];
  /** The colour of a point that stands out, the strongest reason first. */
  const special = (v: number, i: number): Colour | undefined =>
    (group.bool("low") && v === low && colour("colorLow")) || (group.bool("high") && v === high && colour("colorHigh")) || (group.bool("first") && i === first && colour("colorFirst")) || (group.bool("last") && i === last && colour("colorLast")) || (group.bool("negative") && v < 0 && colour("colorNegative")) || undefined;
  const x = (i: number) => (group.bool("rightToLeft") ? values.length - 1 - i : i);

  if (type === "column" || type === "stacked") {
    const [bottom, top] = type === "stacked" ? [-1, 1] : [Math.min(0, least), Math.max(0, most)];
    const step = b.w / values.length;
    const y = (v: number) => b.y + ((top - Math.min(top, Math.max(bottom, v))) / (top - bottom || 1)) * b.h;
    values.forEach((v, i) => {
      if (v === null || v === 0) return;
      const [from, to] = [y(0), y(type === "stacked" ? Math.sign(v) : v)];
      const bar = { x: b.x + x(i) * step + step * 0.1, y: Math.min(from, to), w: step * 0.8, h: Math.max(0.5, Math.abs(to - from)) };
      canvas.fill(new Path().rect(bar.x, bar.y, bar.w, bar.h).segments, m, solid(special(v, i) ?? series), bar);
    });
    if (group.bool("displayXAxis") && bottom < 0) canvas.stroke(new Path().move(b.x, y(0)).line(b.x + b.w, y(0)).segments, m, { paint: solid(colour("colorAxis") ?? BLACK), width: 0.5, cap: 0, join: 0 });
    return;
  }
  const place = (v: number, i: number): [number, number] => [b.x + (values.length > 1 ? x(i) / (values.length - 1) : 0.5) * b.w, most > least ? b.y + ((most - Math.min(most, Math.max(least, v))) / (most - least)) * b.h : b.y + b.h / 2];
  if (group.bool("displayXAxis") && least < 0 && most > 0) {
    const y = place(0, 0)[1];
    canvas.stroke(new Path().move(b.x, y).line(b.x + b.w, y).segments, m, { paint: solid(colour("colorAxis") ?? BLACK), width: 0.5, cap: 0, join: 0 });
  }
  const path = new Path();
  values.forEach((v, i) => {
    if (v === null) return;
    if (i === 0 || values[i - 1] === null) path.move(...place(v, i));
    else path.line(...place(v, i));
  });
  const width = Math.min(6, Math.max(0.25, group.num("lineWeight") ?? 0.75));
  canvas.stroke(path.segments, m, { paint: solid(series), width, cap: 1, join: 1 });
  values.forEach((v, i) => {
    const c = v === null ? undefined : (special(v, i) ?? (group.bool("markers") ? (colour("colorMarkers") ?? series) : undefined));
    if (v === null || !c) return;
    const r = Math.max(1, width);
    const [cx, cy] = place(v, i);
    canvas.fill(new Path().ellipse(cx, cy, r, r).segments, m, solid(c), { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r });
  });
}
