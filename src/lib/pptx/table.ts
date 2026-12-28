import type { Box, Canvas, Paint, Stroke } from "./canvas";
import { readColour, type Colour } from "./colour";
import { multiply, rotate, translate, type Matrix } from "./matrix";
import { fillElement, readFill, readLine, styleFill, type PaintContext } from "./paint";
import { Path } from "./path";
import { TextBody, type TextBase, type TextContext } from "./text";
import { parseXml, type El } from "./xml";

const EMU = 12_700;

const border = (names: string[], colour: string, width = 12700) => names.map((n) => `<${n}><ln w="${width}"><solidFill><schemeClr val="${colour}"/></solidFill></ln></${n}>`).join("");
const ALL = ["left", "right", "top", "bottom", "insideH", "insideV"];
/** The built-in styles a file may name without describing them. */
const BUILT_IN: Record<string, string> = {
  // Medium Style 2, Accent 1: what new tables get.
  "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}": `<tblStyle><wholeTbl><tcTxStyle><fontRef idx="minor"/><schemeClr val="dk1"/></tcTxStyle><tcStyle><tcBdr>${border(ALL, "lt1")}</tcBdr><fill><solidFill><schemeClr val="accent1"><tint val="20000"/></schemeClr></solidFill></fill></tcStyle></wholeTbl>${["band1H", "band1V"].map((b) => `<${b}><tcStyle><fill><solidFill><schemeClr val="accent1"><tint val="40000"/></schemeClr></solidFill></fill></tcStyle></${b}>`).join("")}${["lastCol", "firstCol", "lastRow", "firstRow"].map((b) => `<${b}><tcTxStyle b="on"><schemeClr val="lt1"/></tcTxStyle><tcStyle><tcBdr>${b === "firstRow" ? border(["bottom"], "lt1", 38100) : b === "lastRow" ? border(["top"], "lt1", 38100) : ""}</tcBdr><fill><solidFill><schemeClr val="accent1"/></solidFill></fill></tcStyle></${b}>`).join("")}</tblStyle>`,
  // No Style, Table Grid.
  "{5940675A-B579-460E-94D1-54222C63F5DA}": `<tblStyle><wholeTbl><tcTxStyle><schemeClr val="tx1"/></tcTxStyle><tcStyle><tcBdr>${border(ALL, "tx1")}</tcBdr></tcStyle></wholeTbl></tblStyle>`,
};

interface Cell {
  tc: El;
  row: number;
  col: number;
  rows: number;
  cols: number;
  parts: El[];
  text?: TextBody;
  fill?: Paint | null;
  margins: [number, number, number, number];
  height: number;
  vertical: boolean;
}

/** Style parts that cover a cell, the most specific first. */
function partsOf(style: El | undefined, flags: (n: string) => boolean, row: number, col: number, rows: number, cols: number): El[] {
  const names: string[] = [];
  const [first, last, left, right] = [flags("firstRow") && row === 0, flags("lastRow") && row === rows - 1, flags("firstCol") && col === 0, flags("lastCol") && col === cols - 1];
  if (first && left) names.push("nwCell");
  if (first && right) names.push("neCell");
  if (last && left) names.push("swCell");
  if (last && right) names.push("seCell");
  if (first) names.push("firstRow");
  if (last) names.push("lastRow");
  if (left) names.push("firstCol");
  if (right) names.push("lastCol");
  if (flags("bandRow") && !first && !last) names.push((row - (flags("firstRow") ? 1 : 0)) % 2 === 0 ? "band1H" : "band2H");
  if (flags("bandCol") && !left && !right) names.push((col - (flags("firstCol") ? 1 : 0)) % 2 === 0 ? "band1V" : "band2V");
  names.push("wholeTbl");
  return names.flatMap((n) => style?.at(n) ?? []);
}

/** Draws a table with its top left corner at the origin of `m`. */
export async function drawTable(canvas: Canvas, tbl: El, styles: El | undefined, m: Matrix, height: number, paint: PaintContext, text: (base: TextBase) => TextContext): Promise<void> {
  const widths = (tbl.at("tblGrid")?.all("gridCol") ?? []).map((c) => Math.max(0, c.num("w") ?? 0) / EMU);
  const trs = tbl.all("tr");
  if (widths.length === 0 || trs.length === 0) return;
  const tblPr = tbl.at("tblPr");
  const flags = (n: string) => tblPr?.bool(n) ?? false;
  const id = tblPr?.at("tableStyleId")?.text.trim() ?? "";
  const known = Object.prototype.hasOwnProperty.call(BUILT_IN, id) ? BUILT_IN[id] : undefined;
  const style = styles?.all("tblStyle").find((s) => s.str("styleId") === id) ?? (known ? parseXml(known) : undefined);
  const sum = (list: number[], from: number, n: number) => list.slice(from, from + n).reduce((a, b) => a + b, 0);

  const heights = trs.map((tr) => Math.max(0, tr.num("h") ?? 0) / EMU);
  const cells: Cell[] = [];
  const taken = new Uint8Array(widths.length * trs.length);
  for (const [row, tr] of trs.entries()) {
    let col = 0;
    for (const tc of tr.all("tc")) {
      const at = col++;
      if (at >= widths.length) break;
      if (tc.bool("hMerge") || tc.bool("vMerge") || taken[row * widths.length + at]) continue;
      const cols = Math.min(Math.max(1, tc.num("gridSpan") ?? 1), widths.length - at);
      const rows = Math.min(Math.max(1, tc.num("rowSpan") ?? 1), trs.length - row);
      for (let i = row; i < row + rows; i++) taken.fill(1, i * widths.length + at, i * widths.length + at + cols);
      const parts = partsOf(style, flags, row, at, trs.length, widths.length);
      const tcPr = tc.at("tcPr");
      const margin = (n: string, fallback: number) => (tcPr?.num(n) ?? fallback) / EMU;
      const cell: Cell = { tc, row, col: at, rows, cols, parts, margins: [margin("marL", 91_440), margin("marT", 45_720), margin("marR", 91_440), margin("marB", 45_720)], height: 0, vertical: /^vert/.test(tcPr?.str("vert") ?? "") };

      const styled = parts.map((p) => p.at("tcTxStyle")).filter((s): s is El => s !== undefined);
      const say = <T>(get: (e: El) => T | undefined): T | undefined => {
        for (const s of styled) {
          const v = get(s);
          if (v !== undefined) return v;
        }
        return undefined;
      };
      const onOff = (n: string) => (e: El) => (e.str(n) === undefined || e.str(n) === "def" ? undefined : e.bool(n));
      const colour: Colour | undefined = say((s) => readColour(s, paint) ?? readColour(s.at("fontRef"), paint));
      const base: TextBase = { colour, bold: say(onOff("b")), italic: say(onOff("i")) };
      const body = tc.at("txBody");
      const [l, t, r, b] = cell.margins;
      if (body) {
        cell.text = await TextBody.read(body, text(base));
        if (!cell.vertical) cell.height = cell.text.flow(canvas, Math.max(1, sum(widths, at, cols) - l - r)).height + t + b;
      }
      const own = fillElement(tcPr);
      const [w, h] = [sum(widths, at, cols), sum(heights, row, rows)];
      if (own) cell.fill = await readFill(own, paint, { w, h });
      else
        for (const p of parts) {
          const s = p.at("tcStyle");
          const direct = fillElement(s?.at("fill"));
          const ref = s?.at("fillRef");
          const fill = direct ? await readFill(direct, paint, { w, h }) : ref ? await readFill(styleFill(ref, paint.theme), { ...paint, placeholder: readColour(ref, paint) }, { w, h }) : undefined;
          if (fill !== undefined) {
            cell.fill = fill;
            break;
          }
        }
      cells.push(cell);
    }
  }

  // Rows grow to their text; a cell over several rows stretches the last one.
  for (const c of cells) if (c.rows === 1) heights[c.row] = Math.max(heights[c.row], c.height);
  for (const c of cells) if (c.rows > 1) heights[c.row + c.rows - 1] += Math.max(0, c.height - sum(heights, c.row, c.rows));
  // The frame may be taller than its rows say.
  const total = sum(heights, 0, heights.length);
  if (total === 0) heights.fill(height / heights.length);

  const edgesOf = (list: number[]) => list.reduce<number[]>((out, v) => (out.push(out[out.length - 1] + v), out), [0]);
  const [xs, ys] = [edgesOf(widths), edgesOf(heights)];
  const boxOf = (c: Cell): Box => ({ x: xs[c.col], y: ys[c.row], w: xs[c.col + c.cols] - xs[c.col], h: ys[c.row + c.rows] - ys[c.row] });
  const back = tbl.at("tblPr");
  const whole: Box = { x: 0, y: 0, w: xs[widths.length], h: ys[heights.length] };
  const under = await readFill(fillElement(back) ?? fillElement(style?.at("tblBg", "fill")), paint, whole);
  if (under) canvas.fill(new Path().rect(whole.x, whole.y, whole.w, whole.h).segments, m, under, whole);
  for (const c of cells) {
    const b = boxOf(c);
    if (c.fill) canvas.fill(new Path().rect(b.x, b.y, b.w, b.h).segments, m, c.fill, b);
  }

  // One border per edge: the cell's own line wins over its neighbour's style.
  const edges = new Map<string, { line: Stroke | null; own: boolean; path: Path }>();
  for (const c of cells) {
    const b = boxOf(c);
    const tcPr = c.tc.at("tcPr");
    const sides = [
      ["lnL", "left", "insideV", c.col === 0, `v${c.col}`, c.row, c.rows],
      ["lnR", "right", "insideV", c.col + c.cols === widths.length, `v${c.col + c.cols}`, c.row, c.rows],
      ["lnT", "top", "insideH", c.row === 0, `h${c.row}`, c.col, c.cols],
      ["lnB", "bottom", "insideH", c.row + c.rows === trs.length, `h${c.row + c.rows}`, c.col, c.cols],
    ] as const;
    for (const [tag, outer, inner, edge, key, from, count] of sides) {
      const direct = tcPr?.at(tag);
      const own = direct !== undefined && fillElement(direct) !== undefined;
      let line: Stroke | null = null;
      if (own) line = await readLine([direct], paint);
      else
        for (const p of c.parts) {
          // A part's own rim uses its outer borders, except the whole table's, whose rim is the table's.
          const band = p.name !== "wholeTbl";
          const bdr = p.at("tcStyle", "tcBdr");
          const el = (band && (p.name.endsWith("Row") || p.name.endsWith("H") ? inner === "insideH" : inner === "insideV") ? bdr?.at(outer) : undefined) ?? (edge ? bdr?.at(outer) : bdr?.at(inner));
          if (!el) continue;
          const ref = el.at("lnRef");
          const themed = ref ? paint.theme.styles?.at("lnStyleLst")?.kids[(ref.num("idx") ?? 0) - 1] : undefined;
          line = await readLine([el.at("ln") ?? themed], paint, ref && readColour(ref, paint));
          break;
        }
      for (let i = from; i < from + count; i++) {
        const k = `${key}/${i}`;
        const before = edges.get(k);
        if (before && (before.own || !own) && (before.line || !line)) continue;
        const path = key[0] === "v"
          ? new Path().move(tag === "lnL" ? b.x : b.x + b.w, ys[i]).line(tag === "lnL" ? b.x : b.x + b.w, ys[i + 1])
          : new Path().move(xs[i], tag === "lnT" ? b.y : b.y + b.h).line(xs[i + 1], tag === "lnT" ? b.y : b.y + b.h);
        edges.set(k, { line, own, path });
      }
    }
  }
  for (const { line, path } of edges.values()) if (line) canvas.stroke(path.segments, m, { ...line, cap: line.dash ? line.cap : 2 });

  for (const c of cells) {
    if (!c.text || c.text.blank) continue;
    const b = boxOf(c);
    const [l, t, r, bottom] = c.margins;
    let [w, h] = [Math.max(1, b.w - l - r), b.h - t - bottom];
    let place = multiply(m, translate(b.x + l, b.y + t));
    if (c.vertical) {
      place = c.tc.at("tcPr")?.str("vert") === "vert270" ? multiply(multiply(place, translate(0, h)), rotate(-90)) : multiply(multiply(place, translate(w, 0)), rotate(90));
      [w, h] = [h, w];
    }
    const flow = c.text.flow(canvas, w);
    const anchor = c.tc.at("tcPr")?.str("anchor");
    const y = anchor === "ctr" ? (h - flow.height) / 2 : anchor === "b" ? h - flow.height : 0;
    c.text.draw(canvas, flow, multiply(place, translate(0, Math.max(0, y))));
  }
}
