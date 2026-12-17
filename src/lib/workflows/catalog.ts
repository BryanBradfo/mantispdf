/**
 * The light part of the workflow registry: every step's place, tool and input, and the ready-made
 * workflows' steps. No engine code: the home band, the search and the prerender read it.
 */
import type { ToolId } from "../tools";

export type StepId =
  | "pdfs"
  | "images"
  | "unlock"
  | "rotate"
  | "removePages"
  | "compress"
  | "resize"
  | "nUp"
  | "pageNumbers"
  | "headerFooter"
  | "watermark"
  | "bates"
  | "ocr"
  | "sanitize"
  | "removeMetadata"
  | "setMetadata"
  | "redact"
  | "flatten"
  | "encrypt"
  | "split";

/** Where a step may stand: first only (it reads the files), anywhere between, or last only. */
export type StepRole = "input" | "transform" | "final";

export interface StepEntry {
  role: StepRole;
  /** The single tool this step reuses (its icon, its engine operation). */
  tool: ToolId;
  /** What the run's files must be when this step comes first. */
  accepts: "pdf" | "pdfs" | "images";
}

const T = (role: StepRole, tool: ToolId, accepts: StepEntry["accepts"] = "pdf"): StepEntry => ({ role, tool, accepts });

/** Every step, in the add menu's order. */
export const CATALOG: Readonly<Record<StepId, StepEntry>> = {
  pdfs: T("input", "merge", "pdfs"),
  images: T("input", "imagesToPdf", "images"),
  unlock: T("input", "unlock"),
  rotate: T("transform", "rotate"),
  removePages: T("transform", "removePages"),
  compress: T("transform", "compress"),
  resize: T("transform", "resize"),
  nUp: T("transform", "nUp"),
  pageNumbers: T("transform", "pageNumbers"),
  headerFooter: T("transform", "headerFooter"),
  watermark: T("transform", "watermark"),
  bates: T("transform", "bates"),
  ocr: T("transform", "ocr"),
  sanitize: T("transform", "sanitize"),
  removeMetadata: T("transform", "removeMetadata"),
  setMetadata: T("transform", "editMetadata"),
  redact: T("transform", "redact"),
  flatten: T("transform", "fillForm"),
  encrypt: T("final", "encrypt"),
  split: T("final", "split"),
};

export const STEP_IDS = Object.keys(CATALOG) as StepId[];

export function isStepId(value: unknown): value is StepId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CATALOG, value);
}

export type PresetId = "cleanShare" | "mergeNumberProtect" | "scansSearchable" | "confidentialCopy" | "print2";

/** The ready-made workflows (spec section 3); their own settings are in `presets.ts`. */
const PRESETS: readonly { id: PresetId; steps: readonly StepId[] }[] = [
  { id: "cleanShare", steps: ["sanitize", "removeMetadata", "compress"] },
  { id: "mergeNumberProtect", steps: ["pdfs", "pageNumbers", "encrypt"] },
  { id: "scansSearchable", steps: ["images", "ocr", "compress"] },
  { id: "confidentialCopy", steps: ["redact", "watermark", "removeMetadata"] },
  { id: "print2", steps: ["nUp", "pageNumbers"] },
];

export const PRESET_IDS: readonly PresetId[] = PRESETS.map((p) => p.id);

export function isPresetId(value: unknown): value is PresetId {
  return typeof value === "string" && (PRESET_IDS as readonly string[]).includes(value);
}

export function presetStepIds(id: PresetId): StepId[] {
  return [...PRESETS.find((p) => p.id === id)!.steps];
}

/** The tools the ready-made workflows use, once each in order (the Workflows guide's related tools). */
export function presetTools(): ToolId[] {
  return [...new Set(PRESET_IDS.flatMap((id) => presetStepIds(id).map((s) => CATALOG[s].tool)))];
}
