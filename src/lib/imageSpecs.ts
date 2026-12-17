/**
 * Images (JPEG, PNG, WebP, GIF, BMP, HEIC) to the engine's `images-to-pdf` input: the Images to PDF
 * tool's reading loop, shared by its page and the workflow step so both build the same PDF.
 */
import { UserError } from "../i18n/describeError";
import type { NsT } from "../i18n/nsT";
import { HeicUnreadableError } from "./heic/client";
import {
  BudgetError,
  decodeToRgba,
  isJpeg,
  jpegPassthrough,
  orientationToTransform,
  readExifOrientation,
  readJpegFrame,
  type ImageInputSpec,
  type ImageLayoutSpec,
} from "./imageInput";
import { composeTransform, inputBytesProblem, pixelBudgetProblem, totalSizeProblem, type Quarter } from "./imagesToPdf";
import { mmToPt, PAPER_SIZES, type Orientation } from "./geometryJob";

/** The Images to PDF tool's starting layout (its page and the workflow step). */
export const IMAGES_DEFAULTS = { paper: "A4", orientation: "auto", marginMm: 10 } as const satisfies {
  paper: keyof typeof PAPER_SIZES;
  orientation: Orientation;
  marginMm: number;
};

/** The layout the tool sends for its default settings. */
export function defaultImagesLayout(): ImageLayoutSpec {
  const [w, h] = PAPER_SIZES[IMAGES_DEFAULTS.paper];
  return { page: [w, h], orientation: IMAGES_DEFAULTS.orientation, margin: mmToPt(IMAGES_DEFAULTS.marginMm) };
}

export interface ImageItemInput {
  file: File;
  /** The person's extra quarter turn. */
  rotate: Quarter;
}

export interface ImageSpecsResult {
  specs: ImageInputSpec[];
  /** Names of the HEIC photos that could not be read: left out, the other images still make the PDF. */
  skipped: string[];
}

export interface ImageSpecsOptions {
  /** Reading image `index` (0-based) of `total`. */
  onImage?: (index: number, total: number) => void;
  /** False once the run was superseded: the loop stops and returns what it has. */
  isCurrent?: () => boolean;
  /** Turns an unknown error into its message (the page's `describe`). */
  describe: (err: unknown) => string;
  /** The HEIC fallback of `decodeToRgba` (tests replace it). */
  decode?: typeof decodeToRgba;
}

/**
 * Reads `items` in order into engine image specs: JPEGs passed through (EXIF orientation applied by
 * the viewer), everything else decoded to RGBA. Budget problems and unreadable images throw a
 * `UserError` in the UI language; a broken HEIC is skipped unless it is the only image.
 */
export async function buildImageSpecs(items: readonly ImageItemInput[], t: NsT<"imagesToPdf">, options: ImageSpecsOptions): Promise<ImageSpecsResult> {
  const decode = options.decode ?? decodeToRgba;
  const isCurrent = options.isCurrent ?? (() => true);
  // The files alone must fit the engine's input budget: checked before any is read.
  const sizeProblem = totalSizeProblem(items.map((it) => ({ name: it.file.name, size: it.file.size })), t);
  if (sizeProblem) throw new UserError(sizeProblem);
  const specs: ImageInputSpec[] = [];
  const skipped: string[] = [];
  // Bytes handed to the engine so far: JPEG files plus 4 per decoded pixel.
  let usedBytes = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const name = it.file.name;
    // 1-based, as numbered on the cards.
    const label = t("imageLabel", { n: i + 1, name });
    options.onImage?.(i, items.length);
    let passthrough = false;
    if (isJpeg(new Uint8Array(await it.file.slice(0, 3).arrayBuffer()))) {
      const tooMuch = inputBytesProblem(name, it.file.size, usedBytes, t);
      if (tooMuch) throw new UserError(tooMuch);
      const bytes = new Uint8Array(await it.file.arrayBuffer());
      const frame = readJpegFrame(bytes);
      const tooBig = frame && pixelBudgetProblem(label, frame.width, frame.height, t);
      if (tooBig) throw new UserError(tooBig);
      // 12-bit, lossless and arithmetic-coded JPEGs are decoded below instead.
      if (jpegPassthrough(bytes)) {
        const tf = composeTransform(orientationToTransform(readExifOrientation(bytes)), it.rotate);
        usedBytes += bytes.length;
        specs.push({ kind: "jpeg", bytes, rotate: tf.rotate, flipX: tf.flipX });
        passthrough = true;
      }
    }
    if (!passthrough) {
      let decoded: Awaited<ReturnType<typeof decodeToRgba>>;
      try {
        // Refused before the pixel buffer is allocated.
        decoded = await decode(it.file, (w, h) => pixelBudgetProblem(label, w, h, t) ?? inputBytesProblem(name, w * h * 4, usedBytes, t));
      } catch (err) {
        // A budget refusal carries our own (translated) message.
        if (err instanceof BudgetError) throw new UserError(err.message);
        // A broken HEIC fails alone, unless it was the only image.
        if (err instanceof HeicUnreadableError && items.length > 1) {
          skipped.push(name);
          if (!isCurrent()) return { specs, skipped };
          continue;
        }
        throw new UserError(t("couldNotRead", { name, error: options.describe(err) }));
      }
      const { width, height, pixels } = decoded;
      const tf = composeTransform({ rotate: 0, flipX: false }, it.rotate);
      usedBytes += pixels.length;
      specs.push({ kind: "rgba", width, height, pixels, rotate: tf.rotate, flipX: tf.flipX });
    }
    if (!isCurrent()) return { specs, skipped };
  }
  if (specs.length === 0) throw new UserError(t("noneReadable"));
  return { specs, skipped };
}
