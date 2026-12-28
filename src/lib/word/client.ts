import { runConversion, type ConversionOptions, type ConversionWorker } from "../office/client";
import type { WordReport } from "./convert";

export interface WordRequest {
  bytes: Uint8Array;
}

const spawnWorker = () => new Worker(new URL("../../workers/word.worker.ts", import.meta.url), { type: "module" }) as unknown as ConversionWorker<WordRequest, WordReport>;

/** Converts a Word document in a worker of its own. */
export const convertWord = (bytes: Uint8Array, options: ConversionOptions) => runConversion({ bytes }, options, spawnWorker);
