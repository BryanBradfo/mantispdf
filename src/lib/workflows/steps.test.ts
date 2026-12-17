// @vitest-environment node
/**
 * Every step against its single tool, on the e2e fixtures, with the real worker and wasm engine:
 * the step's output must be byte for byte what the tool's page sends for the same settings (the
 * page's request is rebuilt here from its own defaults, written out as literals, and its shared
 * builders). Skipped when the wasm package is not built.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { tFor } from "../../i18n/testUtils";
import { createNodeEngine, fixture, wasmBuilt, type NodeEngine } from "./nodeEngine.testkit";
import { stepDef, stepProblem, pagesSyntaxProblem, redactTerms, type Settings, type StepContext, type StepIO, type StepId, type StepServices, type Tr } from "./steps";
import { buildPlan, initialPlannerState, plannerReducer } from "../../hooks/usePagePlanner";
import { encodePlan } from "../pagePlan";
import { mmToPt } from "../geometryJob";
import { DEFAULT_MARGIN, DEFAULT_STYLE, buildHeaderFooterJob, buildPageNumberJob, stampDate } from "../stampBuilders";
import { addMarks, initialMarks } from "../redact/model";
import { findAll } from "../redact/findAll";
import { marksToRects, toJob } from "../redact/toJob";
import { fromPipeline } from "../ocr/run";
import type { PipelinePage } from "../ocr/pipeline";
import { readExifOrientation, orientationToTransform } from "../imageInput";

const tr: Tr = {
  locale: "en",
  wf: tFor("workflows"),
  stamp: tFor("stamp"),
  watermark: tFor("watermark"),
  images: tFor("imagesToPdf"),
  pages: tFor("pages"),
  ocr: tFor("ocr"),
  bates: tFor("bates"),
};

const OCR_PAGE: PipelinePage = {
  page: 1,
  skipped: false,
  failed: false,
  confidence: 90,
  text: "Hello",
  words: [{ text: "Hello", x: 72, y: 700, w: 40, h: 12, baseline: null, spaceAfter: false }],
};

const services: StepServices = {
  recognise: async () => [OCR_PAGE],
  // pdf.js's Node build, for the search fallback on text the engine cannot read.
  openPdf: async (bytes) => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    return { doc, close: () => void doc.destroy() };
  },
  describe: (err) => (err instanceof Error ? err.message : String(err)),
};

let engine: NodeEngine;
const warnings: string[] = [];

function ctx(): StepContext {
  return {
    engine,
    tr,
    services,
    baseName: "doc",
    signal: new AbortController().signal,
    progress: () => undefined,
    warn: (text) => warnings.push(text),
  };
}

const settingsOf = (id: StepId, over: Settings = {}): Settings => ({ ...stepDef(id).defaults(tr), ...over });

async function runStep(id: StepId, input: Uint8Array | File[], over: Settings = {}): Promise<StepIO> {
  const s = settingsOf(id, over);
  expect(stepProblem(id, s, tr)).toBeNull();
  const io: StepIO = input instanceof Uint8Array ? { kind: "pdf", bytes: input } : { kind: "files", files: input };
  return stepDef(id).run(io, s, ctx());
}

async function runPdf(id: StepId, input: Uint8Array | File[], over: Settings = {}): Promise<Uint8Array> {
  const out = await runStep(id, input, over);
  if (out.kind !== "pdf") throw new Error(`expected a PDF from ${id}`);
  return out.bytes;
}

const pdfFile = (bytes: Uint8Array, name = "doc.pdf") => new File([bytes as Uint8Array<ArrayBuffer>], name, { type: "application/pdf" });
const same = (a: Uint8Array | ArrayBuffer, b: Uint8Array | ArrayBuffer) =>
  expect(Buffer.from(a instanceof Uint8Array ? a : new Uint8Array(a)).equals(Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)))).toBe(true);

describe.skipIf(!wasmBuilt)("each step equals its single tool", () => {
  beforeAll(async () => {
    engine = await createNodeEngine();
  });

  const four = () => fixture("four-pages.pdf");

  it("PDF files: Merge on the files in order (one file passed through)", async () => {
    const a = fixture("alpha.pdf");
    const b = fixture("bravo.pdf");
    same(await runPdf("pdfs", [pdfFile(a, "a.pdf"), pdfFile(b, "b.pdf")]), await engine.mergePdfs([a, b]));
    same(await runPdf("pdfs", [pdfFile(a, "a.pdf")]), a);
  });

  it("Images to PDF: the tool's default layout (A4, auto, 10 mm), JPEG passed through with its EXIF turn", async () => {
    const jpg = fixture("photo-exif6.jpg");
    const out = await runPdf("images", [new File([jpg as Uint8Array<ArrayBuffer>], "photo.jpg", { type: "image/jpeg" })]);
    const tf = orientationToTransform(readExifOrientation(jpg));
    const tool = await engine.imagesToPdf(
      [{ kind: "jpeg", bytes: jpg, rotate: tf.rotate, flipX: tf.flipX }],
      { page: [595.28, 841.89], orientation: "auto", margin: mmToPt(10) },
    );
    same(out, tool);
  });

  it("Unlock: the tool's unlock with the password", async () => {
    const locked = new Uint8Array(await engine.encryptPdf(pdfFile(four()), "pw", "pw"));
    same(await runPdf("unlock", [pdfFile(locked)], { password: "pw" }), await engine.unlockPdf(locked, "pw"));
    await expect(runPdf("unlock", [pdfFile(locked)], { password: "nope" })).rejects.toThrow(/password/i);
  });

  it("Rotate: every page by the angle", async () => {
    same(await runPdf("rotate", four(), { angle: 180 }), await engine.rotatePdf(pdfFile(four()), [180, 180, 180, 180]));
  });

  it("Remove pages: the plan Remove pages builds for the same selection", async () => {
    const bytes = four();
    let state = plannerReducer(initialPlannerState, { type: "sources-added", sources: [{ id: "a", file: pdfFile(bytes), bytes, numPages: 4 }] });
    const wanted = new Set([2, 4]);
    state = plannerReducer(state, { type: "set-selection", ids: state.items.flatMap((i) => (i.kind === "page" && wanted.has(i.page) ? [i.id] : [])) });
    const plan = buildPlan(state, "remove");
    same(await runPdf("removePages", bytes, { pages: "2, 4" }), await engine.applyPagePlan(plan.buffers, encodePlan(plan.entries)));
    await expect(runPdf("removePages", bytes, { pages: "9" })).rejects.toThrow(/9/);
  });

  it("Compress", async () => {
    same(await runPdf("compress", four()), await engine.compressPdf(pdfFile(four())));
  });

  it("Resize: the page's defaults on A4 and Letter", async () => {
    for (const [paper, size] of [["A4", [595.28, 841.89]], ["Letter", [612, 792]]] as const) {
      const job = { pages: "all" as const, size: [size[0], size[1]] as [number, number], orientation: "auto" as const, mode: "fit" as const, margin: 0 };
      same(await runPdf("resize", four(), { paper }), await engine.resizePdf(four(), job));
    }
  });

  it("N-up: the page's defaults (A4, auto, rows, 10 mm margin, 5 mm gap, no border)", async () => {
    for (const perSheet of [2, 4] as const) {
      const job = { perSheet, sheet: [595.28, 841.89] as [number, number], orientation: "auto" as const, order: "rows" as const, margin: mmToPt(10), gap: mmToPt(5), border: false };
      same(await runPdf("nUp", four(), { perSheet }), (await engine.nupPdf(four(), job)).bytes);
    }
  });

  it("Page numbers: the page's style, every page, its format presets", async () => {
    const job = buildPageNumberJob(
      { anchor: "bottom-right", template: "Page {n} of {total}", numberStart: 1, style: DEFAULT_STYLE, margin: DEFAULT_MARGIN },
      { total: 4, pages: [1, 2, 3, 4], filename: "doc", date: stampDate("en") },
    );
    same(await runPdf("pageNumbers", four(), { anchor: "bottom-right", format: "page-n-of" }), (await engine.stampPdf(four(), job)).bytes);
  });

  it("Header and footer: the page's default footer, centred", async () => {
    const slots = { "top-left": "", "top-center": "Report {filename}", "top-right": "", "bottom-left": "", "bottom-center": "Page {n} of {total}", "bottom-right": "" };
    const job = buildHeaderFooterJob({ slots, style: DEFAULT_STYLE, margin: DEFAULT_MARGIN, numberStart: 1 }, { total: 4, pages: [1, 2, 3, 4], filename: "doc", date: stampDate("en") });
    expect(settingsOf("headerFooter").footer).toBe("Page {n} of {total}");
    same(await runPdf("headerFooter", four(), { header: "Report {filename}" }), (await engine.stampPdf(four(), job!)).bytes);
  });

  it("Watermark: the page's defaults (60 pt, 45°, grey) with the text and opacity", async () => {
    expect(settingsOf("watermark")).toEqual({ text: "CONFIDENTIAL", opacity: 30 });
    same(await runPdf("watermark", four(), { opacity: 50 }), await engine.watermarkPdf(pdfFile(four()), "CONFIDENTIAL", 60, 0.5, 45, 0.5, 0.5, 0.5));
    // A blank text prints the tool's fallback word.
    same(await runPdf("watermark", four(), { text: "  " }), await engine.watermarkPdf(pdfFile(four()), "WATERMARK", 60, 0.3, 45, 0.5, 0.5, 0.5));
  });

  it("Bates: the page's defaults (bottom right, 6 digits)", async () => {
    const job = {
      pages: "all" as const,
      texts: [{ template: "{bates}", font: "Helvetica" as const, size: 11, color: [0, 0, 0] as [number, number, number], opacity: 1, anchor: "bottom-right" as const, marginX: 28, marginY: 28 }],
      images: [],
      numberStart: 1,
      bates: { prefix: "ACME-", suffix: "", start: 7, digits: 6 },
    };
    same(await runPdf("bates", four(), { prefix: "ACME-", start: 7 }), (await engine.stampPdf(four(), job)).bytes);
  });

  it("OCR: the pipeline's words as the tool's text layer", async () => {
    const bytes = fixture("scan.pdf");
    const layer = fromPipeline([OCR_PAGE]).layer;
    same(await runPdf("ocr", bytes, { language: "eng" }), (await engine.addTextLayer(bytes, layer)).bytes);
  });

  it("Sanitize, with and without comments", async () => {
    for (const keepComments of [false, true]) {
      same(await runPdf("sanitize", fixture("chrome-scripts.pdf"), { keepComments }), (await engine.sanitizePdf(fixture("chrome-scripts.pdf"), keepComments)).bytes);
    }
  });

  it("Remove metadata", async () => {
    same(await runPdf("removeMetadata", four()), await engine.removeMetadata(four()));
  });

  it("Set metadata: the document's values with the title and author typed (a blank one kept)", async () => {
    const bytes = four();
    const current = await engine.readMetadata(bytes);
    same(await runPdf("setMetadata", bytes, { title: "Report", author: "" }), await engine.setMetadata(bytes, { ...current, title: "Report" }));
    const out = await runPdf("setMetadata", bytes, { title: "", author: "Ada" });
    expect(await engine.readMetadata(out)).toEqual({ ...current, author: "Ada" });
  });

  it("Redact by search: every match marked, black, metadata removed, as Redact does", async () => {
    const bytes = fixture("redact.pdf");
    const term = "JOHN";
    const opened = await services.openPdf(bytes);
    const found = await findAll(bytes, term, true, { redactSearch: engine.redactSearch, openDoc: async () => opened.doc });
    opened.close();
    expect(found.entries.length).toBeGreaterThan(0);
    const state = addMarks(initialMarks(), found.entries.flatMap((e) => e.marks));
    const sizes = await engine.pageSizes(bytes);
    const tool = await engine.redactPdf(bytes, toJob(state.marks, sizes, { fill: "black", removeMetadata: true }, []));
    expect(marksToRects(state.marks, sizes).length).toBeGreaterThan(0);
    same(await runPdf("redact", bytes, { terms: `${term}\n\n${term}`, wholeWords: true }), tool.bytes);
  });

  it("Redact by search: no match leaves the PDF as it is, with a note", async () => {
    warnings.length = 0;
    const bytes = fixture("redact.pdf");
    same(await runPdf("redact", bytes, { terms: "zzqqxx" }), bytes);
    expect(warnings).toContain("No match for “zzqqxx”.");
  });

  it("Flatten forms: Fill form with no change, flattened; a PDF without fields is passed through", async () => {
    const form = fixture("form.pdf");
    same(await runPdf("flatten", form), await engine.fillForm(form, [], true));
    warnings.length = 0;
    same(await runPdf("flatten", four()), four());
    expect(warnings).toEqual(["This PDF has no form fields: nothing to flatten."]);
  });

  it("Encrypt: the open password is also the owner password; it opens only with it", async () => {
    const out = await runPdf("encrypt", four(), { password: "s3cret", confirm: "s3cret" });
    const tool = new Uint8Array(await engine.encryptPdf(pdfFile(four()), "s3cret", "s3cret"));
    // AES uses a fresh random IV each time: compare what both open to.
    same(await engine.unlockPdf(out, "s3cret"), await engine.unlockPdf(tool, "s3cret"));
    await expect(engine.unlockPdf(out, "wrong")).rejects.toThrow(/password/i);
    await expect(engine.countPages(out)).rejects.toThrow(/password-protected/);
  });

  it("Split: after every N pages, as Split does; one part gives the PDF itself", async () => {
    const out = await runStep("split", four(), { every: 3 });
    if (out.kind !== "parts") throw new Error("expected parts");
    const tool = await engine.splitPdf(four().slice().buffer as ArrayBuffer, [3]);
    expect(out.parts.map((p) => p.name)).toEqual(tool.map((p) => p.name));
    out.parts.forEach((p, i) => same(p.bytes, tool[i].bytes));
    same(await runPdf("split", four(), { every: 4 }), four());
  });
});

describe("fail closed", () => {
  it("redact: pages the engine could not search stop the step (a term could stay there)", async () => {
    const stub = {
      redactSearch: async () => ({
        pages: [],
        matches: [{ page: 1, rects: [[72, 700, 40, 12]], context: { before: "", text: "JOHN", after: "" } }],
        unknownBoxes: [],
        unknownComplete: [],
        undecodablePages: [],
        truncated: false,
        unsearchedPages: [2, 3],
        textlessPages: [],
      }),
    } as unknown as StepContext["engine"];
    const run = stepDef("redact").run({ kind: "pdf", bytes: new Uint8Array([1]) }, settingsOf("redact", { terms: "JOHN" }), { ...ctx(), engine: stub });
    await expect(run).rejects.toThrow("Pages 2-3 could not be searched. Use the Redact tool to review them.");
  });

  it.skipIf(!wasmBuilt)("Bates: the tool's limit on the last number, with its message", async () => {
    engine ??= await createNodeEngine();
    await expect(runPdf("bates", fixture("four-pages.pdf"), { start: 2 ** 32 - 2 })).rejects.toThrow("Start number plus total pages is too large.");
    await expect(runPdf("bates", fixture("four-pages.pdf"), { start: 2 ** 32 - 4 })).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe("settings checks", () => {
  it("reads page lists without the page count", () => {
    expect(pagesSyntaxProblem("1, 3-5, 10-, -2", tr)).toBeNull();
    expect(pagesSyntaxProblem("", tr)).toBe("List the pages to remove.");
    expect(pagesSyntaxProblem("1, a", tr)).toBe("This page list cannot be read: a");
    expect(pagesSyntaxProblem("-", tr)).toBe("This page list cannot be read: -");
  });

  it("splits redaction terms by line", () => {
    expect(redactTerms(" Ada \n\nBob\r\nAda\n")).toEqual(["Ada", "Bob"]);
  });

  it("names the first problem of a step", () => {
    expect(stepProblem("encrypt", { password: "", confirm: "" }, tr)).toBe("Type a password.");
    expect(stepProblem("encrypt", { password: "a", confirm: "b" }, tr)).toBe("The passwords do not match.");
    expect(stepProblem("watermark", { text: "x", opacity: 2 }, tr)).toBe("From 5 to 100.");
    expect(stepProblem("split", { every: 1.5 }, tr)).toBe("From 1 to 1000.");
    expect(stepProblem("headerFooter", { header: " ", footer: "" }, tr)).toBe("Type a header or a footer.");
    expect(stepProblem("setMetadata", { title: "", author: "" }, tr)).toBe("Type a title or an author.");
    expect(stepProblem("redact", { terms: "\n", wholeWords: true }, tr)).toBe("List at least one word to remove.");
    expect(stepProblem("rotate", { angle: 45 }, tr)).toBe("From 90 to 270.");
    expect(stepProblem("compress", {}, tr)).toBeNull();
  });
});
