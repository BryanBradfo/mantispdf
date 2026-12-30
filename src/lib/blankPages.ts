/**
 * Finds the blank pages of a PDF: each page is drawn locally, and what differs from its paper is
 * measured. One measure answers all three levels, so changing the level needs no second pass.
 */

/** `strict`: nothing at all. `normal`: dust and thin edge shadows ignored. `scan`: also show-through, spots and punch holes. */
export type BlankLevel = "strict" | "normal" | "scan";
export const BLANK_LEVELS: readonly BlankLevel[] = ["strict", "normal", "scan"];

/** `check`: nearly empty, or blank to the eye but holding something. Never removed without being asked. */
export type PageVerdict = "blank" | "check" | "content";
export type PageVerdicts = Record<BlankLevel, PageVerdict>;

const RENDER_DPI = 100;
const MAX_RENDER_PX = 1600;
/** Side of the squares the paper's tone is read in, in points (scans are never evenly lit). */
const TILE_PT = 18;
/** The paper may drift this much from one square to the next, and this much in all. */
const TILE_STEP = 12;
const PAPER_DRIFT = 60;
/** Darker or more vivid than this, the page is a coloured or black page, not blank paper. */
const DARKEST_PAPER = 128;
const MOST_VIVID_PAPER = 70;
/** Below this share of the page (a page number, "left blank on purpose"), the page is to be checked. */
const LITTLE_INK = 0.001;
/** Specks covering more than this are a pattern or a pale picture, not dust. */
const MAX_DUST = 0.003;
/** A shadow covers at least this share of the side it touches. */
const SHADOW_LENGTH = 0.2;
/** Enough ink to call it content without looking at the rest. */
const PLENTY = 0.01;

interface Rules {
  threshold: number;
  /** Marks no larger than this are dust, in points. */
  speck: number;
  /** Long marks along an edge and no thicker than this are the scanner's shadows, in points. */
  edge: number;
  holes: boolean;
}

/** The middle value of a 256-bin histogram of `count` values. */
function median(bins: Uint32Array, count: number): number {
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += bins[v];
    if (seen * 2 >= count) return v;
  }
  return 255;
}

/** How far each pixel is from the paper around it, the paper's noise, and whether any pixel differs at all. */
function differences(data: Uint8ClampedArray | Uint8Array, width: number, height: number, tile: number) {
  const cols = Math.ceil(width / tile);
  const rows = Math.ceil(height / tile);
  const tones = new Uint8Array(cols * rows * 3);
  const bins = new Uint32Array(256);
  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      const x1 = Math.min(width, (tx + 1) * tile);
      const y1 = Math.min(height, (ty + 1) * tile);
      const count = (x1 - tx * tile) * (y1 - ty * tile);
      for (let c = 0; c < 3; c++) {
        bins.fill(0);
        for (let y = ty * tile; y < y1; y++) {
          for (let x = tx * tile; x < x1; x++) bins[data[(y * width + x) * 4 + c]]++;
        }
        tones[(ty * cols + tx) * 3 + c] = median(bins, count);
      }
    }
  }
  const paper = [0, 1, 2].map((c) => {
    bins.fill(0);
    for (let i = c; i < tones.length; i += 3) bins[tones[i]]++;
    return median(bins, cols * rows);
  });
  const gap = (i: number, r: number, g: number, b: number) =>
    Math.max(Math.abs(tones[i * 3] - r), Math.abs(tones[i * 3 + 1] - g), Math.abs(tones[i * 3 + 2] - b));

  // Paper spreads from the squares of the page's own tone to neighbours of nearly the same tone:
  // a slow shadow is still paper, a printed box with a clear side is not.
  const isPaper = new Uint8Array(cols * rows);
  const queue: number[] = [];
  for (let i = 0; i < isPaper.length; i++) {
    if (gap(i, paper[0], paper[1], paper[2]) <= TILE_STEP) {
      isPaper[i] = 1;
      queue.push(i);
    }
  }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q];
    const x = i % cols;
    const next = [x > 0 ? i - 1 : -1, x < cols - 1 ? i + 1 : -1, i - cols, i + cols];
    for (const n of next) {
      if (n < 0 || n >= isPaper.length || isPaper[n]) continue;
      if (gap(n, tones[i * 3], tones[i * 3 + 1], tones[i * 3 + 2]) > TILE_STEP) continue;
      if (gap(n, paper[0], paper[1], paper[2]) > PAPER_DRIFT) continue;
      isPaper[n] = 1;
      queue.push(n);
    }
  }

  const diff = new Uint8Array(width * height);
  let untouched = true;
  let paperPixels = 0;
  bins.fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const i = Math.floor(y / tile) * cols + Math.floor(x / tile);
      const lit = isPaper[i] === 1;
      const d = Math.max(
        Math.abs(data[p] - (lit ? tones[i * 3] : paper[0])),
        Math.abs(data[p + 1] - (lit ? tones[i * 3 + 1] : paper[1])),
        Math.abs(data[p + 2] - (lit ? tones[i * 3 + 2] : paper[2])),
      );
      diff[y * width + x] = d;
      if (lit) {
        bins[d]++;
        paperPixels++;
      }
      // The outermost pixel is left out: a picture that covers the page rarely ends on a whole pixel.
      const inside = x > 0 && y > 0 && x < width - 1 && y < height - 1;
      if (inside && untouched) {
        untouched = Math.max(Math.abs(data[p] - paper[0]), Math.abs(data[p + 1] - paper[1]), Math.abs(data[p + 2] - paper[2])) <= 2;
      }
    }
  }
  return { diff, untouched, noise: median(bins, paperPixels), coloured: Math.max(...paper) < DARKEST_PAPER || Math.max(...paper) - Math.min(...paper) > MOST_VIVID_PAPER };
}

/** Joins the pixels that stand out into marks, drops what the rules call dust, and judges what is left. */
function judge(diff: Uint8Array, width: number, height: number, pxPerPt: number, rules: Rules): PageVerdict {
  const total = width * height;
  const seen = new Uint8Array(total);
  const stack: number[] = [];
  let ink = 0;
  let dust = 0;
  for (let start = 0; start < total; start++) {
    if (seen[start] || diff[start] <= rules.threshold) continue;
    let [x0, y0, x1, y1, area] = [width, height, 0, 0, 0];
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const i = stack.pop()!;
      const x = i % width;
      const y = (i - x) / width;
      area++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const n = ny * width + nx;
          if (seen[n] || diff[n] <= rules.threshold) continue;
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    const w = (x1 - x0 + 1) / pxPerPt;
    const h = (y1 - y0 + 1) / pxPerPt;
    if (Math.max(w, h) <= rules.speck) {
      dust += area;
      continue;
    }
    const onSide = x0 <= 1 || x1 >= width - 2;
    const onEnd = y0 <= 1 || y1 >= height - 2;
    // A shadow runs along the edge; a letter of a line cut by the edge does not.
    const alongSide = onSide && w <= rules.edge && y1 - y0 >= height * SHADOW_LENGTH;
    const alongEnd = onEnd && h <= rules.edge && x1 - x0 >= width * SHADOW_LENGTH;
    if (alongSide || alongEnd) continue;
    if (rules.holes && isPunchHole(w, h, area / pxPerPt ** 2, x0 / pxPerPt, y0 / pxPerPt, (width - 1 - x1) / pxPerPt, (height - 1 - y1) / pxPerPt) && isSolid(diff, width, rules.threshold, x0, y0, x1, y1)) continue;
    ink += area;
    if (ink > total * PLENTY) return "content";
  }
  if (dust > total * MAX_DUST) return "content";
  if (ink === 0) return "blank";
  return ink < total * LITTLE_INK ? "check" : "content";
}

/** A filled disc of 4 to 9 mm whose near side is within 15 mm of an edge. */
function isPunchHole(w: number, h: number, area: number, ...toEdges: number[]): boolean {
  const [small, large] = w < h ? [w, h] : [h, w];
  return small >= 11 && large <= 26 && large / small <= 1.3 && area / (w * h) >= 0.65 && Math.min(...toEdges) <= 43;
}

/** Whether the disc in this box is dark all through its middle: a sticker with a number in it is not a hole. */
function isSolid(diff: Uint8Array, width: number, threshold: number, x0: number, y0: number, x1: number, y1: number): boolean {
  const [cx, cy, r] = [(x0 + x1) / 2, (y0 + y1) / 2, Math.min(x1 - x0, y1 - y0) * 0.35];
  for (let y = Math.ceil(cy - r); y <= cy + r; y++) {
    for (let x = Math.ceil(cx - r); x <= cx + r; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r && diff[y * width + x] <= threshold) return false;
    }
  }
  return true;
}

/** The verdict of each level on an RGBA picture of the page drawn at `pxPerPt` pixels per point. */
export function measurePage(data: Uint8ClampedArray | Uint8Array, width: number, height: number, pxPerPt: number): PageVerdicts {
  const { diff, untouched, noise, coloured } = differences(data, width, height, Math.max(8, Math.round(TILE_PT * pxPerPt)));
  if (coloured) return { strict: "content", normal: "content", scan: "content" };
  if (untouched) return { strict: "blank", normal: "blank", scan: "blank" };
  // A page made on a computer has no noise, so even a pale mark was put there; a scan needs more.
  const threshold = noise === 0 ? 8 : Math.min(50, 28 + 4 * noise);
  const normal = judge(diff, width, height, pxPerPt, { threshold, speck: 2.2, edge: 14, holes: false });
  const scan = judge(diff, width, height, pxPerPt, { threshold: 64, speck: 4.5, edge: 36, holes: true });
  return { strict: "content", normal, scan };
}

/** The same verdicts, with "blank" lowered to "check": the page holds something the eye cannot see. */
export function doubted(v: PageVerdicts): PageVerdicts {
  const lower = (x: PageVerdict): PageVerdict => (x === "blank" ? "check" : x);
  return { strict: lower(v.strict), normal: lower(v.normal), scan: lower(v.scan) };
}

/** The pages (1-based) that have `verdict` at `level`. */
export function pagesWith(verdicts: ReadonlyMap<number, PageVerdicts>, level: BlankLevel, verdict: PageVerdict): number[] {
  return [...verdicts].filter(([, v]) => v[level] === verdict).map(([page]) => page).sort((a, b) => a - b);
}

/** The user's own choices, page by page: true to remove it, false to keep it. They outlive a change of level. */
export type Choices = ReadonlyMap<number, boolean>;

/** The choices, with every page whose selection is not what `found` and the earlier choices give. */
export function noteChoices(choices: Choices, found: readonly number[], selected: readonly number[], total: number): Choices {
  const next = new Map(choices);
  for (let p = 1; p <= total; p++) {
    const on = selected.includes(p);
    if (on !== (choices.get(p) ?? found.includes(p))) next.set(p, on);
  }
  return next;
}

/** The pages to remove: those found, except where the user chose otherwise. */
export function withChoices(found: readonly number[], choices: Choices): number[] {
  const pages = new Set(found);
  for (const [p, on] of choices) {
    if (on) pages.add(p);
    else pages.delete(p);
  }
  return [...pages].sort((a, b) => a - b);
}

export interface FindOptions {
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/** A page that takes longer is given up and kept: pdf.js never returns from some damaged pictures. */
const PAGE_TIMEOUT_MS = 20_000;

class TookTooLong extends Error {}

/** `work`, given up after `ms` or as soon as `signal` aborts. */
function within<T>(work: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal!.reason);
    const timer = setTimeout(() => reject(new TookTooLong(`no answer after ${ms} ms`)), ms);
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    });
  });
}

interface OpenDocument {
  pdfjs: Pdfjs;
  pdf: PdfDocument;
  /** The same file, opened on first use so that anything unreadable is an error. */
  strict: () => Promise<PdfDocument>;
  /** Where the worker's messages arrive. */
  port: EventTarget;
  close: () => void;
}

/** Opens `bytes` in a pdf.js worker of its own, which `close` stops even in the middle of a page. */
async function open(bytes: Uint8Array, signal?: AbortSignal): Promise<OpenDocument> {
  const { pdfjs } = await import("./pdf");
  const worker = new pdfjs.PDFWorker();
  try {
    // A copy: pdf.js transfers the buffer to its worker, which would detach the caller's bytes.
    const pdf = await within(pdfjs.getDocument({ data: bytes.slice(), worker }).promise, PAGE_TIMEOUT_MS * 3, signal);
    let second: Promise<PdfDocument> | undefined;
    const strict = () => (second ??= pdfjs.getDocument({ data: bytes.slice(), worker, stopAtErrors: true }).promise);
    return { pdfjs, pdf, strict, port: worker.port as EventTarget, close: () => worker.destroy() };
  } catch (err) {
    worker.destroy();
    throw err;
  }
}

/** Measures every page of `bytes` with pdf.js. A page that cannot be drawn is never called blank. */
export async function findBlankPages(bytes: Uint8Array, { onProgress, signal }: FindOptions = {}): Promise<Map<number, PageVerdicts>> {
  const out = new Map<number, PageVerdicts>();
  let doc = await open(bytes, signal);
  const total = doc.pdf.numPages;
  try {
    for (let n = 1; n <= total; n++) {
      try {
        out.set(n, await within(examine(doc, n), PAGE_TIMEOUT_MS, signal));
      } catch (err) {
        if (signal?.aborted) throw err;
        console.warn("blank-pages", n, err);
        out.set(n, { strict: "check", normal: "check", scan: "check" });
        if (err instanceof TookTooLong && n < total) {
          doc.close();
          doc = await open(bytes, signal);
        }
      }
      onProgress?.(n, total);
    }
    return out;
  } finally {
    doc.close();
  }
}

async function examine(doc: OpenDocument, n: number): Promise<PageVerdicts> {
  const page = await doc.pdf.getPage(n);
  const canvas = document.createElement("canvas");
  try {
    const natural = page.getViewport({ scale: 1 });
    const scale = Math.min(RENDER_DPI / 72, MAX_RENDER_PX / Math.max(natural.width, natural.height));
    const viewport = page.getViewport({ scale });
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("2D canvas unavailable");
    // The print intent does not wait for the screen to refresh, which stops in a hidden tab.
    await page.render({ canvasContext: ctx, viewport, intent: "print" }).promise;
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const verdicts = measurePage(image.data, image.width, image.height, scale);
    return BLANK_LEVELS.some((l) => verdicts[l] === "blank") && (await holdsUnseen(doc, page, verdicts.strict === "blank")) ? doubted(verdicts) : verdicts;
  } finally {
    page.cleanup();
    canvas.width = 0; // release the backing store immediately
    canvas.height = 0;
  }
}

type Pdfjs = typeof import("./pdf").pdfjs;
type PdfDocument = Awaited<ReturnType<Pdfjs["getDocument"]>["promise"]>;
type PdfPage = Awaited<ReturnType<PdfDocument["getPage"]>>;
/** pdf.js's store of decoded pictures: a picture it could not decode is given as null. */
interface ObjectStore {
  get(id: string, whenReady: (data: unknown) => void): void;
}

/** Whether pdf.js could not decode the picture `id` of `page`. Those of several pages are kept with the document. */
function isBroken(page: PdfPage, id: string): Promise<boolean> {
  const store = (id.startsWith("g_") ? page.commonObjs : page.objs) as unknown as ObjectStore;
  return new Promise((resolve) => store.get(id, (data) => resolve(data === null)));
}

/** The kind of message pdf.js's worker sends when a stream (here the drawing commands) fails. */
const STREAM_ERROR = 5;

/**
 * Whether a page that looks blank holds something: invisible text, a form field, a note, a layer, or
 * a picture pdf.js could not decode (it then draws nothing and reports no error, so the thumbnail is
 * white too). `untouched` is false when the page has marks that were taken for dust.
 */
async function holdsUnseen({ pdfjs, strict, port }: OpenDocument, page: PdfPage, untouched: boolean): Promise<boolean> {
  const annotations = await page.getAnnotations();
  if (annotations.some((a: { subtype?: string }) => a.subtype !== "Link" && a.subtype !== "Popup")) return true;
  const { items } = await page.getTextContent();
  if (items.some((item) => "str" in item && item.str.trim() !== "")) return true;

  // Read again by a pdf.js that fails on what it would otherwise leave out without a word.
  // Its error only shows in the worker's messages: the page object ends the list as if all were well.
  const again = await (await strict()).getPage(page.pageNumber);
  let failed = false;
  const listen = (e: Event) => {
    if ((e as MessageEvent<{ stream?: number } | null>).data?.stream === STREAM_ERROR) failed = true;
  };
  port.addEventListener("message", listen);
  try {
    const { fnArray, argsArray } = await again.getOperatorList({ intent: "print" });
    // The list can end before `listen` has had its turn at the same message.
    await new Promise((resolve) => setTimeout(resolve));
    if (failed) return true;
    const { OPS } = pdfjs;
    const pictures: number[] = [
      OPS.paintImageXObject, OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObject, OPS.paintInlineImageXObjectGroup,
      OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask,
    ];
    let scanned = false;
    for (let i = 0; i < fnArray.length; i++) {
      const args: unknown = argsArray[i];
      const first: unknown = Array.isArray(args) ? args[0] : undefined;
      if (fnArray[i] === OPS.beginMarkedContentProps && first === "OC") return true;
      if (!pictures.includes(fnArray[i])) continue;
      scanned = true;
      if (typeof first === "string" && (await isBroken(again, first))) return true;
    }
    // Dust comes from a scanner: on a page without any picture, the faintest mark was drawn there.
    return !untouched && !scanned;
  } catch {
    return true;
  } finally {
    port.removeEventListener("message", listen);
    again.cleanup();
  }
}
