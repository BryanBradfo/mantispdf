// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { nodeTools, tinyDeck, toolsBuilt } from "../pptx/nodeTools.testkit";
import { docxToPdf } from "./convert";

const report = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../e2e/fixtures/report.docx", import.meta.url))));
const NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`;

/** The smallest document: `body` on pages of 300 x 200 pt with 20 pt margins, Arial 10 on lines of 20 pt. */
const PAGE = `<w:pgSz w:w="6000" w:h="4000"/><w:pgMar w:top="400" w:right="400" w:bottom="400" w:left="400" w:header="100" w:footer="100" w:gutter="0"/>`;
function tiny(body: string, extra: Record<string, string> = {}, sect = PAGE): Uint8Array {
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const rels = (items: [string, string][]) => `<Relationships>${items.map(([t, to], i) => `<Relationship Id="r${i}" Type="${REL}/${t}" Target="${to}"/>`).join("")}</Relationships>`;
  const styles = `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:line="400" w:lineRule="exact"/></w:pPr></w:pPrDefault></w:docDefaults>${extra.styles ?? ""}</w:styles>`;
  return zipSync({
    "_rels/.rels": strToU8(rels([["officeDocument", "word/document.xml"]])),
    "word/_rels/document.xml.rels": strToU8(rels([["styles", "styles.xml"], ["numbering", "numbering.xml"]])),
    "word/styles.xml": strToU8(styles),
    "word/numbering.xml": strToU8(`<w:numbering ${NS}>${extra.numbering ?? ""}</w:numbering>`),
    "word/document.xml": strToU8(`<w:document ${NS}><w:body>${body}<w:sectPr>${sect}</w:sectPr></w:body></w:document>`),
  });
}
const p = (text: string, props = "") => `<w:p><w:pPr>${props}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const lines = (n: number, name = "line") => Array.from({ length: n }, (_, i) => p(`${name} ${i + 1}`)).join("");

const convert = async (data: Uint8Array) => docxToPdf(data, await nodeTools());
const open = (pdf: Uint8Array) => getDocument({ data: pdf.slice(), useSystemFonts: false }).promise;
type Doc = Awaited<ReturnType<typeof open>>;
interface Piece { str: string; x: number; y: number }
/** The text of a page with its place, y down from the top. */
async function pieces(doc: Doc, n: number): Promise<Piece[]> {
  const page = await doc.getPage(n);
  const list: Piece[] = [];
  for (const i of (await page.getTextContent()).items) if ("str" in i && i.str.trim()) list.push({ str: i.str, x: i.transform[4], y: page.view[3] - i.transform[5] });
  return list;
}
const textOf = async (doc: Doc, n: number) => (await pieces(doc, n)).map((i) => i.str).join(" ").replace(/\s+/g, " ");
async function pagesOf(data: Uint8Array): Promise<string[]> {
  const doc = await open((await convert(data)).pdf);
  return Promise.all(Array.from({ length: doc.numPages }, (_, i) => textOf(doc, i + 1)));
}

describe.runIf(toolsBuilt)("docxToPdf", () => {
  it("lays out a report: text, list, table, note, header, page numbers, links, bookmarks, and what was lost", async () => {
    const { pdf, report: r } = await convert(report);
    expect(r).toMatchObject({ pages: 3, pictures: 1, shapes: 0, fonts: ["Comic Sans MS"], missing: [], changes: true });
    expect(r.ratios.map((v) => v.toFixed(3))).toEqual([(8.5 / 11).toFixed(3), (8.5 / 11).toFixed(3), (11 / 8.5).toFixed(3)]);
    const doc = await open(pdf);
    expect((await doc.getPage(3)).view).toEqual([0, 0, 792, 612]);
    const first = await textOf(doc, 1);
    for (const words of ["Annual report", "very good", "1.", "Sales grew", "2.", "Region", "55", "A new word", "Before tax.", "Mantis Ltd", "Page 1 of 3"]) expect(first).toContain(words);
    expect(first).not.toContain("old");
    expect(await textOf(doc, 2)).toContain("Details");
    expect(await textOf(doc, 3)).toContain("Page 3 of 3");
    expect((await doc.getOutline()).map((o) => o.title)).toEqual(["Annual report", "Details", "Appendix"]);
    const links = await (await doc.getPage(1)).getAnnotations();
    expect(links.find((a) => a.url)?.url).toBe("https://example.com/report");
    expect(await doc.getPageIndex((links.find((a) => a.dest)!.dest as [{ num: number; gen: number }])[0])).toBe(2);
  });

  it("fills each page, and keeps two lines of a paragraph together", async () => {
    // 160 pt between the margins: eight lines.
    expect((await pagesOf(tiny(lines(8)))).length).toBe(1);
    expect((await pagesOf(tiny(lines(9))))[1]).toBe("line 9");
    const three = p("words ".repeat(26).trim());
    const pages = await pagesOf(tiny(lines(7) + three));
    expect(pages[0]).not.toContain("words");
  });

  it("keeps a heading with what follows, and breaks where asked", async () => {
    const pages = await pagesOf(tiny(lines(7) + p("Heading", "<w:keepNext/>") + p("after") + p("alone", "<w:pageBreakBefore/>")));
    expect(pages[1]).toBe("Heading after");
    expect(pages[2]).toBe("alone");
  });

  it("gives the empty paragraph that ends a section no page of its own", async () => {
    const end = `<w:p><w:pPr><w:sectPr>${PAGE}</w:sectPr></w:pPr></w:p>`;
    expect(await pagesOf(tiny(lines(8) + end + p("next")))).toHaveLength(2);
  });

  it("places indents, alignment and tab stops", async () => {
    const doc = await open((await convert(tiny(p("left") + p("in", `<w:ind w:left="1000"/>`) + p("right", `<w:jc w:val="right"/>`) + `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="2000"/></w:tabs></w:pPr><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t></w:r></w:p>`))).pdf);
    const at = Object.fromEntries((await pieces(doc, 1)).map((i) => [i.str, i]));
    expect(at.left.x).toBeCloseTo(20, 0);
    expect(at.in.x).toBeCloseTo(70, 0);
    expect(at.right.x).toBeGreaterThan(250);
    expect(at.b.x).toBeCloseTo(120, 0);
    expect(at.in.y - at.left.y).toBeCloseTo(20, 1);
  });

  it("numbers lists on several levels", async () => {
    const lvl = (i: number, text: string) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${i ? "lowerLetter" : "upperRoman"}"/><w:lvlText w:val="${text}"/></w:lvl>`;
    const numbering = `<w:abstractNum w:abstractNumId="0">${lvl(0, "%1.")}${lvl(1, "%1.%2)")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`;
    const item = (level: number) => p("x", `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`);
    const [text] = await pagesOf(tiny(item(0) + item(1) + item(1) + item(0) + item(1), { numbering }));
    expect(text.replace(/ x/g, "").split(" ")).toEqual(["I.", "I.a)", "I.b)", "II.", "II.a)"]);
  });

  it("repeats the header row of a table on each page", async () => {
    const row = (text: string, head = "") => `<w:tr><w:trPr>${head}</w:trPr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc></w:tr>`;
    const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${row("Head", "<w:tblHeader/>")}${Array.from({ length: 10 }, (_, i) => row(`r${i}`)).join("")}</w:tbl>`;
    const pages = await pagesOf(tiny(table + p("end")));
    expect(pages).toHaveLength(2);
    expect(pages[1]).toMatch(/^Head r7 r8 r9 end$/);
  });

  it("flows text down the columns", async () => {
    const doc = await open((await convert(tiny(lines(10), {}, `${PAGE}<w:cols w:num="2" w:space="400"/>`))).pdf);
    const at = Object.fromEntries((await pieces(doc, 1)).map((i) => [i.str, i]));
    expect(at["line 9"].x).toBeCloseTo(20 + 120 + 20, 0);
    expect(at["line 9"].y).toBeCloseTo(at["line 1"].y, 1);
  });

  const square = (body = "") =>
    `<w:r><w:pict><v:rect xmlns:v="urn:schemas-microsoft-com:vml" style="position:absolute;margin-left:0;margin-top:0;width:60pt;height:40pt;mso-position-vertical-relative:margin;mso-position-horizontal-relative:margin">${body}<w10:wrap xmlns:w10="urn:schemas-microsoft-com:office:word" type="square"/></v:rect></w:pict></w:r>`;
  const under = PAGE + `<w:type w:val="continuous"/>`;
  const ends = (sect: string) => `<w:p><w:pPr><w:sectPr>${sect}</w:sectPr></w:pPr></w:p>`;

  it("keeps every section of a page when an object pushes text already placed", async () => {
    const [text] = await pagesOf(tiny(p("title") + ends(PAGE) + p("body") + `<w:p>${square()}<w:r><w:t>anchor</w:t></w:r></w:p>` + p("more") + ends(under) + p("references"), {}, under));
    for (const word of ["title", "body", "anchor", "more", "references"]) expect(text).toContain(word);
  });

  it("loses no text to a deleted paragraph mark, a field without end, or ruby", async () => {
    const deleted = p("kept", `<w:rPr><w:del w:id="1" w:author="a"/></w:rPr>`);
    const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${p("cell")}</w:tc></w:tr></w:tbl>`;
    const [marks] = await pagesOf(tiny(deleted + table + p("after") + deleted));
    expect(marks).toBe("kept cell after kept");
    const open = `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r></w:p>`;
    expect((await pagesOf(tiny(open + p("one") + p("two"))))[0]).toBe("one two");
    const ruby = `<w:p><w:r><w:ruby><w:rt><w:r><w:t>small</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>base</w:t></w:r></w:rubyBase></w:ruby></w:r></w:p>`;
    expect((await pagesOf(tiny(ruby)))[0]).toBe("base");
  });

  it("lays out a very long paragraph, with and without breaks", async () => {
    const small = `<w:pgSz w:w="12000" w:h="16000"/><w:pgMar w:top="400" w:right="400" w:bottom="400" w:left="400"/>`;
    const log = `<w:p><w:r>${"<w:t>a line of a long log, pasted</w:t><w:br/>".repeat(7500)}<w:t>THE END</w:t></w:r></w:p>`;
    const pages = await pagesOf(tiny(log, {}, small));
    expect(pages.length).toBeGreaterThan(190);
    expect(pages[pages.length - 1]).toContain("THE END");
    const words = await convert(tiny(p("word ".repeat(50_000) + "LAST"), {}, small));
    expect(words.report.pages).toBeGreaterThan(20);
  }, 30_000);

  it("reports progress: pages laid out, then drawn", async () => {
    const seen: string[] = [];
    await docxToPdf(tiny(lines(9)), { ...(await nodeTools()), progress: (d, t) => seen.push(`${d}/${t}`) });
    expect(seen).toEqual(["1/0", "2/0", "0/2", "1/2", "2/2"]);
  });

  it("names the problem of a file it cannot convert", async () => {
    const wide = (s: string) => [...s].flatMap((c) => [c.charCodeAt(0), 0]);
    const cfb = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    const cases: [Uint8Array, string][] = [
      [new Uint8Array([...cfb, ...wide("WordDocument")]), "legacy"],
      [new Uint8Array([...cfb, ...wide("EncryptionInfo"), ...wide("EncryptedPackage")]), "encrypted"],
      [new Uint8Array([1, 2, 3]), "wrongType"],
      [tinyDeck([""]), "wrongType"],
    ];
    for (const [data, problem] of cases) await expect(convert(data), problem).rejects.toMatchObject({ problem });
  });
});
