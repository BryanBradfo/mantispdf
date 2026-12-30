import { Canvas } from "../pptx/canvas";
import { hex } from "../pptx/colour";
import type { PptxTools } from "../pptx/convert";
import { FontBook } from "../pptx/fonts";
import { IDENTITY, translate } from "../pptx/matrix";
import { FontLoadError, OfficeError, OfficePackage } from "../pptx/package";
import { Pictures, SlideRenderer, type Deck, type Host } from "../pptx/render";
import { Theme } from "../pptx/theme";
import { El } from "../pptx/xml";
import { SheetDrawer, type Floating, type Target } from "./draw";
import { formatValue, Locale } from "./format";
import { Grid } from "./grid";
import { namedRanges, Paper, readSetup, readTitles, type Page, type Setup } from "./paper";
import { plainText, readRange, readSheet, Strings, type Range, type SheetData } from "./sheet";
import { readSparklines } from "./sparklines";
import { Styles, type Font } from "./styles";
import { Typesetter, type Piece } from "./text";

const EMU = 12_700;
const MAX_PAGES = 5000;
/** Points of a series read from the cells. */
const MAX_CHART = 20_000;
/** Pages to look through for what shows, most of them blank when a cell stands far from the others. */
const MAX_LOOKED_AT = 100_000;

export interface ExcelOptions {
  /** Keep the columns of a wide sheet together, smaller, unless the file sets its scale. */
  together: boolean;
  /** Name of the file, for headers that show it. */
  name: string;
  /** Language numbers and dates are written in. */
  locale: string;
}

export interface ExcelReport {
  pages: number;
  /** Width over height of each page. */
  ratios: number[];
  sheets: number;
  /** Hidden sheets left out. */
  hidden: number;
  /** Sheets whose columns were shrunk to stay together. */
  shrunk: number;
  /** Sheets whose columns go on over several pages. */
  split: number;
  /** Sheets the file holds only in part, or not at all. */
  damaged: number;
  /** Formulas without a saved result. */
  uncalculated: number;
  /** Numbers shown as ### because their column is too narrow. */
  narrow: number;
  /** Conditional formats that could not be worked out. */
  rules: number;
  pictures: number;
  shapes: number;
  fonts: string[];
  missing: string[];
}

interface Sheet {
  name: string;
  setup: Setup;
  pages: Page[];
  grid?: Grid;
  drawer?: SheetDrawer;
  /** A sheet that is one chart. */
  chart?: (setup: Setup) => Promise<void>;
  root: El;
  /** The first of its pages in the PDF. */
  first: number;
}

const decode = (bytes: Uint8Array) => new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8").decode(bytes);

export async function xlsxToPdf(data: Uint8Array, options: ExcelOptions, tools: PptxTools): Promise<{ pdf: Uint8Array; report: ExcelReport }> {
  const pkg = new OfficePackage(data, (name) => name === "a14");
  const main = pkg.relOfType("", "officeDocument") ?? (pkg.has("xl/workbook.xml") ? "xl/workbook.xml" : undefined);
  const book = main ? pkg.part(main) : undefined;
  if (!main || book?.name !== "workbook") throw new OfficeError("wrongType");

  const part = (type: string): El | undefined => {
    const path = pkg.relOfType(main, type);
    return path ? pkg.part(path) : undefined;
  };
  const theme = new Theme(part("theme"));
  const styles = new Styles(part("styles"), theme);
  const text = (path: string | undefined) => {
    const bytes = path ? pkg.bytes(path) : undefined;
    return bytes && decode(bytes);
  };
  const strings = new Strings(text(pkg.relOfType(main, "sharedStrings")));
  const locale = new Locale(options.locale);
  const epoch1904 = book.at("workbookPr")?.bool("date1904") ?? false;

  const canvas = new Canvas(tools.writer);
  const losses = { pictures: 0, shapes: 0 };
  const fonts = new FontBook(tools.writer, tools.manifest, (file) =>
    tools.font(file).catch((e: unknown) => {
      throw e instanceof FontLoadError ? e : new FontLoadError(String(e));
    }),
  );
  const type = new Typesetter(canvas, fonts);
  // Text in shapes is 11 points when it does not say, not the 18 of a slide.
  const levels = Array.from({ length: 9 }, (_, i) => new El(`lvl${i + 1}pPr`, {}, [new El("defRPr", { sz: "1100" })]));
  const deck: Deck = { pkg, canvas, fonts, pictures: new Pictures(pkg, canvas, fonts, tools.decode, losses), losses, defaults: new El("defaultTextStyle", {}, levels), tableStyles: undefined, width: 612, height: 792, pages: new Map() };
  const host: Host = { theme, map: undefined, text: async () => undefined, number: (v, code) => formatValue(v, code || "General", locale, epoch1904).text.replace(/\u2007/g, " ").trim() };
  const digit = Math.max(1, Math.round((await type.measure("0", styles.base)) * (96 / 72)));

  const listed = book.at("sheets")?.all("sheet") ?? [];
  const names = book.at("definedNames")?.all("definedName") ?? [];
  const report: ExcelReport = { pages: 0, ratios: [], sheets: 0, hidden: 0, shrunk: 0, split: 0, damaged: 0, uncalculated: 0, narrow: 0, rules: 0, pictures: 0, shapes: 0, fonts: [], missing: [] };
  const letter = /-(US|CA|MX|PH|CO|VE|CL)$/.test(locale.tag);
  const sheets: Sheet[] = [];
  let count = 0;
  /** The page of the PDF that shows a cell, for the links. */
  const locate = (sheet: Sheet | undefined, g: Range | undefined): Target | undefined => {
    if (!sheet || sheet.pages.length === 0) return undefined;
    for (const [i, page] of sheet.pages.entries()) {
      const y = g && sheet.drawer?.place(page, g.r1, g.c1);
      if (y !== undefined) return { page: sheet.first + i, y };
    }
    return { page: sheet.first };
  };

  // Small charts take their numbers from any sheet, hidden ones too.
  const loaded = new Map<string, SheetData | undefined>();
  const load = (path: string | undefined): SheetData | undefined => {
    if (!path) return undefined;
    if (!loaded.has(path)) {
      const xml = text(path);
      let sheet: SheetData | undefined;
      try {
        sheet = xml ? readSheet(xml, strings) : undefined;
      } catch {
        // Said in the report when it is a sheet to print.
      }
      loaded.set(path, sheet);
    }
    return loaded.get(path);
  };
  const pathOf = (s: El | undefined) => pkg.rels(main).get(s?.str("r:id") ?? "")?.target;

  /** Many programs save charts without the values they show: those are in the cells. */
  const fillChart = (el: El, own: string) => {
    for (const k of el.kids) {
      const kind = k.name === "numRef" ? "numCache" : k.name === "strRef" ? "strCache" : undefined;
      if (!kind) fillChart(k, own);
      else if (!k.at(kind)?.any("pt")) {
        const f = (k.at("f")?.text ?? "").trim();
        const cut = f.lastIndexOf("!");
        const g = readRange(f.slice(cut + 1));
        const source = load(pathOf(listed.find((q) => q.str("name") === (cut < 0 ? own : f.slice(0, cut).replace(/^'|'$/g, "").replace(/''/g, "'")))));
        if (!g || !source) continue;
        const cache = new El(kind, {});
        let [count, format] = [0, "General"];
        // A whole column ends with its last filled row.
        let last = 0;
        for (const r of source.rows.keys()) last = Math.max(last, r);
        for (let r = g.r1; r <= Math.min(g.r2, last) && count < MAX_CHART; r++) {
          const cells = source.rows.get(r)?.cells;
          for (let c = g.c1; c <= g.c2 && count < MAX_CHART; c++, count++) {
            const cell = cells?.find((q) => q.c === c);
            if (cell?.value === undefined || (typeof cell.value === "object" && "error" in cell.value)) continue;
            if (typeof cell.value === "number" && format === "General") format = styles.cells[cell.style]?.format ?? format;
            cache.kids.push(new El("pt", { idx: String(count) }, [Object.assign(new El("v", {}), { text: plainText(cell.value) })]));
          }
        }
        cache.kids.push(new El("ptCount", { val: String(count) }));
        if (kind === "numCache") cache.kids.push(Object.assign(new El("formatCode", {}), { text: format }));
        const old = k.kids.findIndex((q) => q.name === kind);
        k.kids.splice(old < 0 ? k.kids.length : old, old < 0 ? 0 : 1, cache);
      }
    }
  };

  for (const [index, s] of listed.entries()) {
    tools.progress?.(index, 0);
    const name = s.str("name") ?? "";
    if (/hidden/i.test(s.str("state") ?? "")) {
      report.hidden++;
      continue;
    }
    const path = pathOf(s);
    const sheetData = load(path);
    if (!path || !sheetData || !/^(worksheet|chartsheet)$/.test(sheetData.root.name)) {
      report.damaged++;
      continue;
    }
    if (sheetData.damaged) report.damaged++;
    const { root } = sheetData;
    const drawing = pkg.relOfType(path, "drawing");
    const items = (drawing && root.at("drawing") ? pkg.part(drawing)?.kids : undefined) ?? [];
    if (drawing && items.length > 0) for (const { type: kind, target, external } of pkg.rels(drawing).values()) {
      const chart = kind === "chart" && !external ? pkg.part(target) : undefined;
      if (!chart) continue;
      fillChart(chart, name);
      // On a sheet, a chart that says nothing of its ground has a white one.
      if (!chart.at("spPr")) {
        const paint = (hex: string) => new El("solidFill", {}, [new El("srgbClr", { val: hex })]);
        chart.kids.push(new El("spPr", {}, [paint("FFFFFF"), new El("ln", { w: "9525" }, [paint("D9D9D9")])]));
      }
    }
    if (root.name === "chartsheet") {
      const object = items.map((a) => a.any("graphicFrame", "sp", "pic", "grpSp")).find((k) => k !== undefined);
      if (!object || !drawing) continue;
      const setup = readSetup(root, letter);
      if (root.at("pageSetup")?.str("orientation") !== "portrait") [setup.width, setup.height] = [Math.max(setup.width, setup.height), Math.min(setup.width, setup.height)];
      sheets.push({
        name, setup, root, first: count++, pages: [{ columns: [], rows: [], ownColumns: 0, ownRows: 0, area: 0 }],
        chart: ({ width, height, left, top, right, bottom }) => new SlideRenderer(deck, drawing, new El("sld", {}), 0, host).place(sized(object, width - left - right, height - top - bottom), translate(left, top), width - left - right, height - top - bottom),
      });
      continue;
    }
    report.uncalculated += sheetData.uncalculated;
    const related = (kind: string) => [...pkg.rels(path).values()].flatMap((r) => (r.type === kind && !r.external ? (pkg.part(r.target) ?? []) : []));
    const anchors = drawing ? items.filter((a) => a.at("clientData")?.bool("fPrintsWithSheet") !== false).map(readAnchor) : [];
    const sparks = readSparklines(root, (from, g) => {
      const source = from === undefined || from === name ? sheetData : load(pathOf(listed.find((q) => q.str("name") === from)));
      const out: (number | null)[] = [];
      for (let r = g.r1; r <= g.r2; r++) {
        const row = new Map(source?.rows.get(r)?.cells.map((c) => [c.c, c.value]));
        for (let c = g.c1; c <= g.c2; c++) {
          const v = row.get(c);
          out.push(typeof v === "number" ? v : v === undefined ? null : 0);
        }
      }
      return out;
    });
    const reach = { row: 0, column: 0 };
    for (const c of [...anchors.map((a) => a.to ?? a.from), ...sparks.map((q) => ({ row: q.at.r1, column: q.at.c1 }))]) if (c) [reach.row, reach.column] = [Math.max(reach.row, c.row), Math.max(reach.column, c.column)];
    const grid = new Grid(sheetData, styles, locale, epoch1904, digit, reach, related("table"), related("pivotTable"));
    await grid.settle(type);
    // Objects that say their size may end anywhere.
    for (const a of anchors) if (a.size) {
      const box = place(a, grid);
      if (box) grid.cover(box.x + box.w, box.y + box.h);
    }

    const own = (label: string) => names.find((n) => n.str("name")?.toLowerCase() === label && n.num("localSheetId") === index)?.text;
    const area = own("_xlnm.print_area");
    const paper = new Paper(grid, root, area ? namedRanges(area) : undefined, readTitles(own("_xlnm.print_titles")), { together: options.together, letter, most: MAX_LOOKED_AT });
    const renderer = drawing ? new SlideRenderer(deck, drawing, new El("sld", {}), 0, host) : undefined;
    const floats = anchors.flatMap((a): Floating[] => {
      const box = place(a, grid);
      const { object } = a;
      if (!box || !object || !renderer) return [];
      return [{ box, draw: (m) => renderer.place(sized(object, box.w, box.h), m, box.w, box.h) }];
    });
    const links = (root.at("hyperlinks")?.all("hyperlink") ?? []).flatMap((h) => {
      const range = readRange(h.str("ref") ?? "");
      const url = pkg.rels(path).get(h.str("r:id") ?? "")?.target.trim();
      const inner = h.str("location");
      if (!range || (!url && !inner)) return [];
      const target = (): Target | undefined => {
        if (url) return /^(https?:\/\/|mailto:)/i.test(url) ? { url: inner && !url.includes("#") ? `${url}#${inner}` : url } : undefined;
        const at = names.filter((q) => q.str("name")?.toLowerCase() === inner!.toLowerCase());
        const address = (at.find((q) => q.num("localSheetId") === index) ?? at.find((q) => q.num("localSheetId") === undefined))?.text ?? inner!;
        const cut = address.lastIndexOf("!");
        const to = cut < 0 ? name : address.slice(0, cut).replace(/^'|'$/g, "").replace(/''/g, "'");
        return locate(sheets.find((q) => q.name === to), readRange(address.slice(cut + 1)));
      };
      return [{ range, target }];
    });
    const drawer = new SheetDrawer(grid, paper, type, floats, sparks, links);
    const before = tools.writer.paragraph_count();
    const pages: Page[] = [];
    for (const p of paper.pages) if (await drawer.filled(p)) pages.push(p);
    tools.writer.forget_paragraphs(before);
    if (pages.length === 0) continue;
    if (paper.setup.shrunk) report.shrunk++;
    const starts = new Map<number, number>();
    if (pages.some((p) => (starts.get(p.area) ?? starts.set(p.area, p.columns[p.ownColumns]).get(p.area)) !== p.columns[p.ownColumns])) report.split++;
    sheets.push({ name, setup: paper.setup, pages, grid, drawer, root, first: count });
    count += pages.length;
    if (count > MAX_PAGES) throw new OfficeError("tooBig");
  }
  if (count === 0) throw new OfficeError(report.damaged > 0 ? "wrongType" : report.hidden > 0 && report.hidden === listed.length ? "onlyHidden" : "noSlides");

  canvas.heights = sheets.flatMap((s) => s.pages.map(() => s.setup.height));
  const file = { total: count, file: options.name, now: new Date(), locale };
  let number = 1;
  for (const sheet of sheets) {
    const { setup } = sheet;
    if (setup.first !== undefined) number = setup.first;
    for (const [i, page] of sheet.pages.entries()) {
      tools.progress?.(sheet.first + i, count);
      canvas.begin(setup.width, setup.height, String(number));
      report.ratios.push(setup.width / setup.height);
      if (sheet.chart) await sheet.chart(setup);
      else await sheet.drawer!.draw(page);
      await margins(sheet, i, number, type, styles.base, file, (n) => (losses.pictures += n));
      number++;
    }
    tools.writer.add_bookmark(sheet.name.slice(0, 200), 0, sheet.first, setup.height);
    report.narrow += sheet.drawer?.narrow ?? 0;
    report.rules += sheet.grid?.conditions.lost ?? 0;
  }
  tools.progress?.(count, count);
  const missing = new Set([...fonts.missing, ...tools.writer.missing()]);
  return { pdf: tools.writer.finish(), report: { ...report, ...losses, pages: count, sheets: sheets.length, fonts: [...fonts.replaced].sort(), missing: [...missing] } };
}

interface Anchor {
  from?: Corner;
  to?: Corner;
  size?: { w: number; h: number };
  at?: { x: number; y: number };
  object?: El;
}
interface Corner {
  column: number;
  row: number;
  x: number;
  y: number;
}

function readAnchor(a: El): Anchor {
  const value = (el: El | undefined, name: string) => Number(el?.at(name)?.text ?? 0) || 0;
  const corner = (el: El | undefined): Corner | undefined => el && { column: Math.min(16_383, Math.max(0, value(el, "col"))), row: Math.min(1_048_575, Math.max(0, value(el, "row"))), x: value(el, "colOff") / EMU, y: value(el, "rowOff") / EMU };
  const [ext, pos] = [a.at("ext"), a.at("pos")];
  return {
    from: corner(a.at("from")), to: corner(a.at("to")),
    size: ext && { w: Math.min(14_000, (ext.num("cx") ?? 0) / EMU), h: Math.min(14_000, (ext.num("cy") ?? 0) / EMU) },
    at: pos && { x: (pos.num("x") ?? 0) / EMU, y: (pos.num("y") ?? 0) / EMU },
    object: a.any("sp", "pic", "graphicFrame", "grpSp", "cxnSp"),
  };
}

/** Where an object stands on its sheet, in points. */
function place({ from, to, size, at, object }: Anchor, grid: Grid): { x: number; y: number; w: number; h: number } | undefined {
  // An offset never goes past its own cell.
  const point = (c: Corner) => {
    const [column, row] = [Math.min(c.column, grid.columns), Math.min(c.row, grid.rows)];
    return { x: grid.x[column] + Math.min(c.x, grid.width(column) || (column === grid.columns ? c.x : 0)), y: grid.y[row] + Math.min(c.y, grid.height(row) || (row === grid.rows ? c.y : 0)) };
  };
  const start = from ? point(from) : at;
  if (!start) return undefined;
  if (size) return { ...start, ...size };
  if (!to) return undefined;
  const end = point(to);
  const [w, h] = [end.x - start.x, end.y - start.y];
  // Hidden with its rows or columns; a straight line may still be flat.
  if ((w <= 0 && h <= 0) || ((w <= 0 || h <= 0) && object?.name !== "cxnSp")) return undefined;
  return { ...start, w: Math.max(0, w), h: Math.max(0, h) };
}

/** The object with the frame its cells give it: a chart's own is often empty. */
function sized(object: El, w: number, h: number): El {
  if (object.name !== "graphicFrame") return object;
  const xfrm = new El("xfrm", {}, [new El("off", { x: "0", y: "0" }), new El("ext", { cx: String(Math.round(w * EMU)), cy: String(Math.round(h * EMU)) })]);
  return new El(object.name, object.attrs, object.kids.map((k) => (k.name === "xfrm" ? xfrm : k)));
}

/** The header and the footer of a page. */
async function margins({ root, setup, name }: Sheet, index: number, number: number, type: Typesetter, base: Font, file: { total: number; file: string; now: Date; locale: Locale }, lose: (pictures: number) => void): Promise<void> {
  const hf = root.at("headerFooter");
  if (!hf) return;
  const kind = index === 0 && hf.bool("differentFirst") ? "first" : number % 2 === 0 && hf.bool("differentOddEven") ? "even" : "odd";
  const k = hf.bool("scaleWithDoc") === false ? 1 : setup.scale;
  for (const foot of [false, true]) {
    const code = hf.at(`${kind}${foot ? "Footer" : "Header"}`)?.text;
    if (!code) continue;
    const parts = readMargin(code, { ...base, size: base.size * k }, k, { page: number, name, ...file });
    if (index === 0) lose(parts.pictures);
    for (const [i, pieces] of parts.sections.entries()) {
      if (pieces.every((p) => p.text === "")) continue;
      const block = await type.set(pieces);
      const y = foot ? setup.height - setup.footer - block.height : setup.header;
      type.draw(block, IDENTITY, setup.left, y, setup.width - setup.left - setup.right, i / 2);
    }
  }
}

/** The left, middle and right parts of a header code: "&LPage &P of &N&R&D". */
export function readMargin(code: string, base: Font, scale: number, at: { page: number; total: number; file: string; name: string; now: Date; locale: Locale }): { sections: Piece[][]; pictures: number } {
  const sections: Piece[][] = [[], [], []];
  let section = 1;
  let font = { ...base };
  let pictures = 0;
  const add = (text: string) => {
    const list = sections[section];
    const last = list[list.length - 1];
    if (last?.font === font) last.text += text;
    else list.push({ text, font });
  };
  const re = /&(?:"([^"]*)"|(\d{1,3})|K([0-9A-Fa-f]{6}|\d\d[+-]\d{3})|([+-])(\d+)|([^]))|[^&]+/g;
  for (const m of code.replace(/\r\n?/g, "\n").matchAll(re)) {
    if (m[0][0] !== "&") add(m[0]);
    else if (m[1] !== undefined) {
      const [face, look = ""] = m[1].split(",");
      font = { ...font, ...(face && face !== "-" ? { name: face } : {}), bold: /bold|gras|fett/i.test(look), italic: /italic|italique|kursiv/i.test(look) };
    } else if (m[2]) font = { ...font, size: Math.max(1, Number(m[2])) * scale };
    else if (m[3]) font = { ...font, colour: hex(m[3]) ?? font.colour };
    else if (m[6]) {
      const c = m[6].toUpperCase();
      if (c === "L" || c === "C" || c === "R") {
        section = "LCR".indexOf(c);
        font = { ...base };
      } else if (c === "P") add(String(at.page));
      else if (c === "N") add(String(at.total));
      else if (c === "D") add(new Intl.DateTimeFormat(at.locale.tag, { year: "numeric", month: "numeric", day: "numeric" }).format(at.now));
      else if (c === "T") add(new Intl.DateTimeFormat(at.locale.tag, { hour: "numeric", minute: "2-digit" }).format(at.now).replace(/\u202f/g, " "));
      else if (c === "A") add(at.name);
      else if (c === "F") add(at.file);
      else if (c === "B") font = { ...font, bold: !font.bold };
      else if (c === "I") font = { ...font, italic: !font.italic };
      else if (c === "S") font = { ...font, strike: !font.strike };
      else if (c === "U" || c === "E") font = { ...font, underline: font.underline ? undefined : c === "E" ? "double" : "single" };
      else if (c === "X" || c === "Y") font = { ...font, vertical: font.vertical ? undefined : c === "X" ? "superscript" : "subscript" };
      else if (c === "G") pictures++;
      else if (c === "&") add("&");
    }
  }
  return { sections, pictures };
}
