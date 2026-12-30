// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { nodeTools, tinyDeck, toolsBuilt } from "../pptx/nodeTools.testkit";
import { xlsxToPdf, type ExcelOptions } from "./convert";

const budget = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../e2e/fixtures/budget.xlsx", import.meta.url))));
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

interface Sheet {
  /** What stands before and after the rows. */
  before?: string;
  rows: string;
  after?: string;
  state?: string;
  files?: Record<string, string>;
  rels?: string;
}
/** The smallest workbook, in Arial 10, on A4 pages of 495 x 742 pt between margins of 50 pt. */
const MARGINS = `<pageMargins left="0.694444" right="0.694444" top="0.694444" bottom="0.694444" header="0.2" footer="0.2"/>`;
function tiny(sheets: Sheet[], { names = "", styles = "" } = {}): Uint8Array {
  const rels = (items: string) => strToU8(`<Relationships>${items}</Relationships>`);
  const parts: Record<string, Uint8Array> = {
    "_rels/.rels": rels(`<Relationship Id="w" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>`),
    "xl/workbook.xml": strToU8(`<workbook xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="S${i + 1}" state="${s.state ?? "visible"}" r:id="s${i}"/>`).join("")}</sheets><definedNames>${names}</definedNames></workbook>`),
    "xl/_rels/workbook.xml.rels": rels(`<Relationship Id="st" Type="${REL}/styles" Target="styles.xml"/>${sheets.map((_, i) => `<Relationship Id="s${i}" Type="${REL}/worksheet" Target="worksheets/s${i}.xml"/>`).join("")}`),
    "xl/styles.xml": strToU8(`<styleSheet><fonts><font><sz val="10"/><name val="Arial"/></font></fonts>${styles || "<cellXfs><xf/></cellXfs>"}</styleSheet>`),
  };
  sheets.forEach((s, i) => {
    parts[`xl/worksheets/s${i}.xml`] = strToU8(`<worksheet xmlns:r="${REL}"><sheetFormatPr defaultRowHeight="20"/>${s.before ?? ""}<sheetData>${s.rows}</sheetData>${s.after ?? MARGINS}</worksheet>`);
    if (s.rels) parts[`xl/worksheets/_rels/s${i}.xml.rels`] = rels(s.rels);
    for (const [k, v] of Object.entries(s.files ?? {})) parts[k] = strToU8(v);
  });
  return zipSync(parts);
}
const t = (ref: string, text: string, s = 0) => `<c r="${ref}" s="${s}" t="str"><v>${text}</v></c>`;
const n = (ref: string, v: number, s = 0) => `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
const row = (r: number, cells: string, props = "") => `<row r="${r}" ht="20" ${props}>${cells}</row>`;
/** Rows of one cell each. */
const list = (count: number) => Array.from({ length: count }, (_, i) => row(i + 1, t(`A${i + 1}`, `row${i + 1}`))).join("");

const convert = async (data: Uint8Array, options: Partial<ExcelOptions> = {}) => xlsxToPdf(data, { together: true, name: "book.xlsx", locale: "en-GB", ...options }, await nodeTools());
const open = (pdf: Uint8Array) => getDocument({ data: pdf.slice(), useSystemFonts: false }).promise;
type Doc = Awaited<ReturnType<typeof open>>;
interface Piece { str: string; x: number; y: number; size: number }
async function pieces(doc: Doc, page: number): Promise<Piece[]> {
  const p = await doc.getPage(page);
  const out: Piece[] = [];
  for (const i of (await p.getTextContent()).items) if ("str" in i && i.str.trim()) out.push({ str: i.str, x: i.transform[4], y: p.view[3] - i.transform[5], size: i.transform[3] });
  return out;
}
const textOf = async (doc: Doc, page: number) => (await pieces(doc, page)).map((i) => i.str).join(" ").replace(/\s+/g, " ");
async function pagesOf(data: Uint8Array, options?: Partial<ExcelOptions>): Promise<string[]> {
  const doc = await open((await convert(data, options)).pdf);
  return Promise.all(Array.from({ length: doc.numPages }, (_, i) => textOf(doc, i + 1)));
}
const find = (list: Piece[], str: string) => list.find((p) => p.str === str)!;

describe.runIf(toolsBuilt)("xlsxToPdf", () => {
  it("draws a workbook: formats, links, repeated titles, headers, a chart sheet, bookmarks, and what was lost", async () => {
    const { pdf, report: r } = await convert(budget, { name: "budget.xlsx", locale: "en-US" });
    expect(r).toMatchObject({ pages: 4, sheets: 3, hidden: 1, shrunk: 1, split: 0, damaged: 0, uncalculated: 1, narrow: 1, rules: 0, pictures: 1, shapes: 0, fonts: ["Comic Sans MS"], missing: [] });
    const doc = await open(pdf);
    const first = await textOf(doc, 1);
    for (const words of ["Budget 2026", "Amount", "1/15/2026", "1,250.50 €", "63%", "Our site", "##"]) expect(first).toContain(words);
    expect((await doc.getPage(2)).view.map(Math.round)).toEqual([0, 0, 842, 595]);
    const [months, more] = [await textOf(doc, 2), await textOf(doc, 3)];
    for (const page of [months, more]) for (const words of ["Month 1 ", "Month 24", "budget.xlsx"]) expect(page).toContain(words);
    expect(more).toContain("Page 3 of 4");
    expect(await textOf(doc, 4)).toContain("Summer");
    expect((await doc.getOutline()).map((o) => o.title)).toEqual(["Budget", "Months", "Chart"]);
    const links = await (await doc.getPage(1)).getAnnotations();
    expect(links.find((a) => a.url)?.url).toBe("https://example.com/budget");
    expect(await doc.getPageIndex((links.find((a) => a.dest)!.dest as [{ num: number; gen: number }])[0])).toBe(2);
  });

  it("cuts pages by the height of the rows, at breaks, and leaves hidden rows out", async () => {
    // 742 pt between the margins: 37 rows of 20 pt.
    expect((await pagesOf(tiny([{ rows: list(37) }]))).length).toBe(1);
    expect((await pagesOf(tiny([{ rows: list(38) }])))[1]).toBe("row38");
    expect((await pagesOf(tiny([{ rows: list(4), after: `${MARGINS}<rowBreaks><brk id="2"/></rowBreaks>` }])))).toEqual(["row1 row2", "row3 row4"]);
    expect((await pagesOf(tiny([{ rows: row(1, t("A1", "a")) + row(2, t("A2", "b"), 'hidden="1"') + row(3, t("A3", "c")) }])))).toEqual(["a c"]);
  });

  it("prints the print area only, with the titles on every page", async () => {
    const names = `<definedName name="_xlnm.Print_Area" localSheetId="0">'S1'!$A$1:$A$50</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">S1!$1:$1</definedName>`;
    const pages = await pagesOf(tiny([{ rows: list(60) }], { names }));
    expect(pages.length).toBe(2);
    expect(pages[1].startsWith("row1 row38")).toBe(true);
    expect(pages[1].endsWith("row50")).toBe(true);
  });

  it("keeps wide columns together, or leaves them at their size", async () => {
    const wide = tiny([{ before: `<cols><col min="1" max="8" width="20" customWidth="1"/></cols>`, rows: row(1, Array.from({ length: 8 }, (_, i) => t(`${"ABCDEFGH"[i]}1`, `c${i + 1}`)).join("")) }]);
    const fitted = await convert(wide);
    expect(fitted.report).toMatchObject({ pages: 1, shrunk: 1, split: 0 });
    // Nobody chose upright pages: the sheet is turned.
    expect(fitted.report.ratios[0]).toBeGreaterThan(1);
    const actual = await convert(wide, { together: false });
    expect(actual.report).toMatchObject({ shrunk: 0, split: 1 });
    expect(actual.report.pages).toBeGreaterThan(1);
    const size = async (pdf: Uint8Array) => find(await pieces(await open(pdf), 1), "c1").size;
    expect(await size(actual.pdf)).toBeCloseTo(10, 1);
    expect(await size(fitted.pdf)).toBeLessThan(10);
  });

  it("obeys the scale and the number of pages the file asks for", async () => {
    const fit = (setup: string) => ({ before: `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>`, rows: list(100), after: `${MARGINS}<pageSetup ${setup}/>` });
    expect((await pagesOf(tiny([fit('fitToHeight="1"')]))).length).toBe(1);
    expect((await pagesOf(tiny([fit('fitToHeight="2"')]))).length).toBe(2);
    expect((await pagesOf(tiny([{ rows: list(60), after: `${MARGINS}<pageSetup scale="50"/>` }]))).length).toBe(1);
  });

  it("lets text run over empty cells but not over full ones, and never cuts a number", async () => {
    const styles = `<numFmts><numFmt numFmtId="170" formatCode="0.00"/></numFmts><cellXfs><xf/><xf numFmtId="170"/></cellXfs>`;
    const cols = `<cols><col min="1" max="3" width="6" customWidth="1"/></cols>`;
    const { pdf, report } = await convert(tiny([{ before: cols, rows: row(1, n("A1", 123456789, 1)) + row(2, n("A2", 3.14159265)) + row(3, n("A3", 12, 1)) }], { styles }));
    expect(report.narrow).toBe(1);
    const text = await textOf(await open(pdf), 1);
    expect(text).toMatch(/^#+ 3\.14\d* 12\.00$/);
    // Text that goes on past the last column makes the sheet wider, onto pages of its own.
    const long = "word ".repeat(40).trim();
    expect((await convert(tiny([{ before: cols, rows: row(1, t("A1", long)) }]), { together: false })).report.pages).toBe(3);
    expect((await convert(tiny([{ before: cols, rows: row(1, t("A1", long) + t("B1", "x")) }]), { together: false })).report.pages).toBe(1);
  });

  it("aligns numbers right, text left, and centres over a merge", async () => {
    const styles = `<cellXfs><xf/><xf><alignment horizontal="center"/></xf></cellXfs>`;
    const { pdf } = await convert(tiny([{ rows: row(1, t("A1", "left") + n("B1", 7)) + row(2, t("A2", "mid", 1)), after: `<mergeCells><mergeCell ref="A2:D2"/></mergeCells>${MARGINS}` }], { styles }));
    const list = await pieces(await open(pdf), 1);
    expect(find(list, "left").x).toBeCloseTo(51.9, 0);
    // Columns of 48 pt: two of them end at 146 pt, four are centred on 146 pt.
    expect(find(list, "7").x).toBeGreaterThan(130);
    expect(find(list, "mid").x).toBeGreaterThan(130);
    expect(find(list, "mid").x).toBeLessThan(146);
  });

  it("says why nothing comes out", async () => {
    const problem = (data: Uint8Array) => convert(data).then(() => "ok", (e: { problem?: string }) => e.problem);
    expect(await problem(tiny([{ rows: "" }]))).toBe("noSlides");
    expect(await problem(tiny([{ rows: list(1), state: "hidden" }]))).toBe("onlyHidden");
    expect(await problem(tinyDeck([""]))).toBe("wrongType");
    expect(await problem(strToU8("hello"))).toBe("wrongType");
    expect(await problem(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array<number>(600).fill(0)]))).toBe("legacy");
    // A row at the end of the sheet does not make a million rows.
    expect((await convert(tiny([{ rows: row(1, t("A1", "a")) + `<row r="1048576">${t("A1048576", "z")}</row>` }]))).report.pages).toBe(2);
  });

  it("keeps what can be read of a damaged sheet", async () => {
    const { report } = await convert(tiny([{ rows: list(3), after: "<pageMargins left=" }]));
    expect(report).toMatchObject({ pages: 1, damaged: 1 });
  });

  const TWO = `<cellXfs><xf/><xf numFmtId="49"/></cellXfs>`;
  it("keeps a page that only the text of a merged cell reaches", async () => {
    const rows = row(1, t("A1", "MERGED")) + Array.from({ length: 30 }, (_, i) => row(i + 2, t(`B${i + 2}`, "x"))).join("") + Array.from({ length: 29 }, (_, i) => row(i + 32, "")).join("");
    const pages = await pagesOf(tiny([{ rows, after: `<mergeCells><mergeCell ref="A1:A60"/></mergeCells>${MARGINS}` }]));
    expect(pages).toHaveLength(2);
    expect(pages[1]).toBe("MERGED");
  });

  it("lays a sheet from right to left out in a mirror, its text still readable", async () => {
    const rows = row(1, t("A1", "first") + t("B1", "second") + n("C1", 7));
    const { pdf } = await convert(tiny([{ before: `<sheetViews><sheetView rightToLeft="1"/></sheetViews>`, rows }]));
    const doc = await open(pdf);
    const list = await pieces(doc, 1);
    const [a, b, c] = ["first", "second", "7"].map((q) => find(list, q));
    expect(a.x).toBeGreaterThan(b.x);
    expect(b.x).toBeGreaterThan(c.x);
    expect(a.x).toBeGreaterThan(480);
    for (const q of (await (await doc.getPage(1)).getTextContent()).items) if ("transform" in q) expect(q.transform[0]).toBeGreaterThan(0);
  });

  it("hides zeros and errors when the sheet asks, and keeps the sign of numbers kept as text", async () => {
    const rows = row(1, n("A1", 0) + n("B1", -5, 1) + `<c r="C1" t="e"><v>#N/A</v></c>` + t("D1", "end"));
    expect(await pagesOf(tiny([{ before: `<sheetViews><sheetView showZeros="0"/></sheetViews>`, rows, after: `${MARGINS}<pageSetup errors="blank"/>` }], { styles: TWO }))).toEqual(["-5 end"]);
  });

  it("stops the text of repeated columns where they end", async () => {
    const rows = row(1, t("A1", "A long label here") + Array.from({ length: 10 }, (_, i) => t(`${String.fromCharCode(67 + i)}1`, `v${i}`)).join(""));
    const { pdf } = await convert(tiny([{ rows }], { names: `<definedName name="_xlnm.Print_Titles" localSheetId="0">S1!$A:$A</definedName>` }), { together: false });
    const doc = await open(pdf);
    expect(doc.numPages).toBeGreaterThan(1);
    const { fnArray } = await (await doc.getPage(2)).getOperatorList();
    expect(fnArray).toContain(29);
  });

  it("follows links with an anchor and links to a name", async () => {
    const after = `<hyperlinks><hyperlink ref="A1" r:id="h" location="sec"/><hyperlink ref="A2" location="Total"/></hyperlinks>${MARGINS}`;
    const rels = `<Relationship Id="h" Type="${REL}/hyperlink" Target="https://example.com/p" TargetMode="External"/>`;
    const { pdf } = await convert(tiny([{ rows: list(2), after, rels }, { rows: list(1) }], { names: `<definedName name="Total">S2!$A$1</definedName>` }));
    const doc = await open(pdf);
    const links = await (await doc.getPage(1)).getAnnotations();
    expect(links.map((l) => l.url).filter(Boolean)).toEqual(["https://example.com/p#sec"]);
    const inner = links.find((l) => l.dest)!;
    expect(typeof inner.dest[0] === "number" ? inner.dest[0] : await doc.getPageIndex(inner.dest[0])).toBe(1);
  });

  it("counts split columns within a print area only", async () => {
    const rows = row(1, t("A1", "a") + t("D1", "d"));
    const { report } = await convert(tiny([{ rows }], { names: `<definedName name="_xlnm.Print_Area" localSheetId="0">S1!$A$1:$B$5,S1!$D$1:$E$5</definedName>` }));
    expect(report).toMatchObject({ pages: 2, split: 0 });
  });

  it("reads the values of a chart in the cells when the file holds none", async () => {
    const rows = row(1, t("B1", "Sales")) + row(2, t("A2", "North") + n("B2", 40)) + row(3, t("A3", "South") + n("B3", 80));
    const ref = (kind: string, f: string) => `<c:${kind}><c:f>'S1'!${f}</c:f></c:${kind}>`;
    const files = {
      "xl/drawings/d.xml": `<xdr:wsDr><xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>5</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>6</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>16</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="c"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`,
      "xl/drawings/_rels/d.xml.rels": `<Relationships><Relationship Id="c" Type="${REL}/chart" Target="../charts/c.xml"/></Relationships>`,
      "xl/charts/c.xml": `<c:chartSpace><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:tx>${ref("strRef", "$B$1")}</c:tx><c:cat>${ref("strRef", "$A$2:$A$3")}</c:cat><c:val>${ref("numRef", "$B$2:$B$3")}</c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:axPos val="b"/></c:catAx><c:valAx><c:axId val="2"/><c:axPos val="l"/></c:valAx></c:plotArea><c:legend><c:legendPos val="r"/></c:legend></c:chart></c:chartSpace>`,
    };
    const [page] = await pagesOf(tiny([{ rows, after: `${MARGINS}<drawing r:id="d"/>`, files, rels: `<Relationship Id="d" Type="${REL}/drawing" Target="../drawings/d.xml"/>` }]));
    // Once in the cells, once in the chart; the only series also gives the title.
    for (const [word, times] of [["Sales", 3], ["North", 2], ["South", 2]] as const) expect(page.split(word)).toHaveLength(times + 1);
  });

  it("takes many links, whole merged columns and rules over ranges in a short time", async () => {
    const rows = Array.from({ length: 6000 }, (_, i) => row(i + 1, n(`A${i + 1}`, i % 50))).join("");
    const rule = (type: string, body: string, p: number) => `<conditionalFormatting sqref="A1:A6000"><cfRule type="${type}" priority="${p}" dxfId="0">${body}</cfRule></conditionalFormatting>`;
    const after = [
      `<mergeCells>${["C", "D", "E", "F", "G", "H", "I", "J"].map((c) => `<mergeCell ref="${c}1:${c}1048576"/>`).join("")}</mergeCells>`,
      rule("aboveAverage", "", 1), ...[2, 3, 4].map((p) => rule("expression", "<formula>COUNTIF($A$1:$A$6000,A1)&gt;1</formula>", p)),
      `<hyperlinks>${Array.from({ length: 6000 }, (_, i) => `<hyperlink ref="A${i + 1}" location="A${6000 - i}"/>`).join("")}</hyperlinks>`, MARGINS,
    ].join("");
    const { report } = await convert(tiny([{ rows, after }], { styles: `<cellXfs><xf/></cellXfs><dxfs><dxf><font><b/></font></dxf></dxfs>` }));
    expect(report).toMatchObject({ rules: 0, damaged: 0 });
    expect(report.pages).toBeGreaterThan(100);
  }, 15_000);
});
