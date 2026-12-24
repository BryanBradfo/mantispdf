import type { PptxReport } from "./convert";
import type { PptxProblem } from "./package";

export interface PptxRequest {
  bytes: Uint8Array;
  includeHidden: boolean;
}

/** `fonts`: a font file could not be fetched; `failed`: anything else. */
export type PptxFailure = PptxProblem | "fonts" | "failed";

export type PptxResponse =
  | { type: "progress"; done: number; total: number }
  | { type: "done"; pdf: Uint8Array; report: PptxReport }
  | { type: "failed"; problem: PptxFailure; details: string };
