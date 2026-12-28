// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { pptxToPdf } from "./convert";
import { nodeTools, shape, tinyDeck, toolsBuilt } from "./nodeTools.testkit";

const slides = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../e2e/fixtures/slides.pptx", import.meta.url))));
const convert = async (data: Uint8Array, includeHidden = false) => pptxToPdf(data, { includeHidden }, await nodeTools());
const open = (pdf: Uint8Array) => getDocument({ data: pdf.slice(), useSystemFonts: false }).promise;
type Doc = Awaited<ReturnType<typeof open>>;
const textOf = async (doc: Doc, n: number) =>
  (await (await doc.getPage(n)).getTextContent()).items.map((i) => ("str" in i ? i.str : "")).join(" ").replace(/\s+/g, " ");

describe.runIf(toolsBuilt)("pptxToPdf", () => {
  it("writes one page a slide with real text, links, bookmarks and what was lost", async () => {
    const { pdf, report } = await convert(slides);
    expect(report).toMatchObject({ slides: 3, hidden: 1, unreadable: 0, pictures: 1, shapes: 0, fonts: ["Comic Sans MS"], missing: [] });
    expect(report.ratio).toBeCloseTo(16 / 9, 2);
    const doc = await open(pdf);
    expect(doc.numPages).toBe(3);
    const page = await doc.getPage(1);
    expect(page.view.map(Math.round)).toEqual([0, 0, 960, 540]);
    expect(await textOf(doc, 1)).toContain("Quarterly review");
    const sales = await textOf(doc, 2);
    for (const word of ["Sales", "Region", "62 %", "North", "Q3"]) expect(sales).toContain(word);
    expect((await doc.getOutline()).map((o) => o.title)).toEqual(["Quarterly review", "Sales", "Shapes"]);
    expect((await page.getAnnotations()).map((a) => a.url)).toEqual(["https://example.com/report"]);
    const back = (await (await doc.getPage(3)).getAnnotations()).find((a) => a.dest);
    expect(await doc.getPageIndex((back!.dest as [{ num: number; gen: number }])[0])).toBe(0);
  });

  it("adds the hidden slides on request", async () => {
    const { pdf, report } = await convert(slides, true);
    expect(report).toMatchObject({ slides: 4, hidden: 0 });
    expect(await textOf(await open(pdf), 3)).toContain("Backup numbers");
  });

  it("draws a shape where the slide has it, y down", async () => {
    const fill = `<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>`;
    const { pdf } = await convert(tinyDeck([shape(100, 50, 200, 80, fill, "Hello")]));
    const page = await (await open(pdf)).getPage(1);
    const { fnArray } = await page.getOperatorList();
    expect(fnArray).toContain(OPS.constructPath);
    const hello = (await page.getTextContent()).items.find((i) => "str" in i && i.str === "Hello") as { transform: number[] };
    expect(hello.transform[4]).toBeGreaterThan(100);
    expect(hello.transform[4]).toBeLessThan(300);
    // The box spans y 50 to 130 from the top of a 405 pt page.
    expect(hello.transform[5]).toBeGreaterThan(405 - 130);
    expect(hello.transform[5]).toBeLessThan(405 - 50);
  });

  it("reports progress slide by slide", async () => {
    const seen: string[] = [];
    await pptxToPdf(tinyDeck(["", ""]), { includeHidden: false }, { ...(await nodeTools()), progress: (d, t) => seen.push(`${d}/${t}`) });
    expect(seen).toEqual(["0/2", "1/2", "2/2"]);
  });

  it("draws an unknown shape as a box and counts it", async () => {
    const odd = shape(10, 10, 50, 50, `<a:prstGeom prst="noSuchShape"/><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill>`);
    expect((await convert(tinyDeck([odd]))).report.shapes).toBe(1);
  });

  it("keeps the place of a damaged slide and says so", async () => {
    const parts = unzipSync(tinyDeck([shape(0, 0, 300, 50, "", "One"), "", shape(0, 0, 300, 50, "", "Three"), ""]));
    parts["ppt/slides/slide1.xml"] = strToU8("<p:sld><broken");
    delete parts["ppt/slides/slide3.xml"];
    const { pdf, report } = await convert(zipSync(parts));
    expect(report).toMatchObject({ slides: 4, unreadable: 2 });
    const doc = await open(pdf);
    expect(doc.numPages).toBe(4);
    expect(await textOf(doc, 3)).toContain("Three");
  });

  const graphic = (kind: string, inner: string) =>
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="g"/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="6000000" cy="4000000"/></p:xfrm><a:graphic><a:graphicData uri="${kind}">${inner}</a:graphicData></a:graphic></p:graphicFrame>`;
  const withParts = (deck: Uint8Array, extra: Record<string, string>) => zipSync({ ...unzipSync(deck), ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, strToU8(v)])) });
  const rels = (...items: [string, string, string][]) =>
    `<Relationships>${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="x/${type}" Target="${target}"/>`).join("")}</Relationships>`;
  const chart = (plot: string) => `<c:chartSpace><c:chart><c:plotArea>${plot}</c:plotArea></c:chart></c:chartSpace>`;
  const values = (n: number, attrs = "") => `<c:numRef><c:numCache><c:ptCount val="${n}"/>${attrs}${Array.from({ length: Math.max(0, n) }, (_, i) => `<c:pt idx="${i}"><c:v>${(i * 7) % 50}</c:v></c:pt>`).join("")}</c:numCache></c:numRef>`;
  const withChart = (plot: string, more = "") =>
    withParts(tinyDeck([graphic("chart", `<c:chart r:id="c1"/>`) + more]), { "ppt/slides/_rels/slide0.xml.rels": rels(["c1", "chart", "../charts/c.xml"]), "ppt/charts/c.xml": chart(plot) });

  it("stops at a negative axis step and a negative point count", async () => {
    const plot = `<c:barChart><c:ser><c:idx val="0"/><c:val>${values(3)}</c:val></c:ser><c:ser><c:idx val="1"/><c:val>${values(-1)}</c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/></c:catAx><c:valAx><c:axId val="2"/><c:majorUnit val="-1"/></c:valAx>`;
    const { report } = await convert(withChart(plot));
    expect(report.shapes).toBe(0);
  });

  it("draws a chart with more points than a call can take", async () => {
    const ser = Array.from({ length: 7 }, (_, i) => `<c:ser><c:idx val="${i}"/><c:xVal>${values(20_000)}</c:xVal><c:yVal>${values(20_000)}</c:yVal><c:marker><c:symbol val="none"/></c:marker></c:ser>`).join("");
    expect((await convert(withChart(`<c:scatterChart>${ser}</c:scatterChart>`))).report.shapes).toBe(0);
  }, 20_000);

  it("draws 3D charts in relief, not as a loss", async () => {
    const ser = `<c:ser><c:idx val="0"/><c:val>${values(4)}</c:val></c:ser><c:ser><c:idx val="1"/><c:val>${values(4)}</c:val></c:ser>`;
    const size = async (kind: string) => {
      const { pdf, report } = await convert(withChart(`<c:${kind}>${ser}</c:${kind}>`));
      expect(report.shapes, kind).toBe(0);
      const { fnArray } = await (await (await open(pdf)).getPage(1)).getOperatorList();
      return fnArray.filter((f) => f === OPS.constructPath).length;
    };
    for (const kind of ["bar", "area", "line", "pie"]) expect(await size(`${kind}3DChart`), kind).toBeGreaterThan(await size(`${kind}Chart`));
  });

  it("shows the small slices of a pie of pie on their own, linked to it", async () => {
    const plot = (kind: string) => `<c:ofPieChart><c:ofPieType val="${kind}"/><c:ser><c:idx val="0"/><c:val>${values(6)}</c:val></c:ser></c:ofPieChart>`;
    for (const kind of ["pie", "bar"]) {
      const { pdf, report } = await convert(withChart(plot(kind)));
      expect(report.shapes).toBe(0);
      const { fnArray } = await (await (await open(pdf)).getPage(1)).getOperatorList();
      // Two links, the slices with a value (the first is 0), and the gathered one.
      expect(fnArray.filter((f) => f === OPS.constructPath).length, kind).toBeGreaterThanOrEqual(7);
    }
  });

  it("goes on after an element it cannot draw", async () => {
    // Text past what one paragraph may hold.
    const long = shape(0, 0, 700, 100, "", "a ".repeat(110_000));
    const { pdf, report } = await convert(tinyDeck([long + shape(0, 200, 300, 50, "", "After")]));
    expect(report.shapes).toBe(1);
    expect(await textOf(await open(pdf), 1)).toContain("After");
  });

  it("stops at a SmartArt drawing that holds itself", async () => {
    const loop = graphic("diagram", `<dgm:relIds r:dm="none"/>`);
    const deck = withParts(tinyDeck([loop]), {
      "ppt/slides/_rels/slide0.xml.rels": rels(["d", "diagramDrawing", "../diagrams/d.xml"]),
      "ppt/diagrams/d.xml": `<dsp:drawing><dsp:spTree>${shape(0, 0, 100, 40, "", "Inside")}${loop}</dsp:spTree></dsp:drawing>`,
      "ppt/diagrams/_rels/d.xml.rels": rels(["d", "diagramDrawing", "d.xml"]),
    });
    const { pdf, report } = await convert(deck);
    expect(report.shapes).toBe(1);
    expect(await textOf(await open(pdf), 1)).toContain("Inside");
  });

  it("lays out a table whose cells all claim to cover the rest", async () => {
    const n = 150;
    const row = `<a:tr h="10000">${`<a:tc rowSpan="${n}" gridSpan="${n}"><a:txBody><a:p/></a:txBody></a:tc>`.repeat(n)}</a:tr>`;
    const start = performance.now();
    await convert(tinyDeck([graphic("table", `<a:tbl><a:tblGrid>${`<a:gridCol w="10000"/>`.repeat(n)}</a:tblGrid>${row.repeat(n)}</a:tbl>`)]));
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("keeps each paragraph on its side in text that does not wrap", async () => {
    const body = `<p:txBody><a:bodyPr wrap="none" lIns="0" rIns="0"/><a:p><a:pPr algn="ctr"/><a:r><a:t>A much longer first line</a:t></a:r></a:p><a:p><a:pPr algn="l"/><a:r><a:t>Second</a:t></a:r></a:p></p:txBody>`;
    const { pdf } = await convert(tinyDeck([shape(100, 50, 400, 80, "").replace("</p:sp>", `${body}</p:sp>`)]));
    const items = (await (await (await open(pdf)).getPage(1)).getTextContent()).items.filter((i): i is typeof i & { str: string; transform: number[] } => "str" in i && i.str.trim() !== "");
    const at = (word: string) => items.find((i) => i.str.startsWith(word))!.transform[4];
    expect(at("Second")).toBeCloseTo(at("A"), 0);
  });

  it("draws the old picture of an embedded object, and glows, reflections and soft edges", async () => {
    const effects = `<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill><a:effectLst><a:glow rad="100000"><a:srgbClr val="FF0000"/></a:glow><a:reflection stA="50000" endPos="50000" dist="10000" sy="-100000"/><a:softEdge rad="60000"/></a:effectLst>`;
    const deck = withParts(tinyDeck([graphic("ole", `<p:oleObj spid="_x1"/>`) + shape(300, 50, 100, 50, effects)]), {
      "ppt/slides/_rels/slide0.xml.rels": rels(["v", "vmlDrawing", "../drawings/v.vml"]),
      "ppt/drawings/v.vml": `<xml><v:shape id="_x1"><v:imagedata o:relid="p1"/></v:shape></xml>`,
      "ppt/drawings/_rels/v.vml.rels": rels(["p1", "image", "../media/p.png"]),
      "ppt/media/p.png": "",
    });
    const parts = unzipSync(deck);
    parts["ppt/media/p.png"] = new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Array<number>(40).fill(0)]);
    const { pdf, report } = await convert(zipSync(parts));
    expect(report).toMatchObject({ pictures: 0, shapes: 0 });
    const { fnArray } = await (await (await open(pdf)).getPage(1)).getOperatorList();
    // The preview, then the soft shape and its reflection.
    expect(fnArray.filter((f) => f === OPS.paintImageXObject).length).toBe(3);
  });

  it("names the problem of a file it cannot convert", async () => {
    const wide = (s: string) => [...s].flatMap((c) => [c.charCodeAt(0), 0]);
    const cfb = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    const cases: [Uint8Array, string][] = [
      [new Uint8Array([...cfb, ...wide("PowerPoint Document")]), "legacy"],
      [new Uint8Array([...cfb, ...wide("EncryptionInfo"), ...wide("EncryptedPackage")]), "encrypted"],
      [new Uint8Array([1, 2, 3]), "wrongType"],
      [zipSync({ "word/document.xml": new Uint8Array([60]) }), "wrongType"],
      [tinyDeck([]), "noSlides"],
      [tinyDeck([""], [false]), "onlyHidden"],
    ];
    for (const [data, problem] of cases) await expect(convert(data), problem).rejects.toMatchObject({ problem });
  });
});
