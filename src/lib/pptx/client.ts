import type { PptxReport } from "./convert";
import type { PptxFailure, PptxRequest, PptxResponse } from "./protocol";

/** Why a conversion failed; `details` is the raw text for a problem we did not expect. */
export class PptxConversionError extends Error {
  constructor(
    readonly problem: PptxFailure,
    readonly details = "",
  ) {
    super(details || problem);
  }
}

/** The parts of a Worker used here (lets tests inject a fake). */
export interface PptxWorkerLike {
  postMessage(msg: PptxRequest, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: MessageEvent<PptxResponse>) => void) | null;
  onerror: ((e: Event) => void) | null;
}

const defaultSpawn = (): PptxWorkerLike =>
  new Worker(new URL("../../workers/pptx.worker.ts", import.meta.url), { type: "module" }) as unknown as PptxWorkerLike;

/**
 * Converts a presentation in a worker of its own, thrown away at the end: that frees the fonts and
 * pictures it loaded, and makes cancelling (`signal`) immediate. `bytes` is copied, not taken.
 */
export function convertPptx(
  bytes: Uint8Array,
  options: { includeHidden: boolean; signal: AbortSignal; onProgress: (done: number, total: number) => void },
  spawn: () => PptxWorkerLike = defaultSpawn,
): Promise<{ pdf: Uint8Array; report: PptxReport }> {
  const { signal } = options;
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
        options.onProgress(data.done, data.total);
        return;
      }
      end();
      if (data.type === "done") resolve({ pdf: data.pdf, report: data.report });
      else reject(new PptxConversionError(data.problem, data.details));
    };
    // The script did not load, or the worker died (out of memory).
    worker.onerror = (e) => {
      end();
      reject(new PptxConversionError("failed", (e as ErrorEvent).message ?? ""));
    };
    const copy = bytes.slice();
    worker.postMessage({ bytes: copy, includeHidden: options.includeHidden }, [copy.buffer]);
  });
}
