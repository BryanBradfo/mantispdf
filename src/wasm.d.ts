declare module "mantis-wasm" {
  export default function init(): Promise<void>;
  export function get_page_count(pdf_bytes: Uint8Array): number;
  /** Font files kept in wasm memory for `layout_text` previews (the worker's font cache). */
  export class FontStore {
    constructor();
    has(id: string): boolean;
    /** Throws "Invalid edit settings: font" past 20 files or 64 MiB (nothing copied then). */
    add(id: string, bytes: Uint8Array): void;
    layout_text(ids: string[], text: string, size: number, width: number, height: number, align: string, line_height: number): unknown;
    free(): void;
  }
  export class WasmPdf {
    constructor(bytes: Uint8Array);
    page_count(): number;
    extract_range(start: number, end: number): Uint8Array;
    free(): void;
  }
  export function extract_pages(
    pdf_bytes: Uint8Array,
    page_start: number,
    page_end: number,
  ): Uint8Array;
  export function merge_pdfs(pdf_list: Uint8Array[]): Uint8Array;
  export function compress_pdf(pdf_bytes: Uint8Array, quality: number): Uint8Array;
  export function rotate_pdf(pdf_bytes: Uint8Array, rotations: Int32Array): Uint8Array;
  export function reorder_pages(pdf_bytes: Uint8Array, new_order: Uint32Array): Uint8Array;
  export function add_watermark(
    pdf_bytes: Uint8Array,
    text: string,
    font_size: number,
    opacity: number,
    angle_deg: number,
    r: number,
    g: number,
    b: number,
  ): Uint8Array;
  export function encrypt_pdf(
    pdf_bytes: Uint8Array,
    user_password: string,
    owner_password: string,
  ): Uint8Array;
  export function apply_page_plan(pdf_list: Uint8Array[], plan: Int32Array): Uint8Array;
  export class SanitizeOutput {
    bytes(): Uint8Array;
    /** [links_kept, links_dropped, comments_kept, comments_dropped, fields_flattened, warnings, too_deep_pages] */
    report(): Uint32Array;
    free(): void;
  }
  export function sanitize_pdf(pdf_bytes: Uint8Array, keep_comments: boolean): SanitizeOutput;
  export class StampOutput {
    bytes(): Uint8Array;
    stamped_pages(): number;
    free(): void;
  }
  export function stamp_pdf(pdf_bytes: Uint8Array, job: object): StampOutput;
  export function edit_pdf(pdf_bytes: Uint8Array, job: object): Uint8Array;
  /** The form fields; shape built by `forms::binding::form_to_js`. */
  export function list_form(pdf_bytes: Uint8Array): import("./lib/forms/model").FormInfo;
  /** `fonts`: `{ files: [{ id, bytes }], fields: [{ field, faces, fakeBold }] }` for values in Noto fonts. */
  export function fill_form(pdf_bytes: Uint8Array, values: object, flatten: boolean, fonts?: object): Uint8Array;
  /**
   * The PDF with an invisible OCR text layer; `pages` shaped as in `lib/ocr/textLayerWire`. Pages
   * that already had an OCR layer are left alone and listed in `alreadyOcrPages`.
   */
  export function add_text_layer(pdf_bytes: Uint8Array, pages: object): import("./lib/ocr/textLayerWire").TextLayerResultWire;
  /** Per page with areas: null reason, or why it needs a raster. Shapes in `lib/redact/toJob`. */
  export function redact_plan(pdf_bytes: Uint8Array, rects: object): import("./lib/redact/toJob").PageStatusWire[];
  /** The bytes to render rasters from: form fields flattened (values drawn), only links kept. */
  export function redact_prepare(pdf_bytes: Uint8Array): Uint8Array;
  /** The redacted bytes and summary, `widenedPages` included (pages whose fill box was widened). */
  export function redact(pdf_bytes: Uint8Array, job: object): import("./lib/redact/toJob").RedactResultWire;
  /**
   * Matches (flat per page in `pages`, grouped with context in `matches`), `unknownBoxes`, and
   * `unknownComplete`: the pages whose unknown text those boxes cover entirely, and
   * `textlessPages`: pages painting an image but no glyph (scans without a text layer).
   */
  export function redact_search(pdf_bytes: Uint8Array, query: string, options: object): import("./lib/redact/searchWire").RedactSearchResultWire;
  export function crop_pdf(pdf_bytes: Uint8Array, job: object): Uint8Array;
  export function resize_pdf(pdf_bytes: Uint8Array, job: object): Uint8Array;
  export class NupOutput {
    bytes(): Uint8Array;
    sheets(): number;
    /** Source pages (1-based) whose content could not be decoded. */
    undecodable(): Uint32Array;
    free(): void;
  }
  export function nup_pdf(pdf_bytes: Uint8Array, job: object): NupOutput;
  export class ExtractOutput {
    count(): number;
    page(i: number): number;
    index(i: number): number;
    is_jpeg(i: number): boolean;
    /** Original JPEG bytes (empty for an RGBA image). */
    bytes(i: number): Uint8Array;
    width(i: number): number;
    height(i: number): number;
    /** RGBA8 pixels (empty for a JPEG image). */
    pixels(i: number): Uint8Array;
    skipped_reasons(): string[];
    skipped_counts(): Uint32Array;
    free(): void;
  }
  export function extract_images(pdf_bytes: Uint8Array): ExtractOutput;
  export function images_to_pdf(images: object[], layout: object): Uint8Array;
  /** Visible [w, h] of every page in points, flattened: [w1, h1, w2, h2, ...]. */
  export function visible_page_sizes(pdf_bytes: Uint8Array): Float64Array;
  export function remove_metadata(pdf_bytes: Uint8Array): Uint8Array;
  /** [title, author, subject, keywords] */
  export function read_metadata(pdf_bytes: Uint8Array): string[];
  export function set_metadata(
    pdf_bytes: Uint8Array,
    title: string,
    author: string,
    subject: string,
    keywords: string,
  ): Uint8Array;
  export function unlock_pdf(pdf_bytes: Uint8Array, password: string): Uint8Array;
  /**
   * Writes the PDF of a presentation or a Word document page by page (lib/pptx, lib/word): vector drawing as PDF operators from
   * TypeScript, text laid out and shaped here. The arguments are described in crates/mantis-wasm/src/slides.rs.
   * Errors read "Invalid slide: ...". Fonts stay in wasm memory for good: one writer per worker.
   */
  export class SlideWriter {
    constructor();
    add_font(id: string, bytes: Uint8Array): number;
    layout(texts: string[], chains: string[], numbers: Float64Array, frame: Float64Array, tabs: Float64Array, rtl: number, justify: number): Float64Array;
    begin_page(width: number, height: number, title: string): void;
    ops(ops: string): void;
    text(paragraph: number, line: number, x: number, y: number, colours: string[]): void;
    text_runs(paragraph: number, line: number, x: number, y: number, colours: string[]): void;
    add_jpeg(bytes: Uint8Array): number;
    add_rgba(width: number, height: number, pixels: Uint8Array): number;
    use_image(index: number): string;
    add_shading(coords: Float64Array, stops: Float64Array, grey: boolean): number;
    use_shading(index: number): string;
    use_alpha(fill: number, stroke: number): string;
    use_mask(shading: number): string;
    link_url(rect: Float64Array, url: string): void;
    link_page(rect: Float64Array, page: number): void;
    /** `y` from the bottom of the page. */
    link_place(rect: Float64Array, page: number, y: number): void;
    add_bookmark(title: string, level: number, page: number, y: number): void;
    paragraph_count(): number;
    forget_paragraphs(count: number): void;
    /** Characters no font had a glyph for. */
    missing(): string;
    /** The PDF; the writer cannot be used after. */
    finish(): Uint8Array;
    free(): void;
  }
}
