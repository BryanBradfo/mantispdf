import type { OfficeProblem } from "../pptx/package";

/** `fonts`: a font file could not be fetched; `failed`: anything else. */
export type ConversionFailure = OfficeProblem | "fonts" | "failed";

export type ConversionResponse<R> =
  | { type: "progress"; done: number; total: number }
  | { type: "done"; pdf: Uint8Array; report: R }
  | { type: "failed"; problem: ConversionFailure; details: string };

/** Why a conversion failed; `details` is the raw text for a problem we did not expect. */
export class ConversionError extends Error {
  constructor(
    readonly problem: ConversionFailure,
    readonly details = "",
  ) {
    super(details || problem);
  }
}

/** The parts of a Worker used here (lets tests inject a fake). */
export interface ConversionWorker<Q, R> {
  postMessage(msg: Q, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: MessageEvent<ConversionResponse<R>>) => void) | null;
  onerror: ((e: Event) => void) | null;
}

export interface ConversionOptions {
  signal: AbortSignal;
  onProgress: (done: number, total: number) => void;
}

/**
 * Converts a document in a worker of its own, thrown away at the end: that frees the fonts and
 * pictures it loaded, and makes cancelling (`signal`) immediate. The bytes are copied, not taken.
 */
export function runConversion<Q extends { bytes: Uint8Array }, R>(request: Q, { signal, onProgress }: ConversionOptions, spawn: () => ConversionWorker<Q, R>): Promise<{ pdf: Uint8Array; report: R }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Cancelled", "AbortError"));
      return;
    }
    const worker = spawn();
    const end = () => {
      signal.removeEventListener("abort", abort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };
    const abort = () => {
      end();
      reject(new DOMException("Cancelled", "AbortError"));
    };
    signal.addEventListener("abort", abort);
    worker.onmessage = ({ data }) => {
      if (data.type === "progress") {
        onProgress(data.done, data.total);
        return;
      }
      end();
      if (data.type === "done") resolve({ pdf: data.pdf, report: data.report });
      else reject(new ConversionError(data.problem, data.details));
    };
    // The script did not load, or the worker died (out of memory).
    worker.onerror = (e) => {
      end();
      reject(new ConversionError("failed", (e as ErrorEvent).message ?? ""));
    };
    const bytes = request.bytes.slice();
    worker.postMessage({ ...request, bytes }, [bytes.buffer]);
  });
}
