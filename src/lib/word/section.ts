import type { El } from "../pptx/xml";
import { attr, flag, readSides, twips, type Sides } from "./props";
import type { Theme } from "../pptx/theme";

export interface Column {
  /** From the left margin. */
  x: number;
  w: number;
}

/** Page set-up of a section, in points. */
export interface Setup {
  width: number;
  height: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
  /** A negative margin of the file: the header does not push the text down. */
  fixedTop: boolean;
  fixedBottom: boolean;
  header: number;
  footer: number;
  columns: Column[];
  rule: boolean;
  start: "nextPage" | "continuous" | "evenPage" | "oddPage" | "nextColumn";
  pitch: number;
  number: { start?: number; format?: string };
  align: string;
  title: boolean;
  borders?: { sides: Sides; fromText: boolean; pages: string };
  lines?: { every: number; start: number; distance: number; restart: string };
}

const STARTS = ["nextPage", "continuous", "evenPage", "oddPage", "nextColumn"] as const;

export function readSetup(el: El | undefined, theme: Theme): Setup {
  const [size, mar, cols, grid] = [el?.at("pgSz"), el?.at("pgMar"), el?.at("cols"), el?.at("docGrid")];
  const side = (n: string, fallback: number) => Math.min(14_400, Math.max(10, twips(size, n) || fallback));
  const [width, height] = [side("w", 612), side("h", 792)];
  const margin = (n: string, fallback: number) => twips(mar, n) ?? fallback;
  const gutter = Math.max(0, margin("gutter", 0));
  let [left, right] = [Math.max(0, margin("left", 72)) + gutter, Math.max(0, margin("right", 72))];
  // Margins that leave no room for text are those of a damaged file.
  if (left + right > width - 20) [left, right] = [width * 0.1, width * 0.1];
  let [top, bottom] = [margin("top", 72), margin("bottom", 72)];
  const [fixedTop, fixedBottom] = [top < 0, bottom < 0];
  [top, bottom] = [Math.abs(top), Math.abs(bottom)];
  if (top + bottom > height - 20) [top, bottom] = [height * 0.1, height * 0.1];
  const room = width - left - right;

  const count = Math.min(45, Math.max(1, Number(attr(cols, "num")) || 1));
  const own = cols && !/^(1|true|on)$/.test(attr(cols, "equalWidth") ?? "1") ? cols.all("col") : [];
  const columns: Column[] = [];
  let x = 0;
  if (own.length > 0)
    for (const c of own) {
      const w = Math.max(5, twips(c, "w") ?? room / own.length);
      columns.push({ x, w });
      x += w + (twips(c, "space") ?? 0);
    }
  else {
    const space = twips(cols, "space") ?? 36;
    const w = Math.max(5, (room - space * (count - 1)) / count);
    for (let i = 0; i < count; i++) columns.push({ x: i * (w + space), w });
  }
  const type = attr(el?.at("type"));
  const kind = attr(grid, "type");
  const num = el?.at("pgNumType");
  const start = attr(num, "start");
  const pg = el?.at("pgBorders");
  const ln = el?.at("lnNumType");
  const every = Number(attr(ln, "countBy")) || 0;
  return {
    width, height, top, right, bottom, left, fixedTop, fixedBottom, columns,
    header: Math.max(0, margin("header", 36)), footer: Math.max(0, margin("footer", 36)),
    rule: /^(1|true|on)$/.test(attr(cols, "sep") ?? ""),
    start: STARTS.find((s) => s === type) ?? "nextPage",
    pitch: kind === "lines" || kind === "linesAndChars" || kind === "snapToChars" ? Math.max(0, twips(grid, "linePitch") ?? 0) : 0,
    number: { start: start === undefined ? undefined : Number(start) || 0, format: attr(num, "fmt") },
    align: attr(el?.at("vAlign")) ?? "top",
    title: flag(el?.at("titlePg")) ?? false,
    ...(pg ? { borders: { sides: readSides(pg, theme) ?? {}, fromText: attr(pg, "offsetFrom") !== "page", pages: attr(pg, "display") ?? "allPages" } } : {}),
    ...(every > 0 ? { lines: { every, start: Number(attr(ln, "start") ?? 0) || 0, distance: twips(ln, "distance") ?? 18, restart: attr(ln, "restart") ?? "newPage" } } : {}),
  };
}
