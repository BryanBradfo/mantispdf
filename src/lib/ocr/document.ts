/**
 * One OCR run over a whole PDF in the browser: starts the tesseract pool, opens the document in
 * pdf.js and reads every page through `runPipeline`. Shared by the OCR tool and the workflow step,
 * so both recognise a document the same way. The engine and the pdf.js document are always
 * released at the end (or on a cancel).
 */
import { pdfjs } from "../pdf";
import { OCR_CANCELLED, OcrEngine, ocrWorkerCount, type OcrProgress } from "./engine";
import type { OcrLanguage } from "./languages";
import { runPipeline, type PipelinePage } from "./pipeline";
import { renderPageImage } from "./render";

export interface RecogniseOptions {
  bytes: Uint8Array;
  /** Visible size of every page in points (`pageSizes`). */
  sizes: readonly [number, number][];
  languages: readonly OcrLanguage[];
  /** Skip pages that already have text. */
  skipText: boolean;
  /** Aborts the engine start (core and model downloads). */
  signal?: AbortSignal;
  /** Checked before every page. */
  isCancelled: () => boolean;
  /** The engine once started (the caller terminates it to cancel a run). */
  onEngine?: (engine: OcrEngine) => void;
  /** Engine start progress (language data download). */
  onLoading?: (p: OcrProgress) => void;
  /** The engine started and the document is open: pages are read next. */
  onStarted?: () => void;
  onPageStart?: (page: number) => void;
  onPageProgress?: (page: number, fraction: number) => void;
  onPageDone?: (page: PipelinePage) => void;
}

/** The worker count for this device (one page per worker at a time). */
export function ocrWorkers(): number {
  return ocrWorkerCount(typeof navigator === "undefined" ? undefined : navigator.hardwareConcurrency);
}

/** Recognises every page of `bytes`; the results come in page order. */
export async function recogniseDocument(o: RecogniseOptions): Promise<PipelinePage[]> {
  const workers = ocrWorkers();
  let engine: OcrEngine | null = null;
  let doc: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]> | null = null;
  try {
    engine = await OcrEngine.create(o.languages, { workers, origin: window.location.origin, signal: o.signal, onProgress: o.onLoading });
    o.onEngine?.(engine);
    if (o.isCancelled()) throw new Error(OCR_CANCELLED);
    doc = await pdfjs.getDocument({ data: o.bytes.slice() }).promise;
    const pdf = doc;
    o.onStarted?.();
    return await runPipeline(
      {
        pageCount: o.sizes.length,
        pageSize: (n) => o.sizes[n - 1],
        textItems: async (n) => {
          const p = await pdf.getPage(n);
          const content = await p.getTextContent();
          p.cleanup();
          return content.items;
        },
        render: (n) => renderPageImage(pdf, n),
      },
      engine,
      {
        lanes: workers,
        skipText: o.skipText,
        isCancelled: o.isCancelled,
        onPageStart: o.onPageStart,
        onPageProgress: o.onPageProgress,
        onPageDone: o.onPageDone,
      },
    );
  } finally {
    void engine?.terminate();
    void doc?.destroy();
  }
}
