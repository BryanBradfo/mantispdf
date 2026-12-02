import { MAX_DECODE_PIXELS } from "../decodeLimits";
import type { HeicFailure, HeicRequest, HeicResponse } from "./protocol";

/** The parts of libheif-js used here (its HeifDecoder wrapper); tests pass a double. */
export interface HeifImageLike {
  /** Size after the file's transformations (irot, imir, clap), as `display` paints it. */
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  /** Decodes to interleaved RGBA with the transformations applied; `null` when decoding failed. */
  display(
    target: { data: Uint8ClampedArray; width: number; height: number },
    done: (result: { data: Uint8ClampedArray; width: number; height: number } | null) => void,
  ): void;
  free(): void;
}

export interface LibheifLike {
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImageLike[]; decoder: unknown };
  /** Releases a decoder's context (the wrapper has no method for it). */
  heif_context_free?(context: unknown): void;
}

type Post = (res: HeicResponse, transfer?: Transferable[]) => void;

/** A failed decode, with the reason the client sees. The texts are translated by describeError. */
class HeicError extends Error {
  constructor(
    readonly reason: HeicFailure,
    message: string,
  ) {
    super(message);
  }
}

const unreadable = () => new HeicError("unreadable", "This HEIC photo could not be read");
const notLoaded = () => new HeicError("load", "The HEIC decoder could not be loaded. Connect to the internet once and try again.");
const tooLarge = () => new HeicError("too-large", "Image is too large to decode (limit 100 megapixels)");

/**
 * The worker's message handler, without `self` (tests drive it with a libheif double). libheif is
 * loaded on the first decode and kept; a failed load is retried on the next one. Each decode uses its
 * own context (the wrapper frees the previous one on every `decode`), released when it ends.
 *
 * libheif-js decodes the pixels inside its own `setTimeout` callback, out of reach of a try/catch: if it
 * throws there (a WebAssembly trap), the worker's `unhandledrejection`/`error` listener calls `failActive`,
 * which fails every decode in that stage and drops the libheif instance (the next decode starts a fresh one).
 */
export function createHeicHandler(load: () => Promise<LibheifLike>, post: Post, maxPixels = MAX_DECODE_PIXELS) {
  let lib: Promise<LibheifLike> | null = null;
  /** Decodes waiting for the caller's go, by request id. */
  const waiting = new Map<number, (go: boolean) => void>();
  /** Decodes whose pixels libheif is painting, by request id: resolving false fails them. */
  const painting = new Map<number, (painted: boolean) => void>();

  const libheif = (): Promise<LibheifLike> => {
    if (!lib) {
      lib = load().catch(() => {
        lib = null;
        throw notLoaded();
      });
    }
    return lib;
  };

  async function decode(id: number, bytes: ArrayBuffer): Promise<void> {
    const heif = await libheif();
    const decoder = new heif.HeifDecoder();
    let images: HeifImageLike[] = [];
    try {
      try {
        images = decoder.decode(new Uint8Array(bytes));
      } catch {
        throw unreadable();
      }
      // A HEIC can hold several top-level images (bursts, edits): only the primary one is converted.
      const image = images.find((im) => im.is_primary()) ?? images[0];
      if (!image) throw unreadable();
      const width = image.get_width();
      const height = image.get_height();
      if (!(width >= 1 && height >= 1)) throw unreadable();
      if (width * height > maxPixels) throw tooLarge();

      // The caller checks its own budget on the real size before any pixel is allocated.
      const go = await new Promise<boolean>((resolve) => {
        waiting.set(id, resolve);
        post({ type: "size", id, width, height });
      });
      if (!go) return;

      const data = new Uint8ClampedArray(width * height * 4);
      const painted = await new Promise<boolean>((resolve) => {
        painting.set(id, resolve);
        image.display({ data, width, height }, (r) => resolve(r !== null));
      });
      if (!painted) throw unreadable();
      post({ type: "success", id, width, height, pixels: data.buffer }, [data.buffer]);
    } finally {
      waiting.delete(id);
      painting.delete(id);
      // After a trap the instance may be broken: releasing must not hide the failure being reported.
      try {
        for (const im of images) im.free();
        if (decoder.decoder) heif.heif_context_free?.(decoder.decoder);
      } catch {
        lib = null;
      }
      decoder.decoder = null;
    }
  }

  async function handle(msg: HeicRequest): Promise<void> {
    switch (msg?.type) {
      case "decode":
        try {
          await decode(msg.id, msg.bytes);
        } catch (err) {
          const f = err instanceof HeicError ? err : unreadable();
          post({ type: "failure", id: msg.id, reason: f.reason, error: f.message });
        }
        return;
      case "proceed":
      case "abort":
        waiting.get(msg.id)?.(msg.type === "proceed");
        waiting.delete(msg.id);
        return;
      default:
        return;
    }
  }

  /** libheif threw outside our reach while painting: those decodes answer unreadable, libheif is reloaded. */
  function failActive(): void {
    if (painting.size === 0) return;
    lib = null;
    for (const resolve of painting.values()) resolve(false);
    painting.clear();
  }

  return Object.assign(handle, { failActive });
}
