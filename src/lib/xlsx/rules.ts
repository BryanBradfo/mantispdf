import type { Segment } from "../docx/graphics";
import { anchor, cluster, inside, type Table, type TableCell } from "../docx/tables";
import type { TextPiece } from "../markdown/types";
import { CAPTION } from "./grid";

/**
 * Tables bounded by horizontal rules only (LaTeX booktabs, report tables), for the Excel export. Like
 * the Word export's finder, columns come from the gaps the text leaves and rows from its baselines;
 * on top of it:
 * - rules of one width (3 pt) are cut into tables where a caption ("Table 5.") sits between two of
 *   them, where they lie more than 60 % of the page apart, and after a heavy closing rule (booktabs:
 *   when the rules differ in weight, a heavy rule that is not the first ends the table), so a tall
 *   table is kept whole and two tables of the same width stay apart;
 * - a group where more than a fifth of the bands between two rules hold no text is the gridlines of
 *   a chart, not a table;
 * - the column gaps are read from the body (under the second rule) when there is one, and from its
 *   lines of several pieces, so a header cell over several columns or a section row across the table
 *   does not close them; such text goes to the column of its middle, or, alone on its line and
 *   across a gap, into one cell merged over the columns it covers.
 */

/** Two rules of a family differ by at least this (pt) when the family has heavy and light rules. */
const WEIGHT_STEP = 0.15;
/** Lines with text in two cells or more: at least this share of the lines (wrapped cells fill one). */
const FILLED_SHARE = 0.4;
/** A column gap is 1 em wide, or down to this (x font size) when every row uses it (see `readOpen`). */
const COLUMN_GAP = 0.7;

function readOpen(group: Segment[], pieces: TextPiece[]): Table | null {
  // Gridlines of a chart: most rules have no text between them and the next (in a table, every
  // band between two rules holds a row, a double rule aside).
  const bands = group.slice(1).map((s, i) => [group[i].at, s.at] as const);
  const empty = bands.filter(([y0, y1]) => y1 - y0 > 3 && !pieces.some((p) => anchor(p)[1] > y0 && anchor(p)[1] < y1 && p.x < group[0].to && p.x + p.width > group[0].from));
  if (empty.length > 0.2 * bands.length) return null;
  const a = group[0];
  const rect = { x0: Math.min(...group.map((s) => s.from)), x1: Math.max(...group.map((s) => s.to)), y0: a.at, y1: group[group.length - 1].at };
  const inRegion = pieces.filter((p) => inside(rect, anchor(p)));
  if (inRegion.length < 4) return null;
  const size = inRegion.reduce((s, p) => s + p.size, 0) / inRegion.length;
  const rowYs = cluster(
    inRegion.map((p) => p.y),
    0.5 * size,
  );
  const body = group.length >= 3 ? inRegion.filter((p) => anchor(p)[1] > group[1].at) : [];
  const source = cluster(
    body.map((p) => p.y),
    0.5 * size,
  ).length >= 2
    ? body
    : inRegion;
  // A line of one piece of text (a section row centred over the table, a wrapped line) does not
  // close a column gap, when two lines or more have several.
  const lines = cluster(
    source.map((p) => p.y),
    0.5 * size,
  );
  const lineOf = (p: TextPiece) => lines.reduce((best, y, i) => (Math.abs(p.y - y) < Math.abs(p.y - lines[best]) ? i : best), 0);
  const chunks = (i: number) => {
    const xs = source.filter((p) => lineOf(p) === i).sort((a, b) => a.x - b.x);
    let n = 0;
    let end = -Infinity;
    for (const p of xs) {
      if (p.x - end >= 1.0 * size) n++;
      end = Math.max(end, p.x + p.width);
    }
    return n;
  };
  const multi = new Set(lines.map((_, i) => i).filter((i) => chunks(i) >= 2));
  const gapSource = multi.size >= 2 ? source.filter((p) => multi.has(lineOf(p))) : source;
  const covered = gapSource.map((p) => [p.x, p.x + p.width] as [number, number]).sort((x, y) => x[0] - y[0]);
  const gaps: number[] = [];
  let end = covered[0][1];
  // A narrower gap (from 0.7 em) counts only when 3 lines or more have several pieces and 70 % of
  // them hold text right at both of its sides: a column boundary every row uses, not the wide word
  // spaces of a justified cell.
  const usedBy = (lo: number, hi: number) => {
    const lineIds = [...multi];
    const at = (i: number) =>
      gapSource.some((p) => lineOf(p) === i && p.x + p.width <= lo + 0.5 && p.x + p.width >= lo - 3 * size) &&
      gapSource.some((p) => lineOf(p) === i && p.x >= hi - 0.5 && p.x <= hi + 3 * size);
    return lineIds.length >= 3 && lineIds.filter(at).length >= 0.7 * lineIds.length;
  };
  for (const [s, e] of covered.slice(1)) {
    if (s - end >= 1.0 * size || (s - end >= COLUMN_GAP * size && usedBy(end, s))) gaps.push((s + end) / 2);
    end = Math.max(end, e);
  }
  if (rowYs.length < 2 || gaps.length < 1) return null;
  const left = Math.min(rect.x0, ...inRegion.map((p) => p.x));
  const right = Math.max(rect.x1, ...inRegion.map((p) => p.x + p.width));
  const cols = [left, ...gaps, right];
  const rowOf = (p: TextPiece) => rowYs.reduce((best, y, i) => (Math.abs(p.y - y) < Math.abs(p.y - rowYs[best]) ? i : best), 0);
  const colOf = (p: TextPiece) => Math.max(0, cols.findIndex((x) => x > anchor(p)[0]) - 1);
  const cells: TableCell[] = [];
  for (let r = 0; r < rowYs.length; r++) {
    const mine = inRegion.filter((p) => rowOf(p) === r).sort((x, y) => x.x - y.x);
    // One run of text across a column gap (a section row centred over the table): one merged cell.
    const oneRun = mine.length > 0 && mine.every((p, i) => !i || p.x - Math.max(...mine.slice(0, i).map((q) => q.x + q.width)) < 1.0 * size);
    const from = oneRun ? Math.max(0, cols.findIndex((x) => x > mine[0].x) - 1) : 0;
    const to = oneRun ? Math.max(0, cols.findIndex((x) => x >= Math.max(...mine.map((p) => p.x + p.width))) - 1) : 0;
    for (let c = 0; c + 1 < cols.length; c++) {
      if (oneRun && to > from && c >= from && c <= to) {
        if (c === from) cells.push({ row: r, col: c, span: to - from + 1, pieces: mine });
        continue;
      }
      cells.push({ row: r, col: c, span: 1, pieces: mine.filter((p) => colOf(p) === c) });
    }
  }
  const filledRows = rowYs.filter((_, r) => cells.filter((c) => c.row === r && c.pieces.length).length >= 2).length;
  if (filledRows < Math.max(2, FILLED_SHARE * rowYs.length)) return null;
  return { ...rect, x0: left, x1: right, cols, rows: rowYs.length, cells, ruled: false };
}

/** The Excel export's finder of tables with horizontal rules only (see above). */
export function findRuleTables(h: Segment[], pieces: TextPiece[], pageHeight: number): Table[] {
  const words = pieces.filter((p) => p.str.trim());
  const families: Segment[][] = [];
  for (const s of [...h].sort((x, y) => x.at - y.at)) {
    const f = families.find((g) => Math.abs(g[0].from - s.from) <= 3 && Math.abs(g[0].to - s.to) <= 3);
    if (f) f.push(s);
    else families.push([s]);
  }
  const tables: Table[] = [];
  for (const family of families) {
    const weights = family.map((s) => s.width);
    const heaviest = Math.max(...weights);
    const heavy = (s: Segment) => heaviest - Math.min(...weights) >= WEIGHT_STEP && s.width >= heaviest - WEIGHT_STEP / 3;
    let group: Segment[] = [];
    const flush = () => {
      if (group.length >= 2) {
        const t = readOpen(group, words);
        if (t) tables.push(t);
      }
      group = [];
    };
    for (const s of family) {
      const prev = group[group.length - 1];
      if (prev) {
        // The first text of each line between the two rules: a caption there separates two tables.
        const between = words.filter((p) => anchor(p)[1] > prev.at && anchor(p)[1] < s.at && p.x + p.width > prev.from - 20 && p.x < prev.to);
        const firsts = between.filter((p) => !between.some((q) => Math.abs(q.y - p.y) < 0.5 * p.size && q.x < p.x));
        const caption = firsts.some((p) => CAPTION.test(p.str.trim()));
        if (s.at - prev.at > 0.6 * pageHeight || caption || (group.length >= 2 && heavy(prev))) flush();
      }
      group.push(s);
    }
    flush();
  }
  return tables;
}
