// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { posix, resolve } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { figureRegions, isColumnPage, pdfToDocx, type DocxDocLike, type DocxOptions, type DocxPageLike } from "./convert";
import { fontInfo } from "./fonts";
import { itemColors, readGraphics } from "./graphics";
import { hyphenatedCompounds, keepHyphenRule } from "./hyphens";
import { linkPieces, readLinks } from "./links";
import { esc, writeDocx, type DocModel } from "./ooxml";
import { encodePng } from "./png";
import { findTables, mergeSegments } from "./tables";
import { joinLine } from "../markdown/structure";
import type { Line, TextPiece } from "../markdown/types";

const ROOT = resolve(__dirname, "../../..");
// jsdom (the test environment of the other suites) parses the XML; pdf.js needs this file in node.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as { JSDOM: new () => { window: { DOMParser: typeof globalThis.DOMParser } } };
const { DOMParser } = new JSDOM().window;

/* ------------------------------------------------------------------------------------------------ */
/* Package checks: the parts Word needs, well-formed XML, every relationship and id resolving.       */

const REQUIRED = [
  "[Content_Types].xml",
  "_rels/.rels",
  "docProps/core.xml",
  "word/document.xml",
  "word/styles.xml",
  "word/numbering.xml",
  "word/settings.xml",
  "word/_rels/document.xml.rels",
];

function parse(name: string, text: string): Document {
  const xml = new DOMParser().parseFromString(text, "application/xml");
  if (xml.getElementsByTagName("parsererror").length) throw new Error(`${name} is not well-formed XML`);
  return xml;
}

const attr = (el: Element, name: string) => el.getAttribute(name) ?? "";
const all = (doc: Document, tag: string) => [...doc.getElementsByTagName(tag)];

/** Unzips a .docx, checks it and returns its parts as text (XML) or bytes (media). */
function checkPackage(bytes: Uint8Array): Record<string, string> {
  const files = unzipSync(bytes);
  const names = Object.keys(files);
  for (const part of REQUIRED) expect(names, part).toContain(part);
  const text: Record<string, string> = {};
  const xml: Record<string, Document> = {};
  for (const n of names)
    if (/\.(xml|rels)$/.test(n)) {
      text[n] = strFromU8(files[n]);
      xml[n] = parse(n, text[n]);
    }

  // Content types: every override names a part, every part has a type.
  const types = xml["[Content_Types].xml"];
  const overrides = all(types, "Override").map((o) => attr(o, "PartName").slice(1));
  const defaults = new Set(all(types, "Default").map((d) => attr(d, "Extension")));
  for (const o of overrides) expect(names, `override ${o}`).toContain(o);
  for (const n of names) expect(overrides.includes(n) || defaults.has(n.split(".").pop()!), `content type of ${n}`).toBe(true);

  // Relationships: unique ids, internal targets exist, external ones are marked so.
  const relIds: Record<string, Set<string>> = {};
  for (const n of names.filter((x) => x.endsWith(".rels"))) {
    const dir = posix.dirname(posix.dirname(n));
    const ids = new Set<string>();
    for (const r of all(xml[n], "Relationship")) {
      const id = attr(r, "Id");
      expect(ids.has(id), `duplicate ${id} in ${n}`).toBe(false);
      ids.add(id);
      if (attr(r, "TargetMode") === "External") expect(attr(r, "Target")).toMatch(/^(https?:|mailto:)/);
      else expect(names, `${n} -> ${attr(r, "Target")}`).toContain(posix.normalize(posix.join(dir === "." ? "" : dir, attr(r, "Target"))));
    }
    relIds[n] = ids;
  }

  // The body: every r:id / r:embed resolves, drawing ids are unique, lists exist.
  const docRels = relIds["word/_rels/document.xml.rels"];
  for (const part of ["word/document.xml", "word/header1.xml", "word/footer1.xml"].filter((p) => text[p])) {
    for (const m of text[part].matchAll(/r:(?:id|embed)="([^"]+)"/g)) expect(docRels.has(m[1]), `${part} ${m[1]}`).toBe(true);
  }
  const doc = xml["word/document.xml"];
  const drawingIds = all(doc, "wp:docPr").map((d) => attr(d, "id"));
  expect(new Set(drawingIds).size).toBe(drawingIds.length);
  const nums = new Set(all(xml["word/numbering.xml"], "w:num").map((n) => attr(n, "w:numId")));
  for (const n of all(doc, "w:numId")) expect(nums.has(attr(n, "w:val")), `numId ${attr(n, "w:val")}`).toBe(true);
  const styles = new Set(all(xml["word/styles.xml"], "w:style").map((s) => attr(s, "w:styleId")));
  for (const s of [...all(doc, "w:pStyle"), ...all(doc, "w:rStyle")]) expect(styles.has(attr(s, "w:val")), `style ${attr(s, "w:val")}`).toBe(true);
  // The body ends with the section properties.
  const body = doc.getElementsByTagName("w:body")[0];
  expect(body.lastElementChild?.tagName).toBe("w:sectPr");
  return text;
}

/* ------------------------------------------------------------------------------------------------ */

async function convertFixture(name: string, options: Partial<DocxOptions> = {}) {
  const data = new Uint8Array(readFileSync(resolve(ROOT, "e2e/fixtures", name)));
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, standardFontDataUrl: `${resolve(ROOT, "node_modules/pdfjs-dist/standard_fonts")}/` }).promise;
  try {
    return await pdfToDocx(doc as unknown as DocxDocLike, { OPS: pdfjs.OPS as unknown as Record<string, number>, yieldToUi: async () => {}, ...options });
  } finally {
    await doc.destroy();
  }
}

/** The text of every paragraph with the given style. */
const styled = (xml: string, style: string) =>
  [...xml.matchAll(new RegExp(`<w:p><w:pPr><w:pStyle w:val="${style}"/>.*?</w:p>`, "g"))].map((m) => [...m[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(""));

describe("pdfToDocx on word-report.pdf (python-docx, LibreOffice)", () => {
  it("writes a valid package with headings, lists, a table, a picture, a link and a page-number footer", async () => {
    const res = await convertFixture("word-report.pdf");
    expect(res).toMatchObject({ pages: 2, tables: 1, images: 1, empty: false });
    const parts = checkPackage(res.bytes);
    const xml = parts["word/document.xml"];
    // Title, then the Heading 1 and Heading 2 sections a level down.
    expect(styled(xml, "Heading1")).toEqual(["Quarterly Report"]);
    expect(styled(xml, "Heading2")).toEqual(["Summary", "Results by region", "Outlook"]);
    expect(styled(xml, "Heading3")).toEqual(["Decisions"]);
    // A numbered list (decimal) and a bulleted one.
    const numbering = parts["word/numbering.xml"];
    expect(numbering).toContain('w:val="decimal"');
    expect(numbering).toContain('w:val="bullet"');
    expect(styled(xml, "ListParagraph")).toEqual(
      expect.arrayContaining(["Open a second warehouse in the spring.", "Carrier prices", "Staffing in the summer"]),
    );
    // The ruled table, its header row bold.
    expect(xml.match(/<w:tbl>/g)).toHaveLength(1);
    expect(xml).toMatch(/<w:tc>.*?<w:b\/>.*?Region<\/w:t>/);
    // The chart, as an inline picture.
    expect(xml).toMatch(/<wp:inline [^>]*>.*?<a:blip r:embed="rIdImg1"\/>/);
    expect(Object.keys(unzipSync(res.bytes)).some((n) => /^word\/media\/image1\.(png|jpg)$/.test(n))).toBe(true);
    // The web link: only the linked words, styled as a link.
    expect(parts["word/_rels/document.xml.rels"]).toContain('Target="https://example.com/report" TargetMode="External"');
    expect(xml).toMatch(/<w:hyperlink r:id="rIdLink1" w:history="1"><w:r><w:rPr><w:rStyle w:val="Hyperlink"\/>.*?<w:t xml:space="preserve">example\.com\/report<\/w:t><\/w:r><\/w:hyperlink>/);
    // The "Page n" footer is a PAGE field, not text in the body.
    expect(parts["word/footer1.xml"]).toContain(" PAGE ");
    expect(xml).not.toMatch(/>Page \d</);
    // Page breaks are off by default.
    expect(xml).not.toContain("<w:pageBreakBefore/>");
  });

  it("follows the options: page breaks, no tables, no images", async () => {
    const breaks = checkPackage((await convertFixture("word-report.pdf", { pageBreaks: true })).bytes)["word/document.xml"];
    expect(breaks).toContain("<w:pageBreakBefore/>");

    const plain = await convertFixture("word-report.pdf", { tables: false, images: false });
    expect(plain).toMatchObject({ tables: 0, images: 0 });
    const xml = checkPackage(plain.bytes)["word/document.xml"];
    expect(xml).not.toContain("<w:tbl>");
    expect(xml).not.toContain("<w:drawing>");
    // The table's text is still there, as paragraphs.
    expect(xml).toContain("Region");
    expect(xml).toContain("61,577");
  });
});

describe("pdfToDocx on word-invoice.pdf", () => {
  it("keeps the shaded header row, right-aligned amounts and the logo", async () => {
    const res = await convertFixture("word-invoice.pdf");
    expect(res).toMatchObject({ pages: 1, tables: 1, images: 1 });
    const xml = checkPackage(res.bytes)["word/document.xml"];
    expect(xml).toContain('w:fill="D9E2F3"');
    expect(xml).toMatch(/<w:jc w:val="right"\/><\/w:pPr><w:r>(<w:rPr>.*?<\/w:rPr>)?<w:t xml:space="preserve">516\.00<\/w:t>/);
    expect(xml).toMatch(/<w:jc w:val="right"\/><\/w:pPr><w:r><w:rPr>(<w:rFonts [^>]*\/>)?<w:b\/>.*?INVOICE/);
    expect(xml).toContain('w:color w:val="555555"');
  });
});

describe("pdfToDocx on markdown-sample.pdf", () => {
  it("writes headings, numbered and bulleted lists and the page geometry", async () => {
    const res = await convertFixture("markdown-sample.pdf");
    const parts = checkPackage(res.bytes);
    const xml = parts["word/document.xml"];
    expect(xml).toContain('<w:pStyle w:val="Heading1"/>');
    expect(xml).toContain("Markdown Sample");
    expect(xml).toMatch(/<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="\d+"\/><\/w:numPr>/);
    expect(xml).toContain("<w:pgSz ");
    expect(parts["word/numbering.xml"]).toContain('w:val="decimal"');
    // "con-" + "vert": no compound "con-vert" elsewhere, so the word is joined.
    expect(xml).toContain("should convert them");
    // Page 3 is set in two columns: a continuous two-column section after a one-column section for
    // pages 1 and 2, closed by an empty continuous section (so the columns are balanced), the paragraph
    // read down the left column and on into the right one in one piece.
    expect(xml).toMatch(
      /<w:cols w:space="708"\/><\/w:sectPr>.*<w:type w:val="continuous"\/>[^]*?<w:cols w:num="2" w:space="\d+"\/><\/w:sectPr><\/w:pPr>.*?<\/w:p>(<w:p><\/w:p>)?<w:sectPr>.*<w:type w:val="continuous"\/>.*<w:cols w:space="708"\/><\/w:sectPr><\/w:body>/,
    );
    const text = xml.replace(/<w:br\/>/g, " ").replace(/<[^>]+>/g, "");
    expect(text).toContain("Left column text is read first, from the top of the column down to its very last line, and only then does the reader move on to the right column, which carries on");
    // A short last page does not shrink the text area: the bottom margin is at most 72 pt or the top one.
    expect(Number(/w:bottom="(\d+)"/.exec(xml)![1])).toBeLessThanOrEqual(Math.max(1440, Number(/w:top="(\d+)"/.exec(xml)![1])));
  });

  it("reports a scan (no text) as empty, with no document", async () => {
    const res = await convertFixture("compare-scan.pdf");
    expect(res.empty).toBe(true);
    expect(res.bytes.length).toBe(0);
  });

  it("stops when cancelled", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(convertFixture("markdown-sample.pdf", { signal: ctrl.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});

/* ------------------------------------------------------------------------------------------------ */

const MODEL: DocModel = {
  sections: [
    {
      props: { width: 595, height: 842, margins: { top: 72, right: 72, bottom: 72, left: 72, header: 36, footer: 36 } },
      content: [
        { kind: "p", style: "Heading1", runs: [{ text: "Title & <more>" }] },
        { kind: "p", runs: [{ text: "See " }, { text: "the site", link: "https://example.com/?a=1&b=2" }, { text: " and " }, { text: "again", link: "https://example.com/?a=1&b=2" }] },
        { kind: "p", runs: [{ text: "", breakBefore: "column" }], image: { media: 0, width: 100, height: 50 } },
        { kind: "p", style: "ListParagraph", num: { id: 1, level: 0 }, runs: [{ text: "One" }] },
        { kind: "tbl", widths: [100, 100], borders: "all", rows: [[{ span: 1, paragraphs: [] }, { span: 1, fill: "d9e2f3", paragraphs: [{ kind: "p", runs: [{ text: "x" }] }] }]] },
        { kind: "p", runs: [], image: { media: 0, width: 10, height: 10 } },
      ],
    },
  ],
  media: [{ bytes: encodePng(1, 1, 2, new Uint8Array([0, 0, 0])), ext: "png" }],
  lists: [{ format: "decimal", pattern: "%1.", start: 1 }],
  defaults: { font: "Arial", size: 11 },
  headings: [{ size: 20, bold: true }],
  header: "Running head",
  footer: { pageNumber: true, align: "center" },
  title: "Title",
};

describe("writeDocx", () => {
  it("writes a package that resolves: parts, content types, relationships, styles, lists, drawings", async () => {
    const parts = checkPackage(await writeDocx(MODEL));
    const xml = parts["word/document.xml"];
    expect(xml).toContain("Title &amp; &lt;more&gt;");
    // One relationship per address, used by both links; the address escaped.
    expect(parts["word/_rels/document.xml.rels"].match(/relationships\/hyperlink/g)).toHaveLength(1);
    expect(parts["word/_rels/document.xml.rels"]).toContain('Target="https://example.com/?a=1&amp;b=2"');
    expect(xml.match(/<w:hyperlink r:id="rIdLink1"/g)).toHaveLength(2);
    // A column break carried by a picture paragraph comes before the picture.
    expect(xml).toMatch(/<w:br w:type="column"\/>.*?<w:drawing>/);
    expect(xml.match(/<wp:docPr id="(\d+)"/g)).toEqual(['<wp:docPr id="1"', '<wp:docPr id="2"']);
    expect(xml).toContain('w:fill="D9E2F3"');
    expect(parts["word/styles.xml"]).toContain('w:styleId="Hyperlink"');
    expect(parts["word/header1.xml"]).toContain("Running head");
  });

  it("numbers drawings from 1 in every document", async () => {
    const a = strFromU8(unzipSync(await writeDocx(MODEL))["word/document.xml"]);
    const b = strFromU8(unzipSync(await writeDocx(MODEL))["word/document.xml"]);
    expect(a).toBe(b);
  });
});

describe("esc", () => {
  it("escapes markup and drops characters XML forbids", () => {
    expect(esc("a<b & \u0001c\"")).toBe("a&lt;b &amp; c&quot;");
    expect(esc("x\uD800y")).toBe("xy");
  });
});

describe("fontInfo", () => {
  it("reads weight, slant and a Word family from PostScript names", () => {
    expect(fontInfo("ABCDEF+Arial-BoldMT")).toMatchObject({ family: "Arial", bold: true, italic: false });
    expect(fontInfo("NimbusRomNo9L-Medi")).toMatchObject({ family: "Times New Roman", bold: true });
    expect(fontInfo("XYZABC+CMTI10")).toMatchObject({ family: "Times New Roman", italic: true });
    expect(fontInfo("BAAAAA+Caladea-Bold")).toMatchObject({ family: "Cambria", bold: true });
    expect(fontInfo("CAAAAA+Carlito-Italic")).toMatchObject({ family: "Calibri", italic: true, bold: false });
    expect(fontInfo("OpenSans-SemiboldItalic")).toMatchObject({ family: "Open Sans", bold: true, italic: true });
    expect(fontInfo("Courier")).toMatchObject({ family: "Courier New", mono: true });
    expect(fontInfo(undefined)).toMatchObject({ family: "Times New Roman", bold: false });
  });
});

describe("encodePng", () => {
  it("writes a PNG signature and drops an opaque alpha channel", () => {
    const png = encodePng(1, 1, 3, new Uint8Array([255, 0, 0, 255]));
    expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png[25]).toBe(2); // colour type RGB
    expect(encodePng(1, 1, 3, new Uint8Array([255, 0, 0, 128]))[25]).toBe(6); // RGBA kept
  });
});

/* ------------------------------------------------------------------------------------------------ */

const OPS = pdfjs.OPS as unknown as Record<string, number>;
const GEOMETRY = { view: [0, 0, 200, 100] as [number, number, number, number], rotate: 0 };

describe("readGraphics and itemColors", () => {
  it("finds rules, fills, images and the colour of each glyph", () => {
    const ops = {
      fnArray: [OPS.setFillRGBColor, OPS.constructPath, OPS.fill, OPS.constructPath, OPS.stroke, OPS.transform, OPS.paintImageXObject, OPS.setFillRGBColor, OPS.showText],
      argsArray: [
        [255, 0, 0],
        [[OPS.rectangle], [10, 10, 50, 20]],
        null,
        [[OPS.moveTo, OPS.lineTo], [10, 50, 150, 50]],
        null,
        [40, 0, 0, 20, 100, 60],
        ["img_p0_1"],
        [0, 0, 255],
        [[{ unicode: "H" }, { unicode: "i" }]],
      ],
    };
    const g = readGraphics(ops, OPS, GEOMETRY);
    expect(g.fills).toEqual([{ x0: 10, y0: 70, x1: 60, y1: 90, color: "ff0000" }]);
    expect(g.segments).toContainEqual({ dir: "h", at: 50, from: 10, to: 150, width: 1 });
    expect(g.images).toEqual([{ x0: 100, y0: 20, x1: 140, y1: 40, id: "img_p0_1" }]);
    expect(g.glyphs).toBe("Hi");
    // Black text is left without a colour; a blue item takes the colour of its glyphs.
    expect(itemColors([{ str: "Hi" }], g)).toEqual(["0000ff"]);
    expect(itemColors([{ str: "Hi" }], { glyphs: "Hi", glyphColors: ["000000", "000000"] })).toEqual([undefined]);
  });

  it("joins curved paths into one figure region", () => {
    const art = [0, 1, 2].map((i) => ({ x0: 100 + i * 40, y0: 100, x1: 135 + i * 40, y1: 200 }));
    const regions = figureRegions(art, [], { width: 595, height: 842 });
    expect(regions).toEqual([{ x0: 96, y0: 96, x1: 219, y1: 204 }]);
    expect(figureRegions(art.slice(0, 2), [], { width: 595, height: 842 })).toEqual([]);
  });
});

const piece = (str: string, x: number, y: number, width = str.length * 5, size = 10): TextPiece => ({ str, x, y, width, size });

describe("findTables", () => {
  it("reads a ruled grid into cells, with a shaded header", () => {
    const h = [20, 40, 60].map((at) => ({ dir: "h" as const, at, from: 10, to: 210, width: 0.5 }));
    const v = [10, 110, 210].map((at) => ({ dir: "v" as const, at, from: 20, to: 60, width: 0.5 }));
    const pieces = [piece("Name", 15, 35), piece("Qty", 115, 35), piece("Drill", 15, 55), piece("4", 115, 55), piece("Below", 15, 90)];
    const { tables, rest } = findTables(pieces, [...h, ...v], [{ x0: 10, y0: 20, x1: 210, y1: 40, color: "d9e2f3" }], { width: 595, height: 842 });
    expect(tables).toHaveLength(1);
    const t = tables[0];
    expect(t).toMatchObject({ rows: 2, cols: [10, 110, 210], ruled: true });
    expect(t.cells.map((c) => c.pieces.map((p) => p.str).join(""))).toEqual(["Name", "Qty", "Drill", "4"]);
    expect(t.cells[0].fill).toBe("d9e2f3");
    expect(rest.map((p) => p.str)).toEqual(["Below"]);
  });

  it("reads a table with horizontal rules only (booktabs) by its column gaps", () => {
    const h = [100, 115, 160].map((at) => ({ dir: "h" as const, at, from: 50, to: 300, width: 0.5 }));
    const rows = [112, 130, 145, 157];
    const pieces = rows.flatMap((y, i) => [piece(`Row${i}`, 55, y), piece(`${i * 10}`, 200, y)]);
    const { tables } = findTables(pieces, h, [], { width: 595, height: 842 });
    expect(tables).toHaveLength(1);
    expect(tables[0]).toMatchObject({ ruled: false, rows: 4 });
    expect(tables[0].cols).toHaveLength(3);
  });

  it("merges collinear rule pieces", () => {
    const segs = [
      { dir: "h" as const, at: 10, from: 0, to: 50, width: 1 },
      { dir: "h" as const, at: 10.5, from: 50, to: 90, width: 1 },
    ];
    expect(mergeSegments(segs, "h")).toEqual([{ dir: "h", at: 10, from: 0, to: 90, width: 1 }]);
  });
});

describe("links", () => {
  it("reads web links (not links inside the PDF) in visible page space", () => {
    const links = readLinks(
      [
        { subtype: "Link", rect: [10, 60, 80, 75], url: "https://example.com/" },
        { subtype: "Link", rect: [10, 20, 80, 35], dest: "section1" },
        { subtype: "Link", rect: [10, 20, 80, 35], url: "javascript:alert(1)" },
        { subtype: "Text", rect: [0, 0, 1, 1] },
      ],
      GEOMETRY,
    );
    expect(links).toEqual([{ x0: 10, x1: 80, y0: 25, y1: 40, url: "https://example.com/" }]);
  });

  it("cuts a piece at the edges of the link, on word boundaries", () => {
    // "visit example.com today": 23 characters, 5 pt each; the link covers "example.com" (x 40 to 95).
    const p = piece("visit example.com today", 0, 38);
    const out = linkPieces([p], [{ x0: 31, x1: 96, y0: 25, y1: 40, url: "https://example.com/" }]);
    expect(out.map((q) => [q.str, q.link])).toEqual([
      ["visit ", undefined],
      ["example.com", "https://example.com/"],
      [" today", undefined],
    ]);
    expect(out[1].x).toBe(30);
    expect(out[1].width).toBe(55);
    // A piece away from every link is left alone.
    expect(linkPieces([piece("elsewhere", 0, 90)], [{ x0: 0, x1: 100, y0: 25, y1: 40, url: "https://example.com/" }])[0].link).toBeUndefined();
  });
});

describe("the hyphen rule", () => {
  const line = { softHyphen: false } as Line;
  const keep = keepHyphenRule(hyphenatedCompounds(["a well-known fact", "state-of-the-art tools", "co-op", "end of line well-"]));

  it("collects the compounds written with a hyphen inside a line", () => {
    expect([...hyphenatedCompounds(["a well-known, state-of-the-art tool", "cut-"])]).toEqual(["well-known", "state-of", "of-the", "the-art"]);
  });

  it("keeps a hard hyphen before a word when the compound appears elsewhere", () => {
    expect(joinLine("a well-", line, "known fact", keep)).toBe("a well-known fact");
    expect(joinLine("a well‐", line, "known fact", keep)).toBe("a well‐known fact");
    expect(joinLine("the state-", line, "of the art", keep)).toBe("the state-of the art");
  });

  it("joins otherwise: unknown compound, left part under 3 letters, soft hyphen, capital", () => {
    expect(joinLine("an exam-", line, "ple here", keep)).toBe("an example here");
    expect(joinLine("a co-", line, "op", keep)).toBe("a coop");
    expect(joinLine("well­", { softHyphen: true } as Line, "known", keep)).toBe("well­known");
    expect(joinLine("Paris-", line, "Saclay", keep)).toBe("Paris-Saclay");
    // Markdown (no rule) always joins before lowercase.
    expect(joinLine("a well-", line, "known fact")).toBe("a wellknown fact");
  });
});

/* ------------------------------------------------------------------------------------------------ */

/**
 * A one-page document built by hand: a paragraph, then a chart drawn with 4 curved paths (x 100 to
 * 400, y 300 to 500 from the bottom) labelled "Revenue axis" inside it, then a closing line.
 */
function chartDoc(): DocxDocLike & { released: number } {
  const item = (str: string, x: number, y: number) => ({ str, transform: [11, 0, 0, 11, x, y], width: str.length * 5.5, height: 11, fontName: "f1" });
  const curve = (x: number) => [[OPS.moveTo, OPS.curveTo], [x, 300, x + 20, 500, x + 60, 450, x + 70, 320]];
  const fnArray: number[] = [];
  const argsArray: unknown[] = [];
  for (const x of [100, 180, 260, 330]) {
    fnArray.push(OPS.constructPath, OPS.stroke);
    argsArray.push(curve(x), null);
  }
  const store = { get: (_id: string, cb: (d: unknown) => void) => cb({ name: "Helvetica" }) };
  const page: DocxPageLike = {
    view: [0, 0, 595, 842],
    rotate: 0,
    getTextContent: async () => ({
      items: [item("The figure below shows the revenue of the year.", 72, 700), item("Revenue axis", 200, 400), item("The text goes on after the figure.", 72, 200)],
    }),
    getOperatorList: async () => ({ fnArray, argsArray }),
    objs: store,
    commonObjs: store,
  };
  const doc = { numPages: 1, released: 0, getPage: async () => page };
  return doc;
}

describe("figures", () => {
  const run = async (renderRegion: DocxOptions["renderRegion"]) => {
    const doc = chartDoc();
    const res = await pdfToDocx(doc, { OPS, yieldToUi: async () => {}, renderRegion, releasePage: () => doc.released++ });
    return { res, doc, xml: checkPackage(res.bytes)["word/document.xml"] };
  };

  it("become a picture, their labels leave the flow, and the page render is released", async () => {
    const { res, doc, xml } = await run(async () => encodePng(1, 1, 2, new Uint8Array([255, 255, 255])));
    expect(res.images).toBe(1);
    expect(xml).toContain("<w:drawing>");
    expect(xml).not.toContain("Revenue axis");
    expect(xml).toContain("The text goes on after the figure.");
    expect(doc.released).toBe(1);
  });

  it("keep their text when the render fails (null or an error), and the conversion goes on", async () => {
    for (const failing of [async () => null, async () => Promise.reject(new Error("Could not get a 2D canvas context"))]) {
      const { res, doc, xml } = await run(failing);
      expect(res.images).toBe(0);
      expect(xml).not.toContain("<w:drawing>");
      expect(xml).toContain("Revenue axis");
      expect(doc.released).toBe(1);
    }
  });
});

describe("isColumnPage", () => {
  const line = (column: Line["column"], x0: number, x1: number, y: number): Line =>
    ({ page: 0, text: "text", x0, x1, y, size: 10, column, blockLeft: x0, blockRight: x1, zone: null, softHyphen: false, xAt: () => x0 }) as Line;
  const col = (column: Line["column"], x0: number, x1: number, ys: number[]) => ys.map((y) => line(column, x0, x1, y));

  it("needs two columns of similar width side by side", () => {
    // Three lines on each side, side by side: columns (the reviewer's markdown-sample page 3).
    expect(isColumnPage([...col("left", 72, 290, [200, 214, 228]), ...col("right", 320, 540, [200, 214, 228])], 612)).toBe(true);
    // The same lines one block above the other: not columns.
    expect(isColumnPage([...col("left", 72, 290, [100, 114, 128]), ...col("right", 320, 540, [400, 414, 428])], 612)).toBe(false);
    // A narrow right-aligned block (an address) beside the text: not columns.
    expect(isColumnPage([...col("left", 72, 290, [200, 214, 228]), ...col("right", 460, 540, [200, 214, 228])], 612)).toBe(false);
    expect(isColumnPage([...col("left", 72, 290, [200, 214]), ...col("right", 320, 540, [200, 214])], 612)).toBe(false);
  });
});
