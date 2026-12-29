import { decodeEntities, El, parseXml } from "../pptx/xml";

/** Rows and columns count from 0. */
export interface Range {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}
/** A piece of text with formatting of its own. */
export interface Run {
  text: string;
  /** `rPr`; the cell's own font when left out. */
  props?: El;
}
export type Value = number | boolean | string | { error: string } | { runs: Run[] };
export interface Cell {
  c: number;
  style: number;
  value?: Value;
}
export interface Row {
  /** In points; left out when the program works it out from the text. */
  height?: number;
  hidden: boolean;
  style?: number;
  cells: Cell[];
}
export interface Column {
  from: number;
  to: number;
  /** In characters. */
  width?: number;
  hidden: boolean;
  style?: number;
}
export interface SheetData {
  /** All the sheet says but its cells. */
  root: El;
  rows: Map<number, Row>;
  columns: Column[];
  merges: Range[];
  /** Formulas the file holds no result for. */
  uncalculated: number;
  /** The file is cut or garbled: some of the sheet may be missing. */
  damaged: boolean;
}

export const MAX_ROW = 1_048_575;
export const MAX_COLUMN = 16_383;

/** "AB12", "$A:$C", "3:4" and "A1:B2" as ranges. */
export function readRange(ref: string): Range | undefined {
  const [a, b = a] = ref.replace(/\$/g, "").trim().split(":").map((p) => /^([A-Za-z]{0,3})(\d{0,7})$/.exec(p));
  if (!a || !b || (!a[1] && !a[2])) return undefined;
  const column = (s: string) => Array.from(s.toUpperCase()).reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const [ca, cb] = [a[1] ? column(a[1]) : 0, b[1] ? column(b[1]) : MAX_COLUMN];
  const [ra, rb] = [a[2] ? Number(a[2]) - 1 : 0, b[2] ? Number(b[2]) - 1 : MAX_ROW];
  if (Math.min(ca, cb, ra, rb) < 0) return undefined;
  return { r1: Math.min(ra, rb), c1: Math.min(ca, cb), r2: Math.min(MAX_ROW, Math.max(ra, rb)), c2: Math.min(MAX_COLUMN, Math.max(ca, cb)) };
}
export const readRanges = (refs: string | undefined): Range[] => (refs ?? "").split(/\s+/).flatMap((r) => (r && readRange(r)) || []);
export const inside = (g: Range, r: number, c: number): boolean => r >= g.r1 && r <= g.r2 && c >= g.c1 && c <= g.c2;

/** Characters XML cannot hold are written `_x000D_`. */
const unescape = (s: string) => (s.includes("_x") ? s.replace(/_x([0-9A-Fa-f]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))) : s);
/** The most a cell can hold. */
const MAX_TEXT = 32_767;
const clean = (s: string) => unescape(s.slice(0, MAX_TEXT * 2)).replace(/\r\n?/g, "\n").slice(0, MAX_TEXT);

/** A string item: plain text, or runs with their formatting. */
function readText(xml: string): string | { runs: Run[] } {
  if (!/<(?:\w+:)?(?:r|rPh)[\s>]/.test(xml)) return clean(Array.from(xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([^<]*)</g), (m) => decodeEntities(m[1])).join(""));
  const el = parseXml(`<si>${xml}</si>`);
  const runs = el.kids.flatMap((k): Run[] => (k.name === "r" ? [{ text: clean(k.at("t")?.text ?? ""), props: k.at("rPr") }] : k.name === "t" ? [{ text: clean(k.text) }] : []));
  return runs.some((r) => r.props) ? { runs } : runs.map((r) => r.text).join("");
}

/** The strings cells share, read one by one: a large file has millions. */
export class Strings {
  private readonly items: string[] = [];
  private readonly known = new Map<number, string | { runs: Run[] }>();
  constructor(xml: string | undefined) {
    if (!xml) return;
    const open = /<(\w+:)?si(?:\s[^>]*)?(\/?)>/g;
    for (let m = open.exec(xml); m; m = open.exec(xml)) {
      if (m[2]) {
        this.items.push("");
        continue;
      }
      const end = xml.indexOf(`</${m[1] ?? ""}si>`, open.lastIndex);
      if (end < 0) break;
      this.items.push(xml.slice(open.lastIndex, end));
      open.lastIndex = end;
    }
  }
  get(i: number): string | { runs: Run[] } | undefined {
    if (this.items[i] === undefined) return undefined;
    let v = this.known.get(i);
    if (v === undefined) this.known.set(i, (v = readText(this.items[i])));
    return v;
  }
}

const attribute = (tag: string, name: string): string | undefined => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag)?.slice(1).find((v) => v !== undefined);
const ATTRIBUTES = { r: /(?:^|\s)r\s*=\s*["']([^"']*)/, s: /(?:^|\s)s\s*=\s*["']([^"']*)/, t: /(?:^|\s)t\s*=\s*["']([^"']*)/ };
const isTrue = (v: string | undefined) => v === "1" || v === "true";

/** Days since 1900 of an ISO date, which a few programs write in cells. */
function serial(iso: string): number | undefined {
  const t = Date.parse(/T/.test(iso) ? (/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`) : `${iso}T00:00:00Z`);
  return Number.isNaN(t) ? undefined : t / 86_400_000 + 25_569;
}

/**
 * Reads a worksheet. The cells are scanned straight from the text: a tree of them all would take
 * more memory than the sheet deserves.
 */
export function readSheet(xml: string, strings: Strings): SheetData {
  const open = /<(\w+:)?sheetData(?:\s[^>]*)?(\/?)>/.exec(xml);
  let [head, data] = [xml, ""];
  if (open && !open[2]) {
    const from = open.index + open[0].length;
    const close = xml.lastIndexOf(`</${open[1] ?? ""}sheetData>`);
    const to = close < from ? xml.length : close;
    data = xml.slice(from, to);
    head = xml.slice(0, from) + xml.slice(to);
  }
  let root: El;
  let damaged = false;
  try {
    root = parseXml(head);
  } catch (e) {
    if (!open) throw e;
    // The cells are often sound when what follows them is not.
    root = parseXml(`${xml.slice(0, open.index)}</${/<(\w+:)?worksheet[\s>]/.exec(xml)?.[1] ?? ""}worksheet>`);
    damaged = true;
  }
  const rows = new Map<number, Row>();
  let uncalculated = 0;
  let row: Row | undefined;
  let r = -1;
  let c = -1;
  const tags = /<(\w+:)?(row|c)((?:\s[^>]*?)?)(\/?)>/g;
  for (let m = tags.exec(data); m; m = tags.exec(data)) {
    const [, prefix = "", name, attrs, closed] = m;
    if (name === "row") {
      r = Number(ATTRIBUTES.r.exec(attrs)?.[1] ?? r + 2) - 1;
      c = -1;
      const height = attribute(attrs, "ht");
      const style = isTrue(attribute(attrs, "customFormat")) ? Number(ATTRIBUTES.s.exec(attrs)?.[1]) : NaN;
      row = { hidden: isTrue(attribute(attrs, "hidden")), cells: [], ...(height !== undefined && Number(height) >= 0 ? { height: Math.min(409.5, Number(height)) } : {}), ...(style >= 0 ? { style } : {}) };
      if (r >= 0 && r <= MAX_ROW) rows.set(r, row);
      continue;
    }
    const ref = ATTRIBUTES.r.exec(attrs)?.[1];
    c = (ref ? readRange(ref)?.c1 : undefined) ?? c + 1;
    const cell: Cell = { c, style: Number(ATTRIBUTES.s.exec(attrs)?.[1] ?? 0) || 0 };
    if (!closed) {
      const end = data.indexOf(`</${prefix}c>`, tags.lastIndex);
      if (end < 0) {
        damaged = true;
        break;
      }
      const body = data.slice(tags.lastIndex, end);
      tags.lastIndex = end;
      const type = ATTRIBUTES.t.exec(attrs)?.[1] ?? "n";
      const v = /<(?:\w+:)?v(?:\s[^>]*)?>([^<]*)</.exec(body)?.[1];
      if (type === "inlineStr") {
        const is = /<(?:\w+:)?is(?:\s[^>]*)?>([^]*)<\/(?:\w+:)?is>/.exec(body)?.[1];
        if (is) cell.value = readText(is);
      } else if (v !== undefined && (v !== "" || type === "str")) {
        const text = decodeEntities(v);
        if (type === "s") cell.value = strings.get(Number(text));
        else if (type === "str") cell.value = clean(text);
        else if (type === "b") cell.value = isTrue(text.trim());
        else if (type === "e") cell.value = { error: text };
        else if (type === "d") cell.value = serial(text) ?? text;
        else if (Number.isFinite(Number(text))) cell.value = Number(text);
        else cell.value = text;
      } else if (/<(?:\w+:)?f[\s/>]/.test(body)) uncalculated++;
      if (cell.value === "") delete cell.value;
    }
    if (row && c >= 0 && c <= MAX_COLUMN) row.cells.push(cell);
  }
  for (const { cells } of rows.values()) if (cells.some((x, i) => i > 0 && x.c <= cells[i - 1].c)) cells.sort((a, b) => a.c - b.c);
  return {
    root, rows, uncalculated, damaged,
    columns: (root.at("cols")?.all("col") ?? []).map((k) => ({ from: (k.num("min") ?? 1) - 1, to: Math.min(MAX_COLUMN, (k.num("max") ?? 1) - 1), width: k.num("width"), hidden: k.bool("hidden") ?? false, style: k.num("style") })),
    merges: (root.at("mergeCells")?.all("mergeCell") ?? []).flatMap((k) => readRange(k.str("ref") ?? "") ?? []),
  };
}

/** What a value reads as, without formatting. */
export const plainText = (v: Value | undefined): string => (v === undefined ? "" : typeof v === "object" ? ("runs" in v ? v.runs.map((q) => q.text).join("") : v.error) : String(v));

/** "A" for 0, "AA" for 26. */
export function columnName(c: number): string {
  let out = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}
