import { flatColour, shade, type Box, type Canvas, type Paint, type Stroke } from "./canvas";
import { mix, WHITE, BLACK, type Colour } from "./colour";
import { chain, rotate, scale as scaleBy, translate, type Matrix } from "./matrix";
import { formatNumber } from "./numberFormat";
import { fillElement, readFill, readLine, type PaintContext } from "./paint";
import { Path } from "./path";
import { TextBody, type Flow, type TextContext } from "./text";
import { El } from "./xml";

interface Series {
  el: El;
  index: number;
  name: string;
  categories: string[];
  /** Horizontal values of a scatter chart. */
  xs: (number | undefined)[];
  values: (number | undefined)[];
  sizes: (number | undefined)[];
  format?: string;
}
interface Group {
  kind: "bar" | "line" | "area" | "pie" | "scatter" | "radar";
  el: El;
  series: Series[];
  grouping: string;
  horizontal: boolean;
  category?: El;
  value?: El;
}
interface Scale {
  min: number;
  max: number;
  step: number;
  log?: number;
  reversed: boolean;
}
interface Label {
  body: TextBody;
  flow: Flow;
}

const KINDS: Record<string, Group["kind"]> = {
  barChart: "bar", bar3DChart: "bar", lineChart: "line", line3DChart: "line", stockChart: "line", areaChart: "area", area3DChart: "area",
  pieChart: "pie", pie3DChart: "pie", doughnutChart: "pie", ofPieChart: "pie", scatterChart: "scatter", bubbleChart: "scatter", radarChart: "radar",
};
const least = (list: readonly number[]) => list.reduce((a, b) => Math.min(a, b), Infinity);
const greatest = (list: readonly number[]) => list.reduce((a, b) => Math.max(a, b), -Infinity);
const MAX_POINTS = 20_000;

const child = (name: string, attrs: Record<string, string>, ...kids: El[]): El => {
  const el = new El(name, attrs);
  el.kids.push(...kids);
  return el;
};
const val = (el: El | undefined, name: string) => el?.at(name)?.str("val");
const flag = (el: El | undefined, name: string): boolean | undefined => {
  const e = el?.at(name);
  return e && (e.bool("val") ?? true);
};

function points(source: El | undefined): { list: string[]; format?: string } {
  const cache = source?.at("strRef", "strCache") ?? source?.at("numRef", "numCache") ?? source?.any("strLit", "numLit") ?? source?.at("multiLvlStrRef", "multiLvlStrCache");
  const count = Math.min(MAX_POINTS, Math.max(0, Math.trunc(cache?.at("ptCount")?.num("val") ?? 0)));
  const list = new Array<string>(count).fill("");
  for (const pt of (cache?.at("lvl") ?? cache)?.all("pt") ?? []) {
    const i = pt.num("idx") ?? -1;
    if (i >= 0 && i < MAX_POINTS) list[i] = pt.at("v")?.text ?? "";
  }
  return { list: Array.from(list, (v) => v ?? ""), format: cache?.at("formatCode")?.text };
}
const numbers = (list: string[]) => list.map((v) => (v.trim() === "" || !Number.isFinite(Number(v)) ? undefined : Number(v)));

/** Writes a number with a format code. */
export type NumberWriter = (v: number, code: string | undefined) => string;

function readGroups(plot: El, write: NumberWriter): Group[] {
  const axes = new Map(plot.kids.filter((k) => k.name.endsWith("Ax")).map((a) => [val(a, "axId"), a]));
  return plot.kids.filter((k) => Object.prototype.hasOwnProperty.call(KINDS, k.name)).map((el) => {
    const own = el.all("axId").map((a) => axes.get(a.str("val"))).filter((a): a is El => a !== undefined);
    const scatter = KINDS[el.name] === "scatter";
    const values = own.filter((a) => a.name === "valAx");
    return {
      kind: KINDS[el.name],
      el,
      grouping: val(el, "grouping") ?? (KINDS[el.name] === "bar" ? "clustered" : "standard"),
      horizontal: val(el, "barDir") === "bar",
      category: scatter ? (values.find((a) => /[bt]/.test(val(a, "axPos") ?? "")) ?? values[0]) : own.find((a) => a.name === "catAx" || a.name === "dateAx"),
      value: scatter ? (values.find((a) => /[lr]/.test(val(a, "axPos") ?? "")) ?? values[1]) : values[0],
      series: el.all("ser").map((ser, i) => {
        const cat = points(ser.any("cat", "xVal"));
        const v = points(ser.any("val", "yVal"));
        const dated = cat.format && !/general|@/i.test(cat.format);
        return {
          el: ser,
          index: ser.at("idx")?.num("val") ?? i,
          name: points(ser.at("tx")).list[0] ?? ser.at("tx", "v")?.text ?? "",
          categories: cat.list.map((c) => (dated && c !== "" && Number.isFinite(Number(c)) ? write(Number(c), cat.format) : c)),
          xs: numbers(cat.list),
          values: numbers(v.list),
          sizes: numbers(points(ser.at("bubbleSize")).list),
          format: v.format,
        };
      }),
    };
  });
}

function niceStep(range: number, most: number): number {
  const raw = range / Math.max(1, most);
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f <= 1.0001 ? 1 : f <= 2.0001 ? 2 : f <= 5.0001 ? 5 : 10) * p;
}

function makeScale(axis: El | undefined, low: number, high: number, most: number, percent: boolean): Scale {
  const scaling = axis?.at("scaling");
  const [fixedMin, fixedMax] = [scaling?.at("min")?.num("val"), scaling?.at("max")?.num("val")];
  const reversed = val(scaling, "orientation") === "maxMin";
  const log = scaling?.at("logBase")?.num("val");
  if (log && log > 1 && high > 0) {
    const at = (v: number) => Math.log(v) / Math.log(log);
    return { min: fixedMin ?? log ** Math.floor(at(low > 0 ? low : 1)), max: fixedMax ?? log ** Math.ceil(at(high)), step: log, log, reversed };
  }
  if (!(high > low)) [low, high] = low === 0 ? [0, 1] : [Math.min(0, low), Math.max(0, high)];
  // The axis starts at zero unless the values sit close together far from it.
  let [min, max] = [low, high];
  if (low >= 0 && (high - low) / high > 1 / 6) min = 0;
  else if (high <= 0 && (high - low) / -low > 1 / 6) max = 0;
  [min, max] = [fixedMin ?? min, fixedMax ?? max];
  if (!(max > min)) max = min + 1;
  const unit = axis?.at("majorUnit")?.num("val") ?? 0;
  const step = unit > 0 ? unit : niceStep((max - min) * (fixedMax === undefined && !percent ? 1.05 : 1), most);
  const room = percent ? 0 : (max - min) * 0.05;
  if (fixedMin === undefined && min !== 0) min = Math.floor((min - (min < 0 ? room : 0)) / step + 1e-9) * step;
  if (fixedMax === undefined && max !== 0) max = Math.ceil((max + (max > 0 ? room : 0)) / step - 1e-9) * step;
  return { min, max, step: (max - min) / step > 200 ? (max - min) / 10 : step, reversed };
}

function ticks(s: Scale): number[] {
  const out: number[] = [];
  if (s.log) for (let v = s.min; v <= s.max * 1.0001 && out.length < 60; v *= s.log) out.push(v);
  else for (let i = 0; out.length < 1000 && s.min + i * s.step <= s.max + s.step * 1e-6; i++) out.push(Number((s.min + i * s.step).toPrecision(12)));
  return out;
}
/** Where a value falls, 0 to 1 along its axis. */
function along(s: Scale, v: number): number {
  const t = s.log ? Math.log(Math.max(v, 1e-300) / s.min) / Math.log(s.max / s.min) : (v - s.min) / (s.max - s.min);
  return s.reversed ? 1 - t : t;
}
const pin = (v: number) => Math.min(1, Math.max(0, v));

/** Draws a chart in `size`, from the saved values it carries. Returns false when none of it can be drawn. */
export async function drawChart(canvas: Canvas, space: El, size: { w: number; h: number }, m: Matrix, paint: PaintContext, text: TextContext, write: NumberWriter = formatNumber): Promise<boolean> {
  const chart = space.at("chart");
  const plotArea = chart?.at("plotArea");
  const groups = plotArea ? readGroups(plotArea, write).filter((g) => g.series.length > 0) : [];
  if (!chart || !plotArea || groups.length === 0) return false;
  const boxPaint = async (spPr: El | undefined, b: Box, fallback?: Paint) => {
    const fill = (await readFill(fillElement(spPr), paint, b)) ?? (fillElement(spPr) ? undefined : fallback);
    const path = new Path().rect(b.x, b.y, b.w, b.h).segments;
    if (fill) canvas.fill(path, m, fill, b);
    const line = await readLine([spPr?.at("ln")], paint);
    if (line) canvas.stroke(path, m, line);
  };
  await boxPaint(space.at("spPr"), { x: 0, y: 0, ...size });

  const ink = paint.scheme("tx1") ?? BLACK;
  const grey = mix(paint.scheme("bg1") ?? WHITE, ink, 0.25);
  const global = space.at("txPr", "p", "pPr", "defRPr");
  const label = async (content: string | El, own: (El | undefined)[], base: { size: number; bold?: boolean; colour?: Colour }, width = Infinity): Promise<Label> => {
    const style = (defRPr: El | undefined) => (defRPr ? child("lstStyle", {}, child("lvl1pPr", {}, defRPr)) : undefined);
    const body = typeof content === "string" ? child("txBody", {}, child("p", {}, child("r", {}, Object.assign(child("t", {}), { text: content })))) : content;
    const plain = child("defRPr", { sz: String(Math.round(base.size * 100)) });
    const styles = [...own.map((o) => style(o?.at("p", "pPr", "defRPr"))), style(global), style(plain)];
    // Sizes read before the default apply to the title too, which stands 20% above the rest.
    const read = await TextBody.read(body, { ...text, styles, baseAt: styles.length - 1, base: { colour: base.colour ?? ink, bold: base.bold } });
    const flow = read.flow(canvas, width);
    // Every line centred in a box just wide enough, wherever its alignment had put it.
    const wide = flow.lines.map((l) => l.runs.reduce((a, r) => Math.max(a, r.x + r.width), 0));
    flow.width = Math.max(0, ...wide);
    flow.lines.forEach((l, i) => (l.x = (flow.width - wide[i]) / 2));
    return { body: read, flow };
  };
  /** Draws a label by a point: `ax`, `ay` say which part of it stands there (0 to 1). */
  const put = (l: Label, x: number, y: number, ax: number, ay: number, turn = 0) =>
    l.body.draw(canvas, l.flow, chain(m, translate(x, y), rotate(turn), translate(-l.flow.width * ax, -l.flow.height * ay)));

  const globalSize = (global?.num("sz") ?? 1000) / 100;
  const pie = groups[0].kind === "pie";
  const view = chart.at("view3D");
  const all = groups.flatMap((g) => g.series);

  const colourOf = (i: number): Colour => {
    const accent = paint.scheme(`accent${(i % 6) + 1}`) ?? ink;
    const round = Math.floor(i / 6);
    return round === 0 ? accent : mix(accent, round % 2 ? BLACK : WHITE, 0.35);
  };
  const solid = (colour: Colour): Paint => ({ kind: "solid", colour });
  const fillOf = async (holders: (El | undefined)[], i: number, b: Box): Promise<Paint | null> => {
    for (const h of holders) {
      const el = fillElement(h?.at("spPr"));
      if (el) return (await readFill(el, paint, b)) ?? null;
    }
    return solid(colourOf(i));
  };
  const lineOf = async (holders: (El | undefined)[], fallback: Stroke | null): Promise<Stroke | null> => {
    const lines = holders.map((h) => h?.at("spPr", "ln")).filter((l): l is El => l !== undefined);
    if (!lines.some((l) => fillElement(l))) return fallback && lines[0]?.num("w") !== undefined ? { ...fallback, width: lines[0].num("w")! / 12_700 } : fallback;
    return readLine(lines, paint);
  };
  const seriesLine = (s: Series, g: Group) =>
    lineOf([s.el], g.kind === "scatter" && (val(g.el, "scatterStyle") === "lineMarker" ? false : g.el.name === "bubbleChart") ? null : { paint: solid(colourOf(s.index)), width: 2.25, cap: 1, join: 1 });

  // Title.
  let area: Box = { x: 0, y: 0, ...size };
  const cut = (b: Box, side: string, by: number): Box =>
    side === "t" ? { ...b, y: b.y + by, h: b.h - by } : side === "b" ? { ...b, h: b.h - by } : side === "l" ? { ...b, x: b.x + by, w: b.w - by } : { ...b, w: b.w - by };
  const manual = (el: El | undefined): { x?: number; y?: number; w?: number; h?: number; inner: boolean } | undefined => {
    const l = el?.at("layout", "manualLayout");
    if (!l) return undefined;
    const n = (name: string) => l.at(name)?.num("val");
    return { x: n("x"), y: n("y"), w: n("w"), h: n("h"), inner: val(l, "layoutTarget") === "inner" };
  };
  const title = chart.at("title");
  const single = all.length === 1 ? all[0].name : "";
  // A single series names its chart, even without a title element.
  if ((title || single) && !flag(chart, "autoTitleDeleted")) {
    const content = title?.at("tx", "rich") ?? (points(title?.at("tx")).list[0] || single || "Chart Title");
    const l = await label(content, [title?.at("txPr")], { size: globalSize * 1.2, bold: true }, size.w * 0.9);
    const at = manual(title);
    if (at?.x !== undefined && at.y !== undefined) put(l, at.x * size.w, at.y * size.h, 0, 0);
    else put(l, size.w / 2, size.h * 0.02 + 3, 0.5, 0);
    if (!flag(title, "overlay")) area = cut(area, "t", l.flow.height + size.h * 0.03 + 6);
  }
  const pad = Math.min(size.w, size.h) * 0.025;
  area = { x: area.x + pad, y: area.y + pad, w: area.w - 2 * pad, h: area.h - 2 * pad };

  // Legend.
  const legend = chart.at("legend");
  if (legend) {
    const hidden = new Set(legend.all("legendEntry").filter((e) => flag(e, "delete")).map((e) => e.at("idx")?.num("val")));
    const vary = pie || (all.length === 1 && flag(groups[0].el, "varyColors") === true && groups[0].kind === "bar");
    const first = all[0];
    const entries = (vary
      ? first.values.map((_, i) => ({ name: first.categories[i] || String(i + 1), i, series: first, group: groups[0], point: first.el.all("dPt").find((d) => d.at("idx")?.num("val") === i) }))
      : groups.flatMap((g) => g.series.map((s) => ({ name: s.name || `Series ${s.index + 1}`, i: s.index, series: s, group: g, point: undefined as El | undefined })))
    ).filter((_, i) => !hidden.has(i)).slice(0, 200);
    const pos = val(legend, "legendPos") ?? "r";
    const side = pos === "tr" ? "r" : pos;
    const beside = side === "l" || side === "r";
    const items: { l: Label; e: (typeof entries)[number] }[] = [];
    for (const e of entries) items.push({ e, l: await label(e.name, [legend.at("txPr")], { size: globalSize }, beside ? size.w * 0.35 : size.w * 0.8) });
    if (items.length > 0) {
      const lineHeight = Math.max(...items.map((i) => i.l.flow.height));
      const key = lineHeight * 0.55;
      const lined = (g: Group) => g.kind === "line" || (g.kind === "scatter" && g.el.name !== "bubbleChart") || g.kind === "radar";
      const keyWidth = entries.some((e) => lined(e.group)) ? key * 2.6 : key;
      const widths = items.map((i) => keyWidth + key * 0.6 + i.l.flow.width + key * 1.6);
      const at = manual(legend);
      const rows: number[][] = [];
      if (beside) items.forEach((_, i) => rows.push([i]));
      else {
        const most = at?.w ? at.w * size.w + key : area.w;
        let used = Infinity;
        items.forEach((_, i) => {
          if (used + widths[i] > most) {
            rows.push([]);
            used = 0;
          }
          rows[rows.length - 1].push(i);
          used += widths[i];
        });
      }
      const pitch = lineHeight * (beside ? 1.25 : 1.1);
      const w = Math.max(...rows.map((r) => r.reduce((a, i) => a + widths[i], 0))) - key;
      const h = rows.length * pitch;
      const x0 = at?.x !== undefined ? at.x * size.w : side === "l" ? area.x : side === "r" ? area.x + area.w - w : size.w / 2 - w / 2;
      const y0 = at?.y !== undefined ? at.y * size.h : side === "t" ? area.y : side === "b" ? area.y + area.h - h : pos === "tr" ? area.y : area.y + (area.h - h) / 2;
      for (const [r, row] of rows.entries()) {
        let x = beside || at?.x !== undefined ? x0 : size.w / 2 - (row.reduce((a, i) => a + widths[i], 0) - key) / 2;
        for (const i of row) {
          const { l, e } = items[i];
          const y = y0 + r * pitch + pitch / 2;
          if (lined(e.group)) {
            const line = await seriesLine(e.series, e.group);
            if (line) canvas.stroke(new Path().move(x, y).line(x + keyWidth, y).segments, m, line);
            await marker(e.series, e.group, x + keyWidth / 2, y);
          } else {
            const b = { x: x + (keyWidth - key) / 2, y: y - key / 2, w: key, h: key };
            const fill = await fillOf([e.point, e.series.el], e.i, b);
            if (fill) canvas.fill(new Path().rect(b.x, b.y, b.w, b.h).segments, m, fill, b);
          }
          put(l, x + keyWidth + key * 0.6, y, 0, 0.5);
          x += widths[i];
        }
      }
      if (!flag(legend, "overlay")) area = cut(area, side, (beside ? w : h) + pad);
    }
  }

  async function marker(s: Series, g: Group, x: number, y: number): Promise<void> {
    const el = s.el.at("marker");
    const symbol = val(el, "symbol");
    if (symbol === "none" || g.el.name === "bubbleChart" || (g.kind === "line" && (!flag(g.el, "marker") && !el)) || (g.kind === "radar" && !el)) return;
    const r = (el?.at("size")?.num("val") ?? (symbol ? 5 : 7)) / 2;
    const shape = symbol ?? ["diamond", "square", "triangle", "x", "star", "circle"][s.index % 6];
    const p = new Path();
    if (shape === "circle" || shape === "dot") p.ellipse(x, y, r, r);
    else if (shape === "diamond") p.polygon(x, y - r, x + r, y, x, y + r, x - r, y);
    else if (shape === "triangle") p.polygon(x, y - r, x + r, y + r, x - r, y + r);
    else if (shape === "dash") p.rect(x - r, y - r / 4, 2 * r, r / 2);
    else if (shape === "x" || shape === "plus" || shape === "star") {
      if (shape !== "plus") p.move(x - r, y - r).line(x + r, y + r).move(x + r, y - r).line(x - r, y + r);
      if (shape !== "x") p.move(x, y - r).line(x, y + r).move(x - r, y).line(x + r, y);
    } else p.rect(x - r, y - r, 2 * r, 2 * r);
    const b = { x: x - r, y: y - r, w: 2 * r, h: 2 * r };
    const fill = await fillOf([el, fillElement(el?.at("spPr")) ? undefined : child("x", {}, ...(s.el.at("spPr", "ln") && fillElement(s.el.at("spPr", "ln"))?.name === "solidFill" ? [child("spPr", {}, fillElement(s.el.at("spPr", "ln"))!)] : []))], s.index, b);
    if (shape === "x" || shape === "plus" || shape === "star") {
      if (fill) canvas.stroke(p.segments, m, { paint: fill, width: 1, cap: 0, join: 1 });
      return;
    }
    if (fill) canvas.fill(p.segments, m, fill, b);
    const line = await lineOf([el], null);
    if (line) canvas.stroke(p.segments, m, line);
  }

  /** What the labels of a point show, or nothing. */
  const dataLabel = async (g: Group, s: Series, i: number, v: number, percent?: number): Promise<{ l: Label; pos?: string } | undefined> => {
    const list = s.el.at("dLbls") ?? g.el.at("dLbls");
    const own = list?.all("dLbl").find((d) => d.at("idx")?.num("val") === i);
    if (!list || flag(own ?? list, "delete")) return undefined;
    const show = (n: string) => flag(own, n) ?? flag(list, n) ?? false;
    const rich = own?.at("tx", "rich");
    const format = (own?.at("numFmt") ?? list.at("numFmt"))?.str("formatCode");
    const parts: string[] = [];
    if (show("showSerName")) parts.push(s.name);
    if (show("showCatName")) parts.push(s.categories[i] ?? "");
    if (show("showVal")) parts.push(write(v, format ?? s.format));
    if (show("showPercent") && percent !== undefined) parts.push(write(percent, format && format.includes("%") ? format : "0%"));
    if (!rich && parts.length === 0) return undefined;
    const separator = (own?.at("separator") ?? list.at("separator"))?.text ?? (parts.length > 1 && g.kind === "pie" ? "\n" : "; ");
    return { l: await label(rich ?? parts.join(separator), [own?.at("txPr"), list.at("txPr")], { size: globalSize }), pos: val(own, "dLblPos") ?? val(list, "dLblPos") };
  };

  /** A pie whose small slices are gathered in one, shown again on their own in a second pie or a bar. */
  const twoPies = async (g: Group, b: Box) => {
    const s = g.series[0];
    const values = s.values.map((v) => Math.abs(v ?? 0));
    const total = values.reduce((x, y) => x + y, 0);
    if (total === 0) return;
    const how = val(g.el, "splitType") ?? "auto";
    const limit = g.el.at("splitPos")?.num("val") ?? 0;
    const chosen = g.el.at("custSplit")?.all("secondPiePt").map((p) => p.num("val"));
    const last = how === "pos" ? limit : Math.ceil(values.length / 3);
    const isSmall = (v: number, i: number) => (how === "cust" ? (chosen?.includes(i) ?? false) : how === "val" ? v < limit : how === "percent" ? (v / total) * 100 < limit : i >= values.length - last);
    const small = values.flatMap((v, i) => (isSmall(v, i) ? [i] : []));
    const part = small.reduce((sum, i) => sum + values[i], 0);
    const bar = val(g.el, "ofPieType") === "bar";
    const scale = Math.min(2, Math.max(0.05, (g.el.at("secondPieSize")?.num("val") ?? 75) / 100));
    const gap = Math.min(5, Math.max(0, (g.el.at("gapWidth")?.num("val") ?? 100) / 100)) * scale;
    const r = Math.min((b.h / 2) * 0.96, b.w / (2 + gap + (bar ? 1 : 2) * scale), ((b.h / 2) * 0.96) / scale);
    const r2 = r * scale;
    const cx = b.x + (b.w - r * (2 + gap + (bar ? 1 : 2) * scale)) / 2 + r;
    const cy = b.y + b.h / 2;
    const x2 = cx + r + gap * r;
    const all = { ...s, categories: [...Array.from({ length: values.length }, (_, i) => s.categories[i] ?? ""), "Other"] };
    const later: (() => void)[] = [];
    const paintPart = async (p: Path, i: number, box: Box, v: number, [lx, ly]: [number, number]) => {
      const point = s.el.all("dPt").find((d) => d.at("idx")?.num("val") === i);
      const fill = await fillOf([point], i, box);
      const line = await lineOf([point, s.el], null);
      if (fill) canvas.fill(p.segments, m, fill, box);
      if (line) canvas.stroke(p.segments, m, line);
      const d = await dataLabel(g, all, i, v, v / total);
      if (d) later.push(() => put(d.l, lx, ly, 0.5, 0.5));
    };
    const slice = async (x: number, radius: number, from: number, sweep: number, i: number, v: number) => {
      if (sweep <= 0) return;
      const on = (d: number, deg: number): [number, number] => [x + d * Math.cos((deg * Math.PI) / 180), cy + d * Math.sin((deg * Math.PI) / 180)];
      const p = new Path().move(...on(radius, from)).arc(radius, radius, from, sweep);
      if (sweep < 359.99) p.line(x, cy);
      await paintPart(p.close(), i, { x: x - radius, y: cy - radius, w: 2 * radius, h: 2 * radius }, v, on(radius * 0.65, from + sweep / 2));
    };
    // The gathered slice faces the second pie.
    const half = (part / total) * 180;
    if (part > 0) {
      const y = r * Math.sin((half * Math.PI) / 180);
      const x = cx + r * Math.cos((half * Math.PI) / 180);
      const to = bar ? x2 : x2 + r2;
      canvas.stroke(new Path().move(x, cy - y).line(to, cy - r2).move(x, cy + y).line(to, cy + r2).segments, m, (await lineOf([g.el.at("serLines")], null)) ?? { paint: solid(grey), width: 0.75, cap: 0, join: 1 });
    }
    let from = half;
    for (const [i, v] of values.entries()) {
      if (small.includes(i)) continue;
      await slice(cx, r, from, (v / total) * 360, i, v);
      from += (v / total) * 360;
    }
    await slice(cx, r, -half, 2 * half, values.length, part);
    let [turn, top] = [-90, cy - r2];
    for (const i of small) {
      const share = part > 0 ? values[i] / part : 0;
      if (bar) {
        const box = { x: x2, y: top, w: r2, h: 2 * r2 * share };
        if (box.h > 0) await paintPart(new Path().rect(box.x, box.y, box.w, box.h), i, box, values[i], [x2 + r2 / 2, top + box.h / 2]);
        top += box.h;
      } else {
        await slice(x2 + r2, r2, turn, share * 360, i, values[i]);
        turn += share * 360;
      }
    }
    later.forEach((f) => f());
  };

  // Pie and doughnut.
  if (pie) {
    const g = groups[0];
    const at = manual(plotArea);
    const b = at?.w && at.h ? { x: (at.x ?? 0) * size.w, y: (at.y ?? 0) * size.h, w: at.w * size.w, h: at.h * size.h } : area;
    if (g.el.name === "ofPieChart") {
      await twoPies(g, b);
      return true;
    }
    const outside = g.series[0].el.at("dLbls") ?? g.el.at("dLbls");
    const shrink = !at && /outEnd|bestFit/.test(val(outside, "dLblPos") ?? "") ? 0.8 : 0.96;
    const doughnut = g.el.name === "doughnutChart";
    const list = doughnut ? g.series : g.series.slice(0, 1);
    const exploded = Math.max(0, ...list[0].el.all("dPt").map((d) => d.at("explosion")?.num("val") ?? 0), list[0].el.at("explosion")?.num("val") ?? 0) / 100;
    // A 3D pie: the disc seen from above at an angle, on its edge.
    const deep = g.el.name === "pie3DChart";
    const tilt = deep ? Math.min(1, Math.max(0.2, Math.sin(((view?.at("rotX")?.num("val") ?? 30) * Math.PI) / 180))) : 1;
    const thick = deep ? 0.3 * Math.sqrt(1 - tilt * tilt) * Math.min(3, Math.max(0.05, (view?.at("hPercent")?.num("val") ?? 100) / 100)) : 0;
    const outer = (Math.min(b.w / 2, b.h / (2 * tilt + thick)) * (at ? 1 : shrink)) / (1 + Math.min(exploded, 1));
    const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2];
    const hole = doughnut ? ((g.el.at("holeSize")?.num("val") ?? 50) / 100) * outer : 0;
    const later: (() => void)[] = [];
    const wall = outer * thick;
    const seen = deep ? chain(m, translate(0, cy - wall / 2), scaleBy(1, tilt), translate(0, -cy)) : m;
    const onPage = (y: number) => (deep ? cy - wall / 2 + (y - cy) * tilt : y);
    const slices: { front: number; draw: () => void }[] = [];
    for (const [k, s] of list.entries()) {
      const total = s.values.reduce<number>((a, v) => a + Math.abs(v ?? 0), 0);
      if (total === 0) continue;
      const ring = (outer - hole) / list.length;
      const [r0, r1] = [hole + ring * k, hole + ring * (k + 1)];
      let from = (g.el.at("firstSliceAng")?.num("val") ?? 0) - 90;
      for (const [i, v] of s.values.entries()) {
        const sweep = (Math.abs(v ?? 0) / total) * 360;
        if (sweep <= 0) continue;
        const point = s.el.all("dPt").find((d) => d.at("idx")?.num("val") === i);
        const mid = ((from + sweep / 2) * Math.PI) / 180;
        const away = ((point?.at("explosion")?.num("val") ?? s.el.at("explosion")?.num("val") ?? 0) / 100) * r1;
        const [x, y] = [cx + away * Math.cos(mid), cy + away * Math.sin(mid)];
        const on = (r: number, deg: number): [number, number] => [x + r * Math.cos((deg * Math.PI) / 180), y + r * Math.sin((deg * Math.PI) / 180)];
        const p = new Path().move(...on(r1, from)).arc(r1, r1, from, sweep);
        if (r0 > 0) p.line(...on(r0, from + sweep)).arc(r0, r0, from + sweep, -sweep);
        else if (sweep < 359.99) p.line(x, y);
        p.close();
        const box = { x: x - r1, y: y - r1, w: 2 * r1, h: 2 * r1 };
        const fill = await fillOf([point, flag(g.el, "varyColors") === false ? s.el : undefined], flag(g.el, "varyColors") === false ? s.index : i, box);
        const line = await lineOf([point, s.el], null);
        const [a0, a1] = [from, from + sweep];
        slices.push({
          front: Math.sin(mid),
          draw: () => {
            if (deep && fill) {
              const side = shade(fill, -0.35);
              const panel = (q: Path) => canvas.fill(q.segments, m, side, { x: x - r1, y: onPage(y - r1), w: 2 * r1, h: 2 * r1 * tilt + wall });
              // The cut faces that look this way, once a slice is pulled out.
              if (exploded > 0 && sweep < 359.99) for (const [deg, facing] of [[a0, -Math.cos((a0 * Math.PI) / 180)], [a1, Math.cos((a1 * Math.PI) / 180)]]) {
                const [ex, ey] = on(r1, deg);
                if (facing > 0) panel(new Path().polygon(x, onPage(y), ex, onPage(ey), ex, onPage(ey) + wall, x, onPage(y) + wall));
              }
              // The rim, where it faces the front: between 0 and 180 degrees.
              for (let turn = -720; turn <= 720; turn += 360) {
                const [b0, b1] = [Math.max(a0, turn), Math.min(a1, turn + 180)];
                if (b1 - b0 < 1e-6) continue;
                const steps = Math.max(1, Math.ceil((b1 - b0) / 4));
                const rim = Array.from({ length: steps + 1 }, (_, k) => on(r1, b0 + ((b1 - b0) * k) / steps)).map(([px, py]) => [px, onPage(py)]);
                panel(new Path().polygon(...rim.flat(), ...[...rim].reverse().flatMap(([px, py]) => [px, py + wall])));
              }
            }
            if (fill) canvas.fill(p.segments, seen, fill, box);
            if (line) canvas.stroke(p.segments, seen, line);
          },
        });
        const d = await dataLabel(g, s, i, v ?? 0, Math.abs(v ?? 0) / total);
        if (d) {
          const r = r0 > 0 ? (r0 + r1) / 2 : d.pos === "outEnd" || (d.pos === "bestFit" && sweep < 20) ? r1 : d.pos === "inEnd" ? r1 * 0.8 : r1 * (d.pos === "ctr" ? 0.5 : 0.65);
          const out = r === r1;
          const [lx, ly] = [x + (r + (out ? 4 : 0)) * Math.cos(mid), y + (r + (out ? 4 : 0)) * Math.sin(mid)];
          later.push(() => put(d.l, lx, onPage(ly) + (out && ly > cy ? wall : 0), out ? (1 - Math.cos(mid)) / 2 : 0.5, out ? (1 - Math.sin(mid)) / 2 : 0.5));
        }
        from += sweep;
      }
    }
    // The back ones first: those in front stand before them.
    if (deep) slices.sort((a, b) => a.front - b.front);
    slices.forEach((q) => q.draw());
    later.forEach((f) => f());
    return true;
  }

  const count = Math.max(1, ...all.map((s) => Math.max(s.values.length, s.categories.length)));
  const categories = Array.from({ length: count }, (_, i) => all.find((s) => s.categories[i])?.categories[i] ?? (all.some((s) => s.categories.length > 0) ? "" : String(i + 1)));

  // Radar: a web and one outline per series.
  if (groups[0].kind === "radar") {
    const g = groups[0];
    const names = await Promise.all(categories.map((c) => label(c, [g.category?.at("txPr")], { size: globalSize })));
    const most = Math.max(...names.map((n, i) => n.flow.width * Math.abs(Math.sin((2 * Math.PI * i) / count))), 0);
    const r = Math.max(5, Math.min(area.w / 2 - most, area.h / 2 - (names[0]?.flow.height ?? 0)));
    const [cx, cy] = [area.x + area.w / 2, area.y + area.h / 2];
    const values = all.flatMap((s) => s.values.filter((v): v is number => v !== undefined));
    const scale = makeScale(g.value, Math.min(0, least(values)), Math.max(0, greatest(values)), Math.max(2, r / (globalSize * 1.6)), false);
    const spoke = (i: number, t: number): [number, number] => [cx + r * t * Math.sin((2 * Math.PI * i) / count), cy - r * t * Math.cos((2 * Math.PI * i) / count)];
    const web = new Path();
    for (const t of ticks(scale)) web.polygon(...Array.from({ length: count }, (_, i) => spoke(i, along(scale, t))).flat());
    for (let i = 0; i < count; i++) web.move(cx, cy).line(...spoke(i, 1));
    canvas.stroke(web.segments, m, { paint: solid(grey), width: 0.75, cap: 0, join: 1 });
    names.forEach((n, i) => {
      const [x, y] = spoke(i, 1);
      put(n, x + 3 * Math.sign(Math.round((x - cx) * 10)), y, (1 - (x - cx) / r) / 2, (1 - (y - cy) / r) / 2);
    });
    for (const s of all) {
      const p = new Path().polygon(...Array.from({ length: count }, (_, i) => spoke(i, pin(along(scale, s.values[i] ?? 0)))).flat());
      if (val(g.el, "radarStyle") === "filled") {
        const fill = await fillOf([s.el], s.index, area);
        if (fill) canvas.fill(p.segments, m, fill, area);
      } else {
        const line = await seriesLine(s, g);
        if (line) canvas.stroke(p.segments, m, line);
      }
      for (let i = 0; i < count; i++) await marker(s, g, ...spoke(i, pin(along(scale, s.values[i] ?? 0))));
    }
    for (const t of ticks(scale)) put(await label(write(t, g.value?.at("numFmt")?.str("formatCode") ?? all[0].format), [g.value?.at("txPr")], { size: globalSize }), cx - 3, cy - r * along(scale, t), 1, 0.5);
    return true;
  }

  // Axes: one scale per value axis in use.
  const horizontal = groups.some((g) => g.horizontal);
  const stackedOf = (g: Group) => g.grouping === "stacked" || g.grouping === "percentStacked";
  const extent = (g: Group): [number, number] => {
    if (!stackedOf(g)) {
      const v = g.series.flatMap((s) => s.values.filter((n): n is number => n !== undefined));
      const span: [number, number] = v.length > 0 ? [least(v), greatest(v)] : [0, 1];
      return g.kind === "scatter" || g.kind === "line" ? span : [Math.min(0, span[0]) || span[0], Math.max(0, span[1]) || span[1]];
    }
    let [low, high] = [0, 0];
    for (let i = 0; i < count; i++) {
      const v = g.series.map((s) => s.values[i] ?? 0);
      const [up, down] = [v.filter((n) => n > 0).reduce((a, b) => a + b, 0), v.filter((n) => n < 0).reduce((a, b) => a + b, 0)];
      const whole = g.grouping === "percentStacked" ? up - down || 1 : 1;
      [low, high] = [Math.min(low, down / whole), Math.max(high, up / whole)];
    }
    return [low, high];
  };
  const valueAxes = [...new Set(groups.map((g) => g.value))];
  const primary = valueAxes[0];
  const secondary = valueAxes[1];
  const categoryAxis = groups[0].category;
  const scatter = groups[0].kind === "scatter";
  const shown = (a: El | undefined) => a !== undefined && !flag(a, "delete");
  const labelled = (a: El | undefined) => shown(a) && val(a, "tickLblPos") !== "none";

  // Axis titles first: they take room on the rim.
  const titled = async (a: El | undefined, side: string) => {
    const t = shown(a) ? a?.at("title") : undefined;
    if (!t) return;
    const l = await label(t.at("tx", "rich") ?? points(t.at("tx")).list[0] ?? "Axis Title", [t.at("txPr")], { size: globalSize, bold: true });
    const h = l.flow.height;
    if (side === "l") put(l, area.x + h / 2, area.y + area.h / 2, 0.5, 0.5, -90);
    else if (side === "r") put(l, area.x + area.w - h / 2, area.y + area.h / 2, 0.5, 0.5, -90);
    else put(l, area.x + area.w / 2, side === "t" ? area.y : area.y + area.h, 0.5, side === "t" ? 0 : 1);
    area = cut(area, side, h + pad / 2);
  };
  const sideOf = (a: El | undefined, fallback: string) => val(a, "axPos") ?? fallback;
  const valueSide = horizontal ? (sideOf(primary, "b") === "t" ? "t" : "b") : sideOf(primary, "l") === "r" ? "r" : "l";
  const categorySide = horizontal ? (sideOf(categoryAxis, "l") === "r" ? "r" : "l") : sideOf(categoryAxis, "b") === "t" ? "t" : "b";
  await titled(categoryAxis, categorySide);
  await titled(primary, valueSide);
  if (secondary) await titled(secondary, horizontal ? "t" : "r");

  const fixed = manual(plotArea);
  const guess = fixed?.w && fixed.h ? { w: fixed.w * size.w, h: fixed.h * size.h } : { w: area.w * 0.85, h: area.h * 0.85 };
  const sizeOf = (a: El | undefined) => (a?.at("txPr", "p", "pPr", "defRPr")?.num("sz") ?? globalSize * 100) / 100;
  const scaleOf = (axis: El | undefined): Scale => {
    const mine = groups.filter((g) => g.value === axis);
    const spans = mine.map(extent);
    const percent = mine.some((g) => g.grouping === "percentStacked");
    const room = horizontal ? guess.w / (sizeOf(axis) * 4) : guess.h / (sizeOf(axis) * 2.2);
    return makeScale(axis, Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1])), Math.min(10, Math.max(1, room)), percent);
  };
  const scales = new Map(valueAxes.map((a) => [a, scaleOf(a)]));
  const xs = scatter ? all.flatMap((s) => (s.xs.some((v) => v !== undefined) ? s.xs : s.values.map((_, i) => i + 1)).filter((v): v is number => v !== undefined)) : [];
  const xScale = scatter ? makeScale(categoryAxis, least(xs), greatest(xs), Math.min(10, Math.max(1, guess.w / (sizeOf(categoryAxis) * 4))), false) : undefined;
  const tickLabels = async (axis: El | undefined, s: Scale) => {
    if (!labelled(axis)) return [];
    const mine = groups.find((g) => g.value === axis);
    const f = axis?.at("numFmt");
    const linked = f?.bool("sourceLinked") !== false && mine?.grouping !== "percentStacked";
    const code = (linked ? mine?.series[0].format : undefined) ?? f?.str("formatCode") ?? (mine?.grouping === "percentStacked" ? "0%" : undefined);
    const out: { v: number; l: Label }[] = [];
    for (const v of ticks(s)) out.push({ v, l: await label(write(v, code), [axis?.at("txPr")], { size: globalSize }) });
    return out;
  };
  const valueLabels = await tickLabels(primary, scales.get(primary)!);
  const secondLabels = secondary ? await tickLabels(secondary, scales.get(secondary)!) : [];
  const xLabels = xScale ? await tickLabels(categoryAxis, xScale) : [];
  const widest = (l: { l: Label }[]) => Math.max(0, ...l.map((t) => t.l.flow.width));
  const tallest = (l: { l: Label }[]) => Math.max(0, ...l.map((t) => t.l.flow.height));

  // The plot's inside: what is left once the labels have their room.
  const gap = 4;
  let plot: Box = area;
  if (fixed?.w && fixed.h) plot = { x: (fixed.x ?? 0) * size.w, y: (fixed.y ?? 0) * size.h, w: fixed.w * size.w, h: fixed.h * size.h };
  const inner = fixed?.inner && fixed.w && fixed.h;
  const showNames = !scatter && labelled(categoryAxis);
  let names: Label[] = [];
  let turned = 0;
  let every = 1;
  if (horizontal) {
    if (showNames) names = await Promise.all(categories.map((c) => label(c, [categoryAxis?.at("txPr")], { size: globalSize }, plot.w * 0.35)));
    if (!inner) {
      plot = cut(plot, valueSide, tallest(valueLabels) + gap);
      if (secondary) plot = cut(plot, "t", tallest(secondLabels) + gap);
      if (names.length > 0) plot = cut(plot, categorySide, Math.max(...names.map((n) => n.flow.width)) + gap);
      plot = cut(plot, "r", widest(valueLabels) / 2);
    }
  } else {
    if (!inner) {
      plot = cut(plot, valueSide, widest(valueLabels) + gap);
      if (secondary) plot = cut(plot, "r", widest(secondLabels) + gap);
      plot = cut(plot, "t", tallest(valueLabels) / 2);
      if (scatter) plot = cut(plot, "b", tallest(xLabels) + gap);
    }
    if (showNames) {
      // Wrapped under their bar if they fit, else turned; then thinned out.
      const step = plot.w / count;
      const spin = (categoryAxis?.at("txPr", "bodyPr")?.num("rot") ?? -60_000_000) / 60_000;
      const natural = await Promise.all(categories.map((c) => label(c, [categoryAxis?.at("txPr")], { size: globalSize })));
      const long = Math.max(...natural.map((n) => n.flow.width));
      const high = Math.max(...natural.map((n) => n.flow.height));
      const word = Math.max(...(await Promise.all([...new Set(categories.flatMap((c) => c.split(/\s+/)))].slice(0, 400).map((w) => label(w, [categoryAxis?.at("txPr")], { size: globalSize })))).map((l) => l.flow.width), 0);
      names = natural;
      if (Math.abs(spin) <= 90 && spin !== 0) turned = spin;
      else if (long > step * 0.95 && spin !== 0) {
        const wrapped = word <= step * 0.95 ? await Promise.all(categories.map((c) => label(c, [categoryAxis?.at("txPr")], { size: globalSize }, step * 0.95))) : [];
        if (wrapped.length > 0 && Math.max(...wrapped.map((n) => n.flow.height)) < plot.h * 0.35) names = wrapped;
        else turned = step > high * 1.6 ? -45 : -90;
      }
      const across = turned === 0 ? (names === natural && long > step ? long * 1.1 : step) : high * (Math.abs(turned) < 80 ? 1.5 : 1.05);
      every = Math.max(1, categoryAxis?.at("tickLblSkip")?.num("val") ?? Math.ceil(across / step - 0.01));
      let depth = Math.max(...names.map((n) => n.flow.height));
      if (turned !== 0) {
        // Turned names take at most part of the height, cut short past it.
        const [sin, cos] = [Math.sin((Math.abs(turned) * Math.PI) / 180), Math.cos((turned * Math.PI) / 180)];
        const most = Math.max(high * 2, (plot.h * 0.4 - high * 0.7) / Math.max(0.2, sin));
        if (long > most)
          names = await Promise.all(names.map((n, i) => (n.flow.width <= most ? n : label(`${categories[i].slice(0, Math.max(1, Math.floor((categories[i].length * most) / n.flow.width) - 2)).trim()}…`, [categoryAxis?.at("txPr")], { size: globalSize }))));
        const reach = Math.max(...names.map((n) => n.flow.width));
        depth = reach * sin + high * 0.7;
        if (!inner && turned < 0) plot = cut(plot, "l", Math.max(0, Math.max(...names.map((n, i) => n.flow.width * cos - (i + 0.5) * step)) - (plot.x - area.x)));
      }
      // Next to an axis that values go below, names stand partly inside the plot.
      const s = scales.get(primary)!;
      const under = val(categoryAxis, "tickLblPos") === "low" || s.log ? 0 : (s.reversed ? 0 : Math.min(1, Math.max(0, -s.min / (s.max - s.min)))) * plot.h;
      if (!inner) plot = cut(plot, categorySide, Math.max(0, depth + gap - under));
    }
  }
  // A 3D chart: its front stands before a back wall moved up and to the right by its depth.
  const solidGroup = groups.find((g) => /3DChart$/.test(g.el.name));
  const inRows = solidGroup !== undefined && (solidGroup.kind === "line" || solidGroup.grouping === "standard");
  const rows = inRows ? solidGroup.series.length : 1;
  let depth: [number, number] = [0, 0];
  if (solidGroup) {
    const angle = (name: string, fallback: number) => (Math.min(60, Math.max(5, Math.abs(((view?.at(name)?.num("val") ?? fallback) + 180) % 360 - 180))) * Math.PI) / 180;
    const step = (horizontal ? plot.h : plot.w) / count;
    const deep = Math.min(Math.min(plot.w, plot.h) * 0.45, step * Math.min(rows, 6) * 0.9 * Math.min(2, (view?.at("depthPercent")?.num("val") ?? 100) / 100));
    depth = [deep * Math.sin(angle("rotY", 20)) * 1.3, deep * Math.sin(angle("rotX", 15)) * 1.3];
    plot = { x: plot.x, y: plot.y + depth[1], w: plot.w - depth[0], h: plot.h - depth[1] };
  }
  plot = { ...plot, w: Math.max(1, plot.w), h: Math.max(1, plot.h) };
  const backWall: Box = { ...plot, x: plot.x + depth[0], y: plot.y - depth[1] };
  await boxPaint(plotArea.at("spPr"), backWall);

  const hair = (colour: Colour): Stroke => ({ paint: solid(colour), width: 0.75, cap: 0, join: 1 });
  const at = (s: Scale, v: number) => (horizontal ? plot.x + plot.w * pin(along(s, v)) : plot.y + plot.h * (1 - pin(along(s, v))));
  // Lines across the back wall, and along the side of a 3D chart from its front.
  const segment = (path: Path, v: number) =>
    horizontal
      ? path.move(v, plot.y + plot.h).line(v + depth[0], plot.y + plot.h - depth[1]).line(v + depth[0], backWall.y)
      : path.move(plot.x, v).line(plot.x + depth[0], v - depth[1]).line(backWall.x + plot.w, v - depth[1]);
  const main = scales.get(primary)!;
  for (const axis of valueAxes) {
    const grid = axis?.at("majorGridlines");
    if (!grid) continue;
    const p = new Path();
    for (const t of ticks(scales.get(axis)!)) segment(p, at(scales.get(axis)!, t));
    const line = await lineOf([grid], hair(grey));
    if (line) canvas.stroke(p.segments, m, line);
  }
  if (xScale && categoryAxis?.at("majorGridlines")) {
    const p = new Path();
    for (const t of ticks(xScale)) p.move(plot.x + plot.w * along(xScale, t), plot.y).line(plot.x + plot.w * along(xScale, t), plot.y + plot.h);
    const line = await lineOf([categoryAxis.at("majorGridlines")], hair(grey));
    if (line) canvas.stroke(p.segments, m, line);
  }

  // Categories stand in the middle of their share of the axis, or on its ticks for areas.
  const flipped = !scatter && val(categoryAxis?.at("scaling"), "orientation") === "maxMin";
  const onTicks = groups.every((g) => g.kind === "area") || val(primary, "crossBetween") === "midCat";
  const spot = (i: number): number => {
    let t = onTicks ? (count > 1 ? i / (count - 1) : 0.5) : (i + 0.5) / count;
    if (flipped) t = 1 - t;
    return horizontal ? plot.y + plot.h * (1 - t) : plot.x + plot.w * t;
  };
  const zero = (s: Scale) => at(s, s.log ? s.min : Math.min(s.max, Math.max(s.min, 0)));
  const labels: (() => void)[] = [];
  /** 3D pieces wait to be drawn from the back row to the front, and in a row from left to right. */
  const pieces: { row: number; at: number; draw: () => void }[] = [];
  const pushed = (z: number): [number, number] => [depth[0] * z, -depth[1] * z];
  /** A block standing on `b`, between the depths `z0` and `z1`. */
  const block = (b: Box, z0: number, z1: number, fill: Paint, shape: string, upward: boolean, line: Stroke | null) => {
    const [ox, oy] = pushed(z0);
    const [dx, dy] = [pushed(z1)[0] - ox, pushed(z1)[1] - oy];
    const [x, y, w, h] = [b.x + ox, b.y + oy, b.w, b.h];
    const face = (p: Path, by: number, lined = true) => {
      canvas.fill(p.segments, m, shade(fill, by), { x, y, w, h });
      if (line && lined) canvas.stroke(p.segments, m, line);
    };
    if (shape === "box") {
      face(new Path().polygon(x, y, x + dx, y + dy, x + w + dx, y + dy, x + w, y), 0.25);
      face(new Path().polygon(x + w, y, x + w + dx, y + dy, x + w + dx, y + h + dy, x + w, y + h), -0.3);
      face(new Path().rect(x, y, w, h), 0);
      return;
    }
    const colour = flatColour(fill);
    const rounded: Paint = colour ? { kind: "gradient", angle: horizontal ? 90 : 0, stops: [[0, -0.3], [0.35, 0.2], [1, -0.4]].map(([at, by]) => ({ at, colour: (shade(solid(colour), by) as { colour: Colour }).colour })) } : fill;
    const pointed = /cone|pyramid/.test(shape);
    const [cx, cy] = [x + dx / 2, y + dy / 2];
    const p = new Path();
    if (horizontal) {
      const rx = Math.max(1, Math.min(w / 2, Math.abs(dx) / 2));
      const [root, tip] = upward ? [cx, cx + w] : [cx + w, cx];
      if (pointed) p.move(root, cy).line(tip, cy + h / 2, root, cy + h).arc(rx, h / 2, 90, 180).close();
      else p.move(cx, cy).line(cx + w, cy).line(cx + w, cy + h).line(cx, cy + h).arc(rx, h / 2, 90, 180).close();
      canvas.fill(p.segments, m, rounded, { x: cx - rx, y: cy, w: w + rx, h });
      if (!pointed) face(new Path().ellipse(cx + w, cy + h / 2, rx, h / 2), 0.25);
      return;
    }
    const ry = Math.max(1, Math.min(h / 2, Math.abs(dy) / 2));
    const [root, tip] = upward ? [cy + h, cy] : [cy, cy + h];
    if (pointed) p.move(cx, root).line(cx + w / 2, tip, cx + w, root).arc(w / 2, ry, 0, 180).close();
    else p.move(cx, cy).line(cx + w, cy).line(cx + w, cy + h).arc(w / 2, ry, 0, 180).close();
    canvas.fill(p.segments, m, rounded, { x: cx, y: cy, w, h: h + ry });
    if (!pointed) face(new Path().ellipse(cx + w / 2, cy, w / 2, ry), 0.25);
  };
  const order: Group["kind"][] = ["area", "bar", "line", "scatter"];
  for (const g of [...groups].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
    const scale = scales.get(g.value)!;
    const up = new Array<number>(count).fill(0);
    const down = new Array<number>(count).fill(0);
    const totals = Array.from({ length: count }, (_, i) => g.series.reduce((a, s) => a + Math.abs(s.values[i] ?? 0), 0) || 1);
    const stacked = stackedOf(g);
    const deep = g === solidGroup;
    const share = (v: number, i: number) => (g.grouping === "percentStacked" ? v / totals[i] : v);
    /** From and to on the value axis for a point, piling it up when stacked. */
    const pile = (v: number, i: number): [number, number] => {
      const part = share(v, i);
      if (!stacked) return [scale.log ? scale.min : 0, part];
      const list = v < 0 ? down : up;
      const from = list[i];
      list[i] += part;
      return [from, list[i]];
    };
    if (g.kind === "bar") {
      const step = (horizontal ? plot.h : plot.w) / count;
      const behind = deep && inRows;
      const n = stacked || behind ? 1 : g.series.length;
      const space = (g.el.at("gapWidth")?.num("val") ?? 150) / 100;
      const overlap = stacked ? 0 : (g.el.at("overlap")?.num("val") ?? 0) / 100;
      const bar = step / (n - (n - 1) * overlap + space);
      const vary = flag(g.el, "varyColors") === true && all.length === 1;
      for (const [k, s] of g.series.entries()) {
        for (const [i, v] of s.values.entries()) {
          if (v === undefined || i >= count) continue;
          const [from, to] = pile(v, i);
          const [a, b] = [at(scale, from), at(scale, to)];
          const rank = stacked || behind ? 0 : k;
          const offset = -(bar * (n - (n - 1) * overlap)) / 2 + rank * bar * (1 - overlap);
          const start = horizontal ? spot(i) - offset * (flipped ? -1 : 1) - (flipped ? 0 : bar) : spot(i) + (flipped ? -offset - bar : offset);
          const box: Box = horizontal ? { x: Math.min(a, b), y: start, w: Math.abs(b - a), h: bar } : { x: start, y: Math.min(a, b), w: bar, h: Math.abs(b - a) };
          const point = s.el.all("dPt").find((d) => d.at("idx")?.num("val") === i);
          const fill = await fillOf([point, s.el], vary ? i : s.index, box);
          const path = new Path().rect(box.x, box.y, box.w, box.h).segments;
          const line = await lineOf([point, s.el], null);
          if (deep) {
            const row = behind ? k : 0;
            const thick = 1 / (1 + Math.min(5, Math.max(0, (g.el.at("gapDepth")?.num("val") ?? 150) / 100)));
            const [z0, z1] = [(row + (1 - thick) / 2) / rows, (row + (1 + thick) / 2) / rows];
            const shape = val(s.el, "shape") ?? val(g.el, "shape") ?? "box";
            const kept = stacked && /cone|pyramid/.test(shape) ? "cylinder" : shape;
            if (fill) pieces.push({ row, at: horizontal ? -box.y * 1e4 + box.x : box.x * 1e4 - box.y, draw: () => block(box, z0, z1, fill, kept, v < 0 === scale.reversed, line) });
          } else {
            if (fill && box.w > 0 && box.h > 0) canvas.fill(path, m, v < 0 && flag(s.el, "invertIfNegative") && fill.kind === "solid" && fillElement(s.el.at("spPr"))?.name !== "solidFill" ? solid(WHITE) : fill, box);
            if (line) canvas.stroke(path, m, line);
          }
          const d = await dataLabel(g, s, i, v);
          if (d) {
            const pos = d.pos ?? (stacked ? "ctr" : "outEnd");
            const sign = v < 0 !== scale.reversed ? -1 : 1;
            const [x, y] = [box.x + box.w / 2, box.y + box.h / 2];
            const end = pos === "outEnd" ? b + 2 * sign * (horizontal ? 1 : -1) : pos === "inBase" ? a : b;
            const lean = pos === "outEnd" || pos === "inBase" ? (sign > 0 ? 0 : 1) : sign > 0 ? 1 : 0;
            labels.push(() => (pos === "ctr" ? put(d.l, x, y, 0.5, 0.5) : horizontal ? put(d.l, end, y, lean, 0.5) : put(d.l, x, end, 0.5, 1 - lean)));
          }
        }
      }
      continue;
    }
    for (const [k, s] of g.series.entries()) {
      const row = inRows ? k : 0;
      const [z0, z1] = [(row + 0.2) / rows, (row + 0.8) / rows];
      if (g.kind === "area") {
        const top: number[] = [];
        const bottom: number[] = [];
        for (let i = 0; i < count; i++) {
          const [from, to] = pile(s.values[i] ?? 0, i);
          top.push(spot(i), at(scale, to));
          bottom.unshift(spot(i), at(scale, from));
        }
        const p = new Path().polygon(...top, ...bottom);
        const fill = await fillOf([s.el], s.index, plot);
        const line = await lineOf([s.el], null);
        if (deep && fill) {
          pieces.push({ row, at: k, draw: () => {
            const [a, b] = [pushed(z0), pushed(z1)];
            for (let i = 0; i + 3 < top.length; i += 2) canvas.fill(new Path().polygon(top[i] + a[0], top[i + 1] + a[1], top[i] + b[0], top[i + 1] + b[1], top[i + 2] + b[0], top[i + 3] + b[1], top[i + 2] + a[0], top[i + 3] + a[1]).segments, m, shade(fill, 0.2), plot);
            const [x, y, low] = [top[top.length - 2], top[top.length - 1], bottom[1]];
            canvas.fill(new Path().polygon(x + a[0], y + a[1], x + b[0], y + b[1], x + b[0], low + b[1], x + a[0], low + a[1]).segments, m, shade(fill, -0.3), plot);
            canvas.fill(p.segments, chain(m, translate(...a)), fill, plot);
            if (line) canvas.stroke(p.segments, chain(m, translate(...a)), line);
          } });
          continue;
        }
        if (fill) canvas.fill(p.segments, m, fill, plot);
        if (line) canvas.stroke(p.segments, m, line);
        continue;
      }
      const places: ([number, number, number, number] | undefined)[] = s.values.map((v, i) => {
        if (v === undefined || (g.kind === "line" && i >= count)) return undefined;
        if (g.kind === "line") return [spot(i), at(scale, stacked ? pile(v, i)[1] : v), v, i];
        const x = s.xs.some((q) => q !== undefined) ? s.xs[i] : i + 1;
        return x === undefined ? undefined : [plot.x + plot.w * pin(along(xScale!, x)), at(scale, v), v, i];
      });
      if (g.el.name === "bubbleChart") {
        const biggest = Math.max(greatest(all.flatMap((q) => q.sizes.map((v) => v ?? 0))), 1e-9);
        const full = (Math.min(plot.w, plot.h) / 8) * ((g.el.at("bubbleScale")?.num("val") ?? 100) / 100);
        for (const p of places) {
          if (!p) continue;
          const r = full * Math.sqrt(Math.max(0, s.sizes[p[3]] ?? 0) / biggest);
          const b = { x: p[0] - r, y: p[1] - r, w: 2 * r, h: 2 * r };
          const fill = await fillOf([s.el], s.index, b);
          if (fill && r > 0) canvas.fill(new Path().ellipse(p[0], p[1], r, r).segments, m, fill, b);
        }
      } else if (deep) {
        // A 3D line is a ribbon, darker where it goes down.
        const fill = await fillOf([s.el], s.index, plot);
        if (fill) pieces.push({ row, at: k, draw: () => {
          const [a, b] = [pushed(z0), pushed(z1)];
          for (let i = 1; i < places.length; i++) {
            const [q, r] = [places[i - 1], places[i]];
            if (q && r) canvas.fill(new Path().polygon(q[0] + a[0], q[1] + a[1], q[0] + b[0], q[1] + b[1], r[0] + b[0], r[1] + b[1], r[0] + a[0], r[1] + a[1]).segments, m, shade(fill, r[1] > q[1] ? -0.2 : 0.1), plot);
          }
        } });
      } else if (g.el.name !== "stockChart" || fillElement(s.el.at("spPr", "ln"))) {
        const line = await seriesLine(s, g);
        const p = new Path();
        const smooth = flag(s.el, "smooth") ?? false;
        let run: [number, number][] = [];
        const flush = () => {
          if (run.length > 1) {
            p.move(...run[0]);
            for (let i = 1; i < run.length; i++) {
              if (!smooth || run.length < 3) p.line(...run[i]);
              else {
                const [a, b, c, d] = [run[Math.max(0, i - 2)], run[i - 1], run[i], run[Math.min(run.length - 1, i + 1)]];
                p.curve(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
              }
            }
          }
          run = [];
        };
        for (const q of places) {
          if (q) run.push([q[0], q[1]]);
          else if (val(chart, "dispBlanksAs") !== "span") flush();
        }
        flush();
        if (line && p.segments.length > 0) canvas.stroke(p.segments, m, line);
      }
      for (const q of places) {
        if (!q) continue;
        if (!deep) await marker(s, g, q[0], q[1]);
        const d = await dataLabel(g, s, q[3], q[2]);
        if (!d) continue;
        const pos = d.pos ?? "r";
        labels.push(() => put(d.l, q[0] + (pos === "r" ? 5 : pos === "l" ? -5 : 0), q[1] + (pos === "b" ? 5 : pos === "t" ? -5 : 0), pos === "r" ? 0 : pos === "l" ? 1 : 0.5, pos === "t" ? 1 : pos === "b" ? 0 : 0.5));
      }
    }
  }

  pieces.sort((a, b) => b.row - a.row || a.at - b.at);
  pieces.forEach((q) => q.draw());

  // Axis lines and labels over the plot.
  const axisLine = async (axis: El | undefined, p: Path) => {
    const line = shown(axis) ? await lineOf([axis], hair(mix(WHITE, ink, 0.5))) : null;
    if (line) canvas.stroke(p.segments, m, line);
  };
  const base = zero(main);
  await axisLine(categoryAxis, horizontal ? new Path().move(base, plot.y).line(base, plot.y + plot.h) : new Path().move(plot.x, base).line(plot.x + plot.w, base));
  const rim = (side: string) => (side === "l" ? plot.x : side === "r" ? plot.x + plot.w : side === "t" ? plot.y : plot.y + plot.h);
  const upright = (x: number) => new Path().move(x, plot.y).line(x, plot.y + plot.h);
  const level = (y: number) => new Path().move(plot.x, y).line(plot.x + plot.w, y);
  await axisLine(primary, horizontal ? level(rim(valueSide)) : upright(rim(valueSide)));
  for (const { v, l } of valueLabels) {
    if (horizontal) put(l, at(main, v), rim(valueSide) + (valueSide === "b" ? gap : -gap), 0.5, valueSide === "b" ? 0 : 1);
    else put(l, rim(valueSide) + (valueSide === "l" ? -gap : gap), at(main, v), valueSide === "l" ? 1 : 0, 0.5);
  }
  if (secondary) {
    await axisLine(secondary, horizontal ? level(plot.y) : upright(plot.x + plot.w));
    for (const { v, l } of secondLabels) {
      if (horizontal) put(l, at(scales.get(secondary)!, v), plot.y - gap, 0.5, 1);
      else put(l, plot.x + plot.w + gap, at(scales.get(secondary)!, v), 0, 0.5);
    }
  }
  for (const { v, l } of xLabels) put(l, plot.x + plot.w * along(xScale!, v), plot.y + plot.h + gap, 0.5, 0);
  // Names keep to the rim when bars go below zero only if asked to; near the axis otherwise.
  const low = val(categoryAxis, "tickLblPos") === "low";
  names.forEach((l, i) => {
    if (i % every !== 0) return;
    if (horizontal) put(l, (low ? rim(categorySide) : categorySide === "l" ? base : rim("r")) + (categorySide === "l" ? -gap : gap), spot(i), categorySide === "l" ? 1 : 0, 0.5);
    else {
      const y = categorySide === "t" ? rim("t") - gap : (low ? rim("b") : base) + gap;
      if (turned === 0) put(l, spot(i), y, 0.5, categorySide === "t" ? 1 : 0);
      else put(l, spot(i), y, turned < 0 ? 1 : 0, 0.5, turned);
    }
  });
  labels.forEach((f) => f());
  return true;
}
