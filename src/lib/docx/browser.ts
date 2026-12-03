import type { EncodedImage, DocxPageLike } from "./convert";
import type { Rect } from "./graphics";

/**
 * The browser side of the Word export's pictures: pdf.js hands most images over as ImageBitmaps,
 * and vector figures are cut out of a page render. Both are encoded with an OffscreenCanvas
 * (`convertToBlob`) where there is one, else with a canvas element.
 */

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;

/** Photos (opaque, at least this many pixels) are stored as JPEG; everything else as PNG. */
export const JPEG_MIN_PIXELS = 200_000;
const JPEG_QUALITY = 0.92;
/** A page render stays under this many pixels (very large pages get a lower scale). */
const MAX_RENDER_PIXELS = 16_000_000;

function makeCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c;
}

function context(c: AnyCanvas): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D {
  const ctx = c.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new Error("Could not get a 2D canvas context");
  return ctx;
}

async function toBytes(c: AnyCanvas, type: "image/png" | "image/jpeg"): Promise<Uint8Array | null> {
  const blob =
    "convertToBlob" in c
      ? await c.convertToBlob({ type, quality: JPEG_QUALITY })
      : await new Promise<Blob | null>((resolve) => c.toBlob(resolve, type, JPEG_QUALITY));
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

/** Every pixel fully opaque. */
function opaque(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, width: number, height: number): boolean {
  const data = ctx.getImageData(0, 0, width, height).data;
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
  return true;
}

/** An ImageBitmap from pdf.js as file bytes: JPEG for an opaque photo, PNG otherwise. */
export async function encodeBitmap(bitmap: unknown): Promise<EncodedImage | null> {
  const b = bitmap as { width?: number; height?: number };
  if (!b?.width || !b.height) return null;
  const c = makeCanvas(b.width, b.height);
  const ctx = context(c);
  ctx.drawImage(bitmap as CanvasImageSource, 0, 0);
  const photo = b.width * b.height >= JPEG_MIN_PIXELS && opaque(ctx, b.width, b.height);
  const bytes = await toBytes(c, photo ? "image/jpeg" : "image/png");
  return bytes ? { bytes, ext: photo ? "jpeg" : "png" } : null;
}

interface RenderablePage {
  getViewport(params: { scale: number }): { width: number; height: number };
  render(params: { canvasContext: CanvasRenderingContext2D; viewport: unknown; annotationMode?: number }): { promise: Promise<void> };
}

/**
 * `renderRegion` and `releasePage` for the converter: the page is rendered once (white background, no
 * annotations) at the asked scale, each figure is cut out of it as a PNG, and the render is freed once
 * the page is done. Any failure gives null (the figure's text then stays in the flow).
 */
export function regionRenderer(annotationModeDisable: number) {
  const renders = new WeakMap<object, Promise<{ canvas: HTMLCanvasElement; scale: number } | null>>();
  const renderPage = (page: RenderablePage, wanted: number) => {
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(wanted, Math.sqrt(MAX_RENDER_PIXELS / Math.max(1, base.width * base.height)));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return Promise.resolve(null);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return page
      .render({ canvasContext: ctx, viewport, annotationMode: annotationModeDisable })
      .promise.then(() => ({ canvas, scale }))
      .catch(() => null);
  };
  const renderRegion = async (page: DocxPageLike, r: Rect, scale: number): Promise<Uint8Array | null> => {
    try {
      let job = renders.get(page);
      if (!job) {
        job = renderPage(page as unknown as RenderablePage, scale);
        renders.set(page, job);
      }
      const done = await job;
      if (!done) return null;
      const s = done.scale;
      const w = Math.max(1, Math.round((r.x1 - r.x0) * s));
      const h = Math.max(1, Math.round((r.y1 - r.y0) * s));
      const out = makeCanvas(w, h);
      context(out).drawImage(done.canvas, Math.round(r.x0 * s), Math.round(r.y0 * s), w, h, 0, 0, w, h);
      const bytes = await toBytes(out, "image/png");
      out.width = out.height = 0;
      return bytes;
    } catch {
      return null;
    }
  };
  /** Frees the page render (a zero-sized canvas gives its memory back at once, Safari included). */
  const releasePage = (page: DocxPageLike) => {
    const job = renders.get(page);
    renders.delete(page);
    void job?.then((done) => {
      if (done) done.canvas.width = done.canvas.height = 0;
    });
  };
  return { renderRegion, releasePage };
}
