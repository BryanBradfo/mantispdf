import { runConversion, type ConversionOptions, type ConversionWorker } from "../office/client";
import type { ExcelOptions, ExcelReport } from "./convert";

export interface ExcelRequest extends ExcelOptions {
  bytes: Uint8Array;
}

const spawnWorker = () => new Worker(new URL("../../workers/excel.worker.ts", import.meta.url), { type: "module" }) as unknown as ConversionWorker<ExcelRequest, ExcelReport>;

/** Converts a workbook in a worker of its own. */
export const convertExcel = (bytes: Uint8Array, excel: ExcelOptions, options: ConversionOptions) => runConversion({ bytes, ...excel }, options, spawnWorker);
