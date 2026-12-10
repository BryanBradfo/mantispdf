/**
 * The workflow step registry: what each step takes and makes, its settings (a small schema the
 * editor renders and saved workflows are read back with), its checks and its run. Every run calls
 * the same engine operations and shared job builders as the single tool, with that tool's own
 * defaults for the settings a step does not expose, so a step's output is the tool's output.
 */
import type { usePdfWorker } from "../../hooks/usePdfWorker";
import type { EnDictionary } from "../../i18n/locales/en";
import type { Locale } from "../../i18n/locale";
import type { NsT } from "../../i18n/nsT";
import { UserError } from "../../i18n/describeError";
import type { PdfPart } from "../../types/pdf";
import { CATALOG, isStepId, type StepId, type StepRole } from "./catalog";
import type { ToolId } from "../tools";
import { encodePlan, formatPageRanges, keepPagesPlan, parsePageRanges } from "../pagePlan";
import { NUP_DEFAULTS, PAPER_SIZES, RESIZE_DEFAULTS, nupJob, resizeJob } from "../geometryJob";
import {
  DEFAULT_MARGIN,
  DEFAULT_STYLE,
  buildBatesJob,
  buildHeaderFooterJob,
  buildPageNumberJob,
  pageNumberPresets,
  stampDate,
  type HeaderFooterSlots,
} from "../stampBuilders";
import type { Anchor } from "../stampJob";
import { MAX_BATES, MAX_BATES_AFFIX } from "../bates";
import { WATERMARK_DEFAULTS, WATERMARK_OPACITY_RANGE, watermarkArgs } from "../watermarkJob";
import { buildImageSpecs, defaultImagesLayout } from "../imageSpecs";
import { OCR_LANGUAGES, languageLabel, type OcrLanguage } from "../ocr/languages";
import { MAX_OCR_PAGES, fromPipeline, wordLimitProblem } from "../ocr/run";
import type { RecogniseOptions } from "../ocr/document";
import type { PipelinePage } from "../ocr/pipeline";
import { findAll, type FallbackDocument } from "../redact/findAll";
import { addMarks, initialMarks, type MarkInput } from "../redact/model";
import { marksToRects, toJob } from "../redact/toJob";
import { neededRasters } from "../redact/report";

export type { StepId, StepRole } from "./catalog";

export type SettingValue = string | number | boolean;
export type Settings = Readonly<Record<string, SettingValue>>;

/** A `workflows` message key (field labels). */
export type WfKey = keyof EnDictionary["workflows"] & string;

/** The translations the steps read (labels, the tools' own texts printed on pages, errors). */
export interface Tr {
  locale: Locale;
  wf: NsT<"workflows">;
  stamp: NsT<"stamp">;
  watermark: NsT<"watermark">;
  images: NsT<"imagesToPdf">;
  pages: NsT<"pages">;
  ocr: NsT<"ocr">;
  bates: NsT<"bates">;
}

/** One setting, as the editor shows it and as saved workflows are read back. */
export type FieldSpec =
  | { key: string; kind: "choice"; label: WfKey; options: readonly (string | number)[]; optionLabel: (value: string | number, tr: Tr) => string }
  | { key: string; kind: "text"; label: WfKey; maxLength: number; multiline?: boolean; help?: (tr: Tr) => string }
  /** Never saved, never prefilled: typed for each run. */
  | { key: string; kind: "secret"; label: WfKey }
  | { key: string; kind: "number"; label: WfKey; min: number; max: number }
  | { key: string; kind: "toggle"; label: WfKey };

/** What flows from one step to the next. */
export type StepIO = { kind: "files"; files: File[] } | { kind: "pdf"; bytes: Uint8Array } | { kind: "parts"; parts: PdfPart[] };

/** The engine operations the steps use: the single tools' own (`usePdfWorker`). */
export type WorkflowEngine = Pick<
  ReturnType<typeof usePdfWorker>,
  | "mergePdfs"
  | "countPages"
  | "compressPdf"
  | "rotatePdf"
  | "applyPagePlan"
  | "watermarkPdf"
  | "encryptPdf"
  | "sanitizePdf"
  | "stampPdf"
  | "listForm"
  | "fillForm"
  | "redactSearch"
  | "redactPlan"
  | "redactPdf"
  | "addTextLayer"
  | "resizePdf"
  | "nupPdf"
  | "imagesToPdf"
  | "pageSizes"
  | "removeMetadata"
  | "readMetadata"
  | "setMetadata"
  | "unlockPdf"
  | "splitPdf"
>;

/** Browser-only services, injected so the steps run in unit tests without pdf.js or tesseract. */
export interface StepServices {
  recognise: (o: RecogniseOptions) => Promise<PipelinePage[]>;
  /** A pdf.js document for the redaction search fallback; `close` releases it. */
  openPdf: (bytes: Uint8Array) => Promise<{ doc: FallbackDocument; close: () => void }>;
  /** An error as the person reads it (describeError in the UI language). */
  describe: (err: unknown) => string;
}

export interface StepContext {
  engine: WorkflowEngine;
  tr: Tr;
  services: StepServices;
  /** The first input file's name without its extension ({filename} in stamps). */
  baseName: string;
  signal: AbortSignal;
  /** The step's own progress, 0..1 (null: no figure, it is working). */
  progress: (fraction: number | null) => void;
  /** A note for the result panel (the run goes on). */
  warn: (text: string) => void;
}

export interface StepDef {
  id: StepId;
  role: StepRole;
  /** The single tool this step reuses (its icon, its engine operation). */
  tool: ToolId;
  /** What the run's files must be when this step comes first. */
  accepts: "pdf" | "pdfs" | "images";
  fields: readonly FieldSpec[];
  defaults: (tr: Tr) => Settings;
  /** A problem across fields (the field checks run first), in the UI language. */
  check?: (s: Settings, tr: Tr) => string | null;
  /** One line under the step name: its settings. */
  summary: (s: Settings, tr: Tr) => string;
  run: (io: StepIO, s: Settings, ctx: StepContext) => Promise<StepIO>;
}

// ---------------------------------------------------------------------------------------------
// Setting readers (settings are checked before a run; these only narrow the types).

export function str(s: Settings, key: string): string {
  const v = s[key];
  return typeof v === "string" ? v : "";
}
export function num(s: Settings, key: string): number {
  const v = s[key];
  return typeof v === "number" ? v : NaN;
}
export function bool(s: Settings, key: string): boolean {
  return s[key] === true;
}

const pdf = (bytes: Uint8Array): StepIO => ({ kind: "pdf", bytes });

function pdfOf(io: StepIO): Uint8Array {
  if (io.kind !== "pdf") throw new Error("A step expected a PDF");
  return io.bytes;
}

function filesOf(io: StepIO): File[] {
  if (io.kind !== "files") throw new Error("A first step expected files");
  return io.files;
}

/** The tools that take a `File` read it themselves: the bytes wrapped as one. */
const asFile = (bytes: Uint8Array, name: string) => new File([bytes as Uint8Array<ArrayBuffer>], `${name}.pdf`, { type: "application/pdf" });

async function readFile(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

const allPages = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

/** "1, 3-5, 10-": every comma-separated part is a page or a range (checked against the real page count at run time). */
export function pagesSyntaxProblem(text: string, tr: Tr): string | null {
  const parts = text.split(",").map((p) => p.replace(/\s+/g, "")).filter((p) => p !== "");
  if (parts.length === 0) return tr.wf("problem.pagesEmpty");
  const bad = parts.find((p) => !/^\d+$/.test(p) && !/^(\d+-\d*|-\d+)$/.test(p));
  return bad === undefined ? null : tr.wf("problem.pagesSyntax", { text: bad });
}

/** The redaction terms: one per line, trimmed, blank lines and repeats dropped. */
export function redactTerms(text: string): string[] {
  return [...new Set(text.split(/\r?\n/).map((t) => t.trim()).filter((t) => t !== ""))];
}

const ANCHORS: readonly Anchor[] = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"];
const PAGE_NUMBER_FORMATS = ["n", "page-n", "n-total", "page-n-of"] as const;
const PAPERS = ["A4", "Letter"] as const;
const LANGUAGES: readonly OcrLanguage[] = OCR_LANGUAGES.map((l) => l.code);

const anchorOption = (v: string | number, tr: Tr) => tr.stamp(`anchor.${v as Anchor}`);

// ---------------------------------------------------------------------------------------------

const DEFS: readonly StepDef[] = [
  {
    id: "pdfs",
    ...CATALOG.pdfs,
    fields: [],
    defaults: () => ({}),
    summary: (_s, tr) => tr.wf("about.pdfs"),
    // Merge: the files in order (one file is passed through as it is).
    run: async (io, _s, { engine }) => {
      const files = filesOf(io);
      const buffers = await Promise.all(files.map(readFile));
      if (buffers.length === 1) return pdf(buffers[0]);
      return pdf(await engine.mergePdfs(buffers));
    },
  },
  {
    id: "images",
    ...CATALOG.images,
    fields: [],
    defaults: () => ({}),
    summary: (_s, tr) => tr.wf("about.images"),
    // Images to PDF with the tool's default layout (A4, automatic orientation, 10 mm margin).
    run: async (io, _s, { engine, tr, services, progress, warn }) => {
      const files = filesOf(io);
      const { specs, skipped } = await buildImageSpecs(
        files.map((file) => ({ file, rotate: 0 })),
        tr.images,
        { describe: services.describe, onImage: (i, total) => progress((i / total) * 0.8) },
      );
      if (skipped.length > 0) warn(tr.wf("warn.heicSkipped", { names: skipped.join(", ") }));
      return pdf(await engine.imagesToPdf(specs, defaultImagesLayout()));
    },
  },
  {
    id: "unlock",
    ...CATALOG.unlock,
    fields: [{ key: "password", kind: "secret", label: "field.password" }],
    defaults: () => ({ password: "" }),
    summary: (_s, tr) => tr.wf("about.unlock"),
    run: async (io, s, { engine }) => pdf(await engine.unlockPdf(await readFile(filesOf(io)[0]), str(s, "password"))),
  },
  {
    id: "rotate",
    ...CATALOG.rotate,
    fields: [{ key: "angle", kind: "choice", label: "field.angle", options: [90, 180, 270], optionLabel: (v, tr) => tr.wf("angleValue", { angle: v }) }],
    defaults: () => ({ angle: 90 }),
    summary: (s, tr) => tr.wf("angleValue", { angle: num(s, "angle") }),
    // Rotate: every page turned by the same angle.
    run: async (io, s, { engine, baseName }) => {
      const bytes = pdfOf(io);
      const n = await engine.countPages(bytes);
      return pdf(new Uint8Array(await engine.rotatePdf(asFile(bytes, baseName), Array(n).fill(num(s, "angle")))));
    },
  },
  {
    id: "removePages",
    ...CATALOG.removePages,
    fields: [{ key: "pages", kind: "text", label: "field.pages", maxLength: 200, help: (tr) => tr.wf("field.pagesHelp") }],
    defaults: () => ({ pages: "" }),
    check: (s, tr) => pagesSyntaxProblem(str(s, "pages"), tr),
    summary: (s) => str(s, "pages"),
    // Remove pages: the plan of the pages kept.
    run: async (io, s, { engine, tr }) => {
      const bytes = pdfOf(io);
      const n = await engine.countPages(bytes);
      const parsed = parsePageRanges(str(s, "pages"), n, tr.pages);
      if (!parsed.ok) throw new UserError(parsed.error);
      return pdf(await engine.applyPagePlan([bytes], encodePlan(keepPagesPlan(n, parsed.pages))));
    },
  },
  {
    id: "compress",
    ...CATALOG.compress,
    fields: [],
    defaults: () => ({}),
    summary: (_s, tr) => tr.wf("about.compress"),
    run: async (io, _s, { engine, baseName }) => pdf(new Uint8Array(await engine.compressPdf(asFile(pdfOf(io), baseName)))),
  },
  {
    id: "resize",
    ...CATALOG.resize,
    fields: [{ key: "paper", kind: "choice", label: "field.paper", options: PAPERS, optionLabel: (v) => String(v) }],
    defaults: () => ({ paper: "A4" }),
    summary: (s) => str(s, "paper"),
    run: async (io, s, { engine }) => {
      const bytes = pdfOf(io);
      const n = await engine.countPages(bytes);
      const [w, h] = PAPER_SIZES[str(s, "paper") === "Letter" ? "Letter" : "A4"];
      return pdf(await engine.resizePdf(bytes, resizeJob({ pages: allPages(n), total: n, size: [w, h], ...RESIZE_DEFAULTS })));
    },
  },
  {
    id: "nUp",
    ...CATALOG.nUp,
    fields: [{ key: "perSheet", kind: "choice", label: "field.perSheet", options: [2, 4], optionLabel: (v, tr) => tr.wf("perSheetValue", { count: v }) }],
    defaults: () => ({ perSheet: 2 }),
    summary: (s, tr) => tr.wf("perSheetValue", { count: num(s, "perSheet") }),
    // N-up on A4 with the tool's defaults (automatic orientation, rows, 10 mm margin, 5 mm gap).
    run: async (io, s, { engine, tr, warn }) => {
      const [w, h] = PAPER_SIZES.A4;
      const out = await engine.nupPdf(pdfOf(io), nupJob({ ...NUP_DEFAULTS, perSheet: num(s, "perSheet") === 4 ? 4 : 2, sheet: [w, h] }));
      if (out.undecodable.length > 0) warn(tr.wf("warn.nupBlank", { pages: formatPageRanges(out.undecodable) }));
      return pdf(out.bytes);
    },
  },
  {
    id: "pageNumbers",
    ...CATALOG.pageNumbers,
    fields: [
      { key: "anchor", kind: "choice", label: "field.position", options: ANCHORS, optionLabel: anchorOption },
      {
        key: "format",
        kind: "choice",
        label: "field.format",
        options: PAGE_NUMBER_FORMATS,
        optionLabel: (v, tr) => pageNumberPresets(tr.stamp).find((p) => p.id === v)?.label ?? String(v),
      },
    ],
    defaults: () => ({ anchor: "bottom-center", format: "n" }),
    summary: (s, tr) => {
      const format = pageNumberPresets(tr.stamp).find((p) => p.id === str(s, "format"))?.label ?? "";
      return `${tr.stamp(`anchor.${str(s, "anchor") as Anchor}`)}, ${format}`;
    },
    // Page numbers with the tool's style (Helvetica 11, black, 28 pt margin), every page, from 1.
    run: async (io, s, { engine, tr, baseName }) => {
      const bytes = pdfOf(io);
      const n = await engine.countPages(bytes);
      const template = pageNumberPresets(tr.stamp).find((p) => p.id === str(s, "format"))?.template ?? "{n}";
      const job = buildPageNumberJob(
        { anchor: str(s, "anchor") as Anchor, template, numberStart: 1, style: DEFAULT_STYLE, margin: DEFAULT_MARGIN },
        { total: n, pages: allPages(n), filename: baseName, date: stampDate(tr.locale) },
      );
      return pdf((await engine.stampPdf(bytes, job)).bytes);
    },
  },
  {
    id: "headerFooter",
    ...CATALOG.headerFooter,
    fields: [
      { key: "header", kind: "text", label: "field.header", maxLength: 200 },
      {
        key: "footer",
        kind: "text",
        label: "field.footer",
        maxLength: 200,
        help: (tr) => tr.wf("field.tokensHelp", { n: "{n}", total: "{total}", date: "{date}", filename: "{filename}" }),
      },
    ],
    defaults: (tr) => ({ header: "", footer: tr.stamp("templatePageOf", { n: "{n}", total: "{total}" }) }),
    check: (s, tr) => (str(s, "header").trim() === "" && str(s, "footer").trim() === "" ? tr.wf("problem.headerFooterEmpty") : null),
    summary: (s) => [str(s, "header"), str(s, "footer")].filter((v) => v.trim() !== "").join(", "),
    // Header and footer centred, with the tool's style, every page, numbered from 1.
    run: async (io, s, { engine, tr, baseName }) => {
      const bytes = pdfOf(io);
      const n = await engine.countPages(bytes);
      const slots: HeaderFooterSlots = {
        "top-left": "",
        "top-center": str(s, "header"),
        "top-right": "",
        "bottom-left": "",
        "bottom-center": str(s, "footer"),
        "bottom-right": "",
      };
      const job = buildHeaderFooterJob(
        { slots, style: DEFAULT_STYLE, margin: DEFAULT_MARGIN, numberStart: 1 },
        { total: n, pages: allPages(n), filename: baseName, date: stampDate(tr.locale) },
      );
      if (!job) throw new UserError(tr.wf("problem.headerFooterEmpty"));
      return pdf((await engine.stampPdf(bytes, job)).bytes);
    },
  },
  {
    id: "watermark",
    ...CATALOG.watermark,
    fields: [
      { key: "text", kind: "text", label: "field.text", maxLength: 200 },
      { key: "opacity", kind: "number", label: "field.opacity", min: WATERMARK_OPACITY_RANGE[0], max: WATERMARK_OPACITY_RANGE[1] },
    ],
    defaults: (tr) => ({ text: tr.watermark("defaultText"), opacity: WATERMARK_DEFAULTS.opacity }),
    summary: (s, tr) => `${str(s, "text").trim() || tr.watermark("fallbackText")}, ${num(s, "opacity")} %`,
    // Watermark with the tool's size (60 pt), angle (45°) and colour (grey).
    run: async (io, s, { engine, tr, baseName }) => {
      const settings = { ...WATERMARK_DEFAULTS, text: str(s, "text"), opacity: num(s, "opacity") };
      return pdf(new Uint8Array(await engine.watermarkPdf(asFile(pdfOf(io), baseName), ...watermarkArgs(settings, tr.watermark("fallbackText")))));
    },
  },
  {
    id: "bates",
    ...CATALOG.bates,
    fields: [
      { key: "prefix", kind: "text", label: "field.prefix", maxLength: MAX_BATES_AFFIX },
      { key: "start", kind: "number", label: "field.start", min: 0, max: MAX_BATES },
    ],
    defaults: () => ({ prefix: "", start: 1 }),
    summary: (s) => `${str(s, "prefix")}${String(num(s, "start")).padStart(6, "0")}`,
    // Bates with the tool's defaults (bottom right, 6 digits, no suffix, its text style).
    run: async (io, s, { engine, tr }) => {
      // The tool's own check: the last number must fit.
      if (num(s, "start") + (await engine.countPages(pdfOf(io))) > MAX_BATES) throw new UserError(tr.bates("tooLarge"));
      const job = buildBatesJob(
        { anchor: "bottom-right", prefix: str(s, "prefix"), suffix: "", digits: 6, style: DEFAULT_STYLE, margin: DEFAULT_MARGIN },
        num(s, "start"),
      );
      return pdf((await engine.stampPdf(pdfOf(io), job)).bytes);
    },
  },
  {
    id: "ocr",
    ...CATALOG.ocr,
    fields: [{ key: "language", kind: "choice", label: "field.language", options: LANGUAGES, optionLabel: (v, tr) => languageLabel(v as OcrLanguage, tr.locale) }],
    defaults: (tr) => ({ language: tr.locale === "fr" ? "fra" : "eng" }),
    summary: (s, tr) => languageLabel(str(s, "language") as OcrLanguage, tr.locale),
    // OCR as the tool runs it (pages that already have text are skipped), then its text layer.
    run: async (io, s, { engine, tr, services, signal, progress, warn }) => {
      const bytes = pdfOf(io);
      const sizes = await engine.pageSizes(bytes);
      if (sizes.length > MAX_OCR_PAGES) throw new UserError(tr.ocr("tooManyPages", { max: MAX_OCR_PAGES }));
      let done = 0;
      const pages = await services.recognise({
        bytes,
        sizes,
        languages: [str(s, "language") as OcrLanguage],
        skipText: true,
        signal,
        isCancelled: () => signal.aborted,
        onPageDone: () => progress(++done / Math.max(1, sizes.length)),
      });
      const result = fromPipeline(pages);
      const tooMany = wordLimitProblem(result.layer, tr.ocr);
      if (tooMany) throw new UserError(tooMany);
      if (result.failed.length > 0) warn(tr.wf("warn.ocrFailed", { pages: formatPageRanges(result.failed) }));
      const skipped = result.outcomes.filter((o) => o.skipped).map((o) => o.page);
      if (skipped.length > 0) warn(tr.wf("warn.ocrSkipped", { pages: formatPageRanges(skipped) }));
      return pdf((await engine.addTextLayer(bytes, result.layer)).bytes);
    },
  },
  {
    id: "sanitize",
    ...CATALOG.sanitize,
    fields: [{ key: "keepComments", kind: "toggle", label: "field.keepComments" }],
    defaults: () => ({ keepComments: false }),
    summary: (s, tr) => (bool(s, "keepComments") ? tr.wf("field.keepComments") : tr.wf("about.sanitize")),
    run: async (io, s, { engine }) => pdf((await engine.sanitizePdf(pdfOf(io), bool(s, "keepComments"))).bytes),
  },
  {
    id: "removeMetadata",
    ...CATALOG.removeMetadata,
    fields: [],
    defaults: () => ({}),
    summary: (_s, tr) => tr.wf("about.removeMetadata"),
    run: async (io, _s, { engine }) => pdf(await engine.removeMetadata(pdfOf(io))),
  },
  {
    id: "setMetadata",
    ...CATALOG.setMetadata,
    fields: [
      { key: "title", kind: "text", label: "field.title", maxLength: 500 },
      { key: "author", kind: "text", label: "field.author", maxLength: 500, help: (tr) => tr.wf("field.metadataHelp") },
    ],
    defaults: () => ({ title: "", author: "" }),
    check: (s, tr) => (str(s, "title").trim() === "" && str(s, "author").trim() === "" ? tr.wf("problem.metadataEmpty") : null),
    summary: (s) => [str(s, "title"), str(s, "author")].filter((v) => v.trim() !== "").join(", "),
    // Edit metadata: the document's own values, with the title and author typed here.
    run: async (io, s, { engine }) => {
      const bytes = pdfOf(io);
      const current = await engine.readMetadata(bytes);
      const title = str(s, "title").trim() === "" ? current.title : str(s, "title");
      const author = str(s, "author").trim() === "" ? current.author : str(s, "author");
      return pdf(await engine.setMetadata(bytes, { ...current, title, author }));
    },
  },
  {
    id: "redact",
    ...CATALOG.redact,
    fields: [
      { key: "terms", kind: "text", label: "field.terms", maxLength: 2000, multiline: true, help: (tr) => tr.wf("field.termsHelp") },
      { key: "wholeWords", kind: "toggle", label: "field.wholeWords" },
    ],
    defaults: () => ({ terms: "", wholeWords: true }),
    check: (s, tr) => (redactTerms(str(s, "terms")).length === 0 ? tr.wf("problem.termsEmpty") : null),
    summary: (s) => redactTerms(str(s, "terms")).join(", "),
    run: async (io, s, ctx) => pdf(await redactBySearch(pdfOf(io), redactTerms(str(s, "terms")), bool(s, "wholeWords"), ctx)),
  },
  {
    id: "flatten",
    ...CATALOG.flatten,
    fields: [],
    defaults: () => ({}),
    summary: (_s, tr) => tr.wf("about.flatten"),
    // Fill form with no value changed, flattened.
    run: async (io, _s, { engine, tr, warn }) => {
      const bytes = pdfOf(io);
      const form = await engine.listForm(bytes);
      if (form.fields.length === 0) {
        warn(tr.wf("warn.flattenNone"));
        return pdf(bytes);
      }
      return pdf(await engine.fillForm(bytes, [], true));
    },
  },
  {
    id: "encrypt",
    ...CATALOG.encrypt,
    fields: [
      { key: "password", kind: "secret", label: "field.password" },
      { key: "confirm", kind: "secret", label: "field.confirm" },
    ],
    defaults: () => ({ password: "", confirm: "" }),
    check: (s, tr) =>
      str(s, "password").trim() === "" ? tr.wf("problem.passwordEmpty")
      : str(s, "password") !== str(s, "confirm") ? tr.wf("problem.passwordMismatch")
      : null,
    summary: (_s, tr) => tr.wf("about.encrypt"),
    // Encrypt (AES-256): the owner password is the open password, as the tool does when it is left blank.
    run: async (io, s, { engine, baseName }) =>
      pdf(new Uint8Array(await engine.encryptPdf(asFile(pdfOf(io), baseName), str(s, "password"), str(s, "password")))),
  },
  {
    id: "split",
    ...CATALOG.split,
    fields: [{ key: "every", kind: "number", label: "field.every", min: 1, max: 1000 }],
    defaults: () => ({ every: 1 }),
    summary: (s, tr) => tr.wf("pages", { count: num(s, "every") }),
    // Split after every N pages (one part: the PDF itself, as the tool downloads it).
    run: async (io, s, { engine }) => {
      const bytes = pdfOf(io);
      const n = await engine.countPages(bytes);
      const every = num(s, "every");
      const after: number[] = [];
      for (let p = every; p < n; p += every) after.push(p);
      if (after.length === 0) return pdf(bytes);
      return { kind: "parts", parts: await engine.splitPdf(bytes.slice().buffer as ArrayBuffer, after) };
    },
  },
];

/**
 * Redact by search, as the Redact tool does with "Mark all" for each term: black boxes, metadata
 * removed. Fails closed: pages the engine can only redact as images, or a search cut short, stop
 * the run (the Redact tool shows them for review).
 */
async function redactBySearch(bytes: Uint8Array, terms: readonly string[], wholeWord: boolean, ctx: StepContext): Promise<Uint8Array> {
  const { engine, tr, services, warn } = ctx;
  // The pdf.js document of the fallback search, opened once if a page needs it.
  const held: { pdf: Promise<{ doc: FallbackDocument; close: () => void }> | null } = { pdf: null };
  const openDoc = async () => {
    held.pdf ??= services.openPdf(bytes);
    return (await held.pdf).doc;
  };
  const marks: MarkInput[] = [];
  const uncovered = new Set<number>();
  try {
    for (const [i, term] of terms.entries()) {
      const found = await findAll(bytes, term, wholeWord, { redactSearch: engine.redactSearch, openDoc });
      if (found.truncated) throw new UserError(tr.wf("err.redactTruncated", { term }));
      if (found.entries.length === 0) warn(tr.wf("warn.redactNone", { term }));
      for (const e of found.entries) marks.push(...e.marks);
      // Pages the engine could not search at all: a term might stay there unseen. Fail closed.
      if (found.coverage.unsearched.length > 0) {
        throw new UserError(tr.wf("err.redactUnsearched", { pages: formatPageRanges(found.coverage.unsearched) }));
      }
      for (const p of [...found.coverage.undecodable, ...found.coverage.textless]) uncovered.add(p);
      ctx.progress(((i + 1) / terms.length) * 0.5);
    }
  } finally {
    void held.pdf?.then((p) => p.close(), () => undefined);
  }
  if (uncovered.size > 0) warn(tr.wf("warn.redactUncovered", { pages: formatPageRanges([...uncovered]) }));
  // Nothing found: the Redact tool has nothing to run either.
  if (marks.length === 0) return bytes;
  const state = addMarks(initialMarks(), marks);
  const sizes = await engine.pageSizes(bytes);
  const planned = await engine.redactPlan(bytes, marksToRects(state.marks, sizes));
  const rasters = planned.filter((p) => p.reason !== null).map((p) => p.page);
  if (rasters.length > 0) throw new UserError(tr.wf("err.redactRaster", { pages: formatPageRanges(rasters) }));
  try {
    return (await engine.redactPdf(bytes, toJob(state.marks, sizes, { fill: "black", removeMetadata: true }, []))).bytes;
  } catch (err) {
    const late = neededRasters(err instanceof Error ? err.message : String(err));
    if (late) throw new UserError(tr.wf("err.redactRaster", { pages: formatPageRanges(late) }));
    throw err;
  }
}

export const STEPS: readonly StepDef[] = DEFS;
const BY_ID = new Map(DEFS.map((d) => [d.id, d]));

export function stepDef(id: StepId): StepDef {
  return BY_ID.get(id)!;
}

export { isStepId };

/** A field's problem, in the UI language, or null. */
export function fieldProblem(field: FieldSpec, value: SettingValue | undefined, tr: Tr): string | null {
  switch (field.kind) {
    case "choice":
      return field.options.includes(value as string | number) ? null : tr.wf("problem.range", { min: field.options[0], max: field.options[field.options.length - 1] });
    case "number":
      return typeof value === "number" && Number.isInteger(value) && value >= field.min && value <= field.max
        ? null
        : tr.wf("problem.range", { min: field.min, max: field.max });
    case "text":
      return typeof value === "string" && value.length <= field.maxLength ? null : tr.wf("problem.tooLong", { max: field.maxLength });
    case "secret":
    case "toggle":
      return null;
  }
}

/** The first problem of a step's settings (fields in order, then across fields), or null. */
export function stepProblem(id: StepId, s: Settings, tr: Tr): string | null {
  const def = stepDef(id);
  for (const f of def.fields) {
    const p = fieldProblem(f, s[f.key], tr);
    if (p) return p;
  }
  return def.check?.(s, tr) ?? null;
}
