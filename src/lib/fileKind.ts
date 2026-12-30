import { HEAD_BYTES, hasHeicExtension } from "./heic/detect";
import { sniffImageType } from "./imagesToPdf";
import type { ToolId } from "./tools";

/**
 * The home page's universal drop: what each dropped file is (by magic bytes first, then MIME type and
 * extension), which group the drop falls in, and which tools to offer, in order. Pure except
 * `classifyFiles`, which reads a few KB at the head and tail of each file (never the whole file).
 */
export type FileKind = "pdf" | "image" | "heic" | "document" | "spreadsheet" | "presentation" | "unsupported";

export type DropGroup = "onePdf" | "severalPdfs" | "images" | "documents" | "spreadsheets" | "presentations" | "mixed" | "unsupported";

/** Bytes read at each end of a PDF to find `/Encrypt` (classic trailer at the end; linearized or xref-stream dictionaries near either end). */
export const ENCRYPT_PROBE_BYTES = 4096;
/** Where a `%PDF-` header may start (readers accept a little junk before it). */
const PDF_HEADER_WINDOW = 1024;

const latin1 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
};

function hasPdfHeader(head: Uint8Array): boolean {
  return latin1(head.subarray(0, PDF_HEADER_WINDOW)).includes("%PDF-");
}

/** What PowerPoint to PDF takes: the formats of an Office Open XML presentation, told by name or type (their bytes only say ZIP). */
export const PRESENTATION_ACCEPT =
  ".pptx,.pptm,.ppsx,.ppsm,.potx,.potm,application/vnd.openxmlformats-officedocument.presentationml.presentation";
const isPresentation = (file: { name: string; type: string }) =>
  /\.(ppt|pps|pot)[xm]$/i.test(file.name) || file.type === "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** What Word to PDF takes. */
export const DOCUMENT_ACCEPT = ".docx,.docm,.dotx,.dotm,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const isDocument = (file: { name: string; type: string }) =>
  /\.(doc|dot)[xm]$/i.test(file.name) || file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** What Excel to PDF takes. */
export const SPREADSHEET_ACCEPT = ".xlsx,.xlsm,.xltx,.xltm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const isSpreadsheet = (file: { name: string; type: string }) =>
  /\.(xls|xlt)[xm]$/i.test(file.name) || file.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The kind of one file: its leading bytes decide; without a known signature, its MIME type or extension. */
export function kindOf(file: { name: string; type: string }, head: Uint8Array): FileKind {
  if (hasPdfHeader(head)) return "pdf";
  const sniffed = sniffImageType(head.subarray(0, HEAD_BYTES));
  if (sniffed === "image/heic") return "heic";
  if (sniffed) return "image";
  if (isDocument(file)) return "document";
  if (isSpreadsheet(file)) return "spreadsheet";
  if (isPresentation(file)) return "presentation";
  // No signature we know: trust the name and type (the tool then validates for real).
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return "pdf";
  if (file.type === "image/heic" || file.type === "image/heif" || hasHeicExtension(file.name)) return "heic";
  if (/^image\/(jpeg|png|webp|gif|bmp)$/.test(file.type) || /\.(jpe?g|png|webp|gif|bmp)$/i.test(file.name)) return "image";
  return "unsupported";
}

/** True when the PDF's trailer area names an `/Encrypt` dictionary (a cheap check: a few KB at each end). */
export function looksEncrypted(head: Uint8Array, tail: Uint8Array): boolean {
  return /\/Encrypt\b/.test(latin1(tail)) || /\/Encrypt\b/.test(latin1(head));
}

export interface Probed<F> {
  file: F;
  kind: FileKind;
  /** PDFs only: an `/Encrypt` dictionary was seen. */
  encrypted: boolean;
}

export interface Classification<F> {
  group: DropGroup;
  pdfs: F[];
  /** Images, HEIC included, in drop order. */
  images: F[];
  /** Word documents. */
  documents: F[];
  /** Excel workbooks. */
  spreadsheets: F[];
  presentations: F[];
  unsupported: F[];
  /** At least one image and every image is HEIC. */
  allHeic: boolean;
  /** At least one PDF looks password-protected. */
  encrypted: boolean;
}

/** Groups probed files (drop order kept). */
export function classify<F>(probed: readonly Probed<F>[]): Classification<F> {
  const pdfs = probed.filter((p) => p.kind === "pdf");
  const images = probed.filter((p) => p.kind === "image" || p.kind === "heic");
  const unsupported = probed.filter((p) => p.kind === "unsupported").map((p) => p.file);
  const documents = probed.filter((p) => p.kind === "document").map((p) => p.file);
  const spreadsheets = probed.filter((p) => p.kind === "spreadsheet").map((p) => p.file);
  const presentations = probed.filter((p) => p.kind === "presentation").map((p) => p.file);
  const group: DropGroup =
    [pdfs, images, documents, spreadsheets, presentations].filter((l) => l.length > 0).length > 1
      ? "mixed"
      : pdfs.length > 1
        ? "severalPdfs"
        : pdfs.length === 1
          ? "onePdf"
          : images.length > 0
            ? "images"
            : documents.length > 0
              ? "documents"
              : spreadsheets.length > 0
                ? "spreadsheets"
                : presentations.length > 0
                  ? "presentations"
                  : "unsupported";
  return {
    group,
    pdfs: pdfs.map((p) => p.file),
    images: images.map((p) => p.file),
    documents,
    spreadsheets,
    presentations,
    unsupported,
    allHeic: images.length > 0 && images.every((p) => p.kind === "heic"),
    encrypted: pdfs.some((p) => p.encrypted),
  };
}

/** Tools for one PDF, in the order the home offers them (spec: convert, organise, compress, edit, sign, security, OCR, compare). */
export const ONE_PDF_ORDER: readonly ToolId[] = [
  "pdfToWord", "pdfToExcel", "pdfToMarkdown", "pdfToImage", "extractImages",
  "organize", "split", "rotate", "removePages", "removeBlankPages", "extractPages", "crop", "resize", "nUp",
  "compress",
  "editPdf", "fillForm", "watermark", "pageNumbers", "headerFooter", "bates",
  "sign",
  "encrypt", "unlock", "redact", "sanitize", "removeMetadata", "editMetadata",
  "ocr", "compare",
];

/** Tools that take several PDFs at once (their drop zone is `multiple`). */
export const MULTI_PDF_TOOLS: readonly ToolId[] = ["merge", "organize", "bates"];

export interface Suggestion<F> {
  tool: ToolId;
  /** The files this tool receives (a mixed drop gives PDFs to PDF tools and images to image tools). */
  files: F[];
}

function pdfSuggestions<F>(pdfs: F[], encrypted: boolean): Suggestion<F>[] {
  if (pdfs.length === 0) return [];
  let order: ToolId[];
  if (pdfs.length === 1) order = [...ONE_PDF_ORDER];
  else {
    const first: ToolId[] = ["merge", ...(pdfs.length === 2 ? (["compare"] as const) : []), "organize", "bates"];
    order = [...first, ...ONE_PDF_ORDER.filter((id) => !first.includes(id) && id !== "compare")];
  }
  // A password-protected PDF has to be unlocked before most tools can read it.
  if (encrypted) order = ["unlock", ...order.filter((id) => id !== "unlock")];
  return order.map((tool) => ({ tool, files: pdfs }));
}

/** The tools to offer for a drop, in order; empty when nothing dropped is supported. */
export function suggestTools<F>(c: Classification<F>): Suggestion<F>[] {
  const images: Suggestion<F>[] =
    c.images.length === 0
      ? []
      : c.allHeic
        ? [{ tool: "heicToPdf", files: c.images }, { tool: "imagesToPdf", files: c.images }]
        : [{ tool: "imagesToPdf", files: c.images }];
  const documents: Suggestion<F>[] = c.documents.length > 0 ? [{ tool: "wordToPdf", files: c.documents }] : [];
  const sheets: Suggestion<F>[] = c.spreadsheets.length > 0 ? [{ tool: "excelToPdf", files: c.spreadsheets }] : [];
  const slides: Suggestion<F>[] = c.presentations.length > 0 ? [{ tool: "powerpointToPdf", files: c.presentations }] : [];
  // A mixed drop: the converters to PDF first (each with its files), then the PDF tools (with the PDFs).
  return [...documents, ...sheets, ...slides, ...images, ...pdfSuggestions(c.pdfs, c.encrypted)];
}

/** A PDF found by its bytes but not typed as one: retyped (in memory) so the tool's `isPdfFile` check accepts it. */
function asPdf(file: File): File {
  return file.type === "application/pdf" ? file : new File([file], file.name, { type: "application/pdf", lastModified: file.lastModified });
}

/** Reads each file's head (and, for PDFs, its tail) and classifies the drop. */
export async function classifyFiles(files: readonly File[]): Promise<Classification<File>> {
  const probed = await Promise.all(
    files.map(async (file): Promise<Probed<File>> => {
      const head = new Uint8Array(await file.slice(0, ENCRYPT_PROBE_BYTES).arrayBuffer());
      const kind = kindOf(file, head);
      if (kind !== "pdf") return { file, kind, encrypted: false };
      const tail = file.size > ENCRYPT_PROBE_BYTES ? new Uint8Array(await file.slice(-ENCRYPT_PROBE_BYTES).arrayBuffer()) : new Uint8Array();
      return { file: asPdf(file), kind, encrypted: looksEncrypted(head, tail) };
    }),
  );
  return classify(probed);
}

/** A long file name shortened in the middle, its extension kept ("a-very-long-re…port.pdf"). */
export function shortName(name: string, max = 40): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : "";
  const stem = name.slice(0, name.length - ext.length);
  const keep = Math.max(2, max - ext.length - 1);
  const head = Math.ceil(keep * 0.6);
  return `${stem.slice(0, head)}…${stem.slice(stem.length - (keep - head))}${ext}`;
}
