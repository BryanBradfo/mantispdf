/** The ready-made workflows with their settings. Names come from the `workflows` namespace (`preset.<id>`). */
import { makeStep, type WorkflowStep } from "./model";
import { presetStepIds, type PresetId, type StepId } from "./catalog";
import type { Settings, Tr } from "./steps";

export { PRESET_IDS, isPresetId, presetStepIds, presetTools, type PresetId } from "./catalog";

/** Settings a preset sets on its steps (the others keep the step's defaults). */
const OVERRIDES: Partial<Record<PresetId, Partial<Record<StepId, (tr: Tr) => Settings>>>> = {
  // The watermark text is printed on the page: the tool's own default, in the UI language.
  confidentialCopy: { watermark: (tr) => ({ text: tr.watermark("defaultText") }) },
  print2: { nUp: () => ({ perSheet: 2 }) },
};

/** A fresh copy of a preset's steps (new keys, defaults filled in). */
export function presetSteps(id: PresetId, tr: Tr): WorkflowStep[] {
  return presetStepIds(id).map((step) => makeStep(step, tr, OVERRIDES[id]?.[step]?.(tr) ?? {}));
}
