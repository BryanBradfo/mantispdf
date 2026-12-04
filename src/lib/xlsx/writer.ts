import { strToU8, zip, type AsyncZippable } from "fflate";
import { esc } from "../docx/ooxml";
import { FORMULA_START, type CellValue } from "./values";

/**
 * A small SpreadsheetML writer: the parts Excel, LibreOffice Calc, Numbers and Google Sheets open
 * without repair (content types, relationships, workbook, styles, shared strings, one worksheet per
 * sheet with merges, a frozen header row and column widths). Text is always a shared string, never a
 * formula, so a cell that starts with "=" stays text.
 */

export interface SheetCell {
  value: CellValue;
  bold?: boolean;
}

export interface Merge {
  row: number;
  col: number;
  /** Columns covered (at least 2). */
  span: number;
}

export interface SheetModel {
  name: string;
  /** Row by row; null or a missing entry is an empty cell. */
  rows: (SheetCell | null)[][];
  merges?: Merge[];
  /** Rows kept in view at the top (the header row). */
  freezeRows?: number;
  /** Rows whose cells do not size the columns (text lines that run over the next columns). */
  freeText?: Set<number>;
}

/** Excel's limits: 31 characters per sheet name, 32,767 per cell. */
export const SHEET_NAME_MAX = 31;
const CELL_MAX = 32_767;

/** Sheet names Excel accepts: no []:*?/\, not empty, not "History", at most 31 characters, unique (case aside). */
export function sheetNames(wanted: string[]): string[] {
  const seen = new Set<string>();
  return wanted.map((raw, i) => {
    let base = raw
      .replace(/[[\]:*?/\\\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^'+|'+$/g, "")
      .trim();
    if (!base || base.toLowerCase() === "history") base = `Sheet${i + 1}`;
    base = base.slice(0, SHEET_NAME_MAX).trim();
    let name = base;
    for (let n = 2; seen.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      name = base.slice(0, SHEET_NAME_MAX - suffix.length).trimEnd() + suffix;
    }
    seen.add(name.toLowerCase());
    return name;
  });
}

/** A cell with something in it (text, a number or a date). */
const filled = (c: SheetCell | null | undefined) => !!c && (c.value.kind !== "text" || !!c.value.text);

/**
 * The merges a sheet can keep: over two columns or more, and hiding nothing (a merge shows only its
 * first cell, so one over a filled cell would lose that cell's content).
 */
export function visibleMerges(sheet: Pick<SheetModel, "rows" | "merges">): Merge[] {
  return (sheet.merges ?? []).filter((m) => m.span > 1 && !sheet.rows[m.row]?.slice(m.col + 1, m.col + m.span).some(filled));
}

/** "A", "B", ..., "Z", "AA", ... for a 0-based column index. */
export function colName(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const ref = (row: number, col: number) => `${colName(col)}${row + 1}`;

/** Width of a column in characters: the longest text it shows, between 8 and 60. */
function displayLength(v: CellValue): number {
  if (v.kind === "text") return Math.max(...v.text.split("\n").map((l) => l.length));
  if (v.kind === "date") return v.format.length;
  return v.csv.length + (v.format.includes('"') ? 2 : 0) + Math.floor(v.csv.replace(/\D/g, "").length / 3);
}

class Styles {
  private formats = new Map<string, number>();
  private xfs = new Map<string, number>([["0|0", 0]]);
  private list: { fmt: number; bold: boolean }[] = [{ fmt: 0, bold: false }];

  index(format: string | undefined, bold: boolean): number {
    let fmt = 0;
    if (format) {
      fmt = this.formats.get(format) ?? 164 + this.formats.size;
      this.formats.set(format, fmt);
    }
    const key = `${fmt}|${+bold}`;
    let i = this.xfs.get(key);
    if (i === undefined) {
      i = this.list.push({ fmt, bold }) - 1;
      this.xfs.set(key, i);
    }
    return i;
  }

  xml(): string {
    const numFmts = [...this.formats].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`).join("");
    const xfs = this.list
      .map(
        (x) =>
          `<xf numFmtId="${x.fmt}" fontId="${+x.bold}" fillId="0" borderId="0" xfId="0"${x.fmt ? ' applyNumberFormat="1"' : ""}${x.bold ? ' applyFont="1"' : ""}/>`,
      )
      .join("");
    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      (this.formats.size ? `<numFmts count="${this.formats.size}">${numFmts}</numFmts>` : "") +
      `<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>` +
      `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="${this.list.length}">${xfs}</cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
      `</styleSheet>`
    );
  }
}

class SharedStrings {
  private map = new Map<string, number>();
  count = 0;
  index(s: string): number {
    this.count++;
    let i = this.map.get(s);
    if (i === undefined) {
      i = this.map.size;
      this.map.set(s, i);
    }
    return i;
  }
  xml(): string {
    // No xml:space (the schema's <t> has none): cell text is trimmed and its spaces collapsed.
    const items = [...this.map.keys()].map((s) => `<si><t>${esc(s)}</t></si>`).join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${this.count}" uniqueCount="${this.map.size}">${items}</sst>`;
  }
}

function sheetXml(sheet: SheetModel, styles: Styles, strings: SharedStrings, selected: boolean): string {
  const widths: number[] = [];
  let lastCol = 0;
  const rows = sheet.rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          if (!cell) return "";
          const v = cell.value;
          if (v.kind === "text" && !v.text && !cell.bold) return "";
          lastCol = Math.max(lastCol, c);
          if (!sheet.freeText?.has(r)) widths[c] = Math.max(widths[c] ?? 0, displayLength(v));
          if (v.kind === "text") {
            const s = styles.index(undefined, !!cell.bold);
            return `<c r="${ref(r, c)}"${s ? ` s="${s}"` : ""} t="s"><v>${strings.index(v.text.slice(0, CELL_MAX))}</v></c>`;
          }
          const s = styles.index(v.format, !!cell.bold);
          return `<c r="${ref(r, c)}" s="${s}"><v>${v.kind === "date" ? v.serial : v.value}</v></c>`;
        })
        .join("");
      return cells ? `<row r="${r + 1}">${cells}</row>` : "";
    })
    .join("");
  const lastRow = Math.max(1, sheet.rows.length);
  const freeze = sheet.freezeRows && sheet.freezeRows < sheet.rows.length ? sheet.freezeRows : 0;
  const view =
    `<sheetViews><sheetView workbookViewId="0"${selected ? ' tabSelected="1"' : ""}>` +
    (freeze
      ? `<pane ySplit="${freeze}" topLeftCell="${ref(freeze, 0)}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="${ref(freeze, 0)}" sqref="${ref(freeze, 0)}"/>`
      : "") +
    `</sheetView></sheetViews>`;
  const cols = widths.length
    ? `<cols>${Array.from({ length: widths.length }, (_, c) => {
        const w = Math.min(60, Math.max(8, (widths[c] ?? 0) + 2));
        return `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`;
      }).join("")}</cols>`
    : "";
  const merges = visibleMerges(sheet);
  const mergeXml = merges.length
    ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${ref(m.row, m.col)}:${ref(m.row, m.col + m.span - 1)}"/>`).join("")}</mergeCells>`
    : "";
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<dimension ref="A1${lastRow > 1 || lastCol > 0 ? `:${ref(lastRow - 1, lastCol)}` : ""}"/>` +
    view +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    cols +
    `<sheetData>${rows}</sheetData>` +
    mergeXml +
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>` +
    `</worksheet>`
  );
}

/** The .xlsx file for the sheets (at least one; names are made valid and unique here). */
export function writeXlsx(sheets: SheetModel[], title = ""): Promise<Uint8Array> {
  if (!sheets.length) return Promise.reject(new Error("A workbook needs at least one sheet"));
  const names = sheetNames(sheets.map((s) => s.name));
  const styles = new Styles();
  const strings = new SharedStrings();
  const files: AsyncZippable = {};
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s, styles, strings, i === 0));
  });
  const ct = (part: string, type: string) => `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}"/>`;
  const types =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
    ct("xl/workbook.xml", "spreadsheetml.sheet.main+xml") +
    sheets.map((_, i) => ct(`xl/worksheets/sheet${i + 1}.xml`, "spreadsheetml.worksheet+xml")).join("") +
    ct("xl/styles.xml", "spreadsheetml.styles+xml") +
    ct("xl/sharedStrings.xml", "spreadsheetml.sharedStrings+xml") +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    ct("docProps/app.xml", "extended-properties+xml") +
    `</Types>`;
  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>` +
    `</Relationships>`;
  const workbook =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<bookViews><workbookView/></bookViews><sheets>` +
    names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") +
    `</sheets></workbook>`;
  const workbookRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join("") +
    `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rIdStrings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
    `</Relationships>`;
  const core =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${esc(title)}</dc:title><dc:creator>MantisPDF</dc:creator></cp:coreProperties>`;
  const app =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>MantisPDF</Application></Properties>`;
  Object.assign(files, {
    "[Content_Types].xml": strToU8(types),
    "_rels/.rels": strToU8(rootRels),
    "docProps/core.xml": strToU8(core),
    "docProps/app.xml": strToU8(app),
    "xl/workbook.xml": strToU8(workbook),
    "xl/_rels/workbook.xml.rels": strToU8(workbookRels),
    "xl/styles.xml": strToU8(styles.xml()),
    "xl/sharedStrings.xml": strToU8(strings.xml()),
  });
  return new Promise((resolve, reject) => zip(files, { level: 6 }, (err, out) => (err ? reject(err) : resolve(out))));
}

/* --------------------------------------------------------------------------------------------- */
/* CSV                                                                                            */

/**
 * A sheet as CSV (RFC 4180: commas, CRLF, quotes doubled), UTF-8 with a byte order mark so
 * spreadsheets read accents right. Numbers are plain ("1234.5", "5.5%"), dates ISO (yyyy-mm-dd);
 * text that a spreadsheet would run as a formula gets a leading single quote.
 */
export function sheetToCsv(sheet: SheetModel): string {
  const width = Math.max(0, ...sheet.rows.map((r) => r.length));
  const lines = sheet.rows.map((row) =>
    Array.from({ length: width }, (_, c) => {
      const v = row[c]?.value;
      if (!v) return "";
      if (v.kind === "number") return v.csv;
      if (v.kind === "date") return v.iso;
      // Control characters (C0, line breaks aside) dropped; formula-like text defused.
      const clean = v.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
      const t = FORMULA_START.test(clean) ? `'${clean}` : clean;
      return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    }).join(","),
  );
  return `\ufeff${lines.join("\r\n")}\r\n`;
}
