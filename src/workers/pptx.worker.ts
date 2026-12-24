import init, { SlideWriter } from "mantis-wasm";
import { createFontLoader } from "../lib/fonts/loader";
import { pptxToPdf } from "../lib/pptx/convert";
import { FontLoadError, PptxError } from "../lib/pptx/package";
import type { PptxRequest, PptxResponse } from "../lib/pptx/protocol";
import type { Decoder } from "../lib/pptx/render";

/** Pictures the PDF cannot hold as they are, through the browser's own decoder. */
const decode: Decoder = async (bytes, type, maxWidth, maxHeight) => {
  // Presentations ignore a photo's EXIF turn, and transparent pixels must keep their colour.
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

async function convert({ bytes, includeHidden }: PptxRequest, post: (msg: PptxResponse, transfer?: Transferable[]) => void): Promise<void> {
  try {
    await init();
    const fonts = createFontLoader();
    const { pdf, report } = await pptxToPdf(bytes, { includeHidden }, {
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
    post({ type: "failed", problem: e instanceof PptxError ? e.problem : e instanceof FontLoadError ? "fonts" : "failed", details: String(e) });
  }
}

// Only inside a real worker: importing this module in tests must not touch `self`.
if (typeof self !== "undefined" && typeof document === "undefined") {
  self.onmessage = (e: MessageEvent<PptxRequest>) => void convert(e.data, (msg, transfer) => (self as unknown as Worker).postMessage(msg, transfer ?? []));
}
