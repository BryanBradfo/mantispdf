import init, { SlideWriter } from "mantis-wasm";
import { createFontLoader } from "../lib/fonts/loader";
import type { ConversionResponse } from "../lib/office/client";
import type { PptxTools } from "../lib/pptx/convert";
import { FontLoadError, OfficeError } from "../lib/pptx/package";
import type { Decoder } from "../lib/pptx/render";

/** Pictures the PDF cannot hold as they are, through the browser's own decoder. */
const decode: Decoder = async (bytes, type, maxWidth, maxHeight) => {
  // Office ignores a photo's EXIF turn, and transparent pixels must keep their colour.
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type }), { imageOrientation: "none", premultiplyAlpha: "none" });
  try {
    const scale = Math.min(1, maxWidth / bitmap.width, maxHeight / bitmap.height);
    const [width, height] = [Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale))];
    const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    return { width, height, pixels: new Uint8Array(context.getImageData(0, 0, width, height).data.buffer) };
  } finally {
    bitmap.close();
  }
};

/** Answers the one conversion this worker is started for (`lib/office/client`). */
export function serve<Q, R>(convert: (request: Q, tools: PptxTools) => Promise<{ pdf: Uint8Array; report: R }>): void {
  const run = async (request: Q, post: (msg: ConversionResponse<R>, transfer?: Transferable[]) => void) => {
    try {
      await init();
      const fonts = createFontLoader();
      const { pdf, report } = await convert(request, {
        writer: new SlideWriter(),
        manifest: await fonts.manifest().catch((e: unknown) => {
          throw new FontLoadError(String(e));
        }),
        font: (file) => fonts.font(file),
        decode,
        progress: (done, total) => post({ type: "progress", done, total }),
      });
      post({ type: "done", pdf, report }, [pdf.buffer]);
    } catch (e) {
      post({ type: "failed", problem: e instanceof OfficeError ? e.problem : e instanceof FontLoadError ? "fonts" : "failed", details: String(e) });
    }
  };
  // Only inside a real worker: importing this module in tests must not touch `self`.
  if (typeof self !== "undefined" && typeof document === "undefined") {
    self.onmessage = (e: MessageEvent<Q>) => void run(e.data, (msg, transfer) => (self as unknown as Worker).postMessage(msg, transfer ?? []));
  }
}
