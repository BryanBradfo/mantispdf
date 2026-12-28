import { runConversion, type ConversionOptions, type ConversionWorker } from "../office/client";
import type { PptxReport } from "./convert";

export interface PptxRequest {
  bytes: Uint8Array;
  includeHidden: boolean;
}

const spawnWorker = () => new Worker(new URL("../../workers/pptx.worker.ts", import.meta.url), { type: "module" }) as unknown as ConversionWorker<PptxRequest, PptxReport>;

/** Converts a presentation in a worker of its own. */
export const convertPptx = (bytes: Uint8Array, { includeHidden, ...options }: ConversionOptions & { includeHidden: boolean }) =>
  runConversion({ bytes, includeHidden }, options, spawnWorker);
