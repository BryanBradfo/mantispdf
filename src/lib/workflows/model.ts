/**
 * A workflow: an ordered list of steps with their settings. Pure order rules: an input step only
 * first, a final step only last, at most one of each, at most `MAX_STEPS` steps. The editor never
 * produces an invalid order: the add menu and the moves go through these functions.
 */
import { STEPS, isStepId, stepDef, stepProblem, type FieldSpec, type SettingValue, type Settings, type StepId, type Tr } from "./steps";

export const MAX_STEPS = 8;

export interface WorkflowStep {
  /** Stable key for lists and drag and drop. */
  key: string;
  id: StepId;
  settings: Settings;
}

let keySeq = 0;
export const newStepKey = (): string => `s${++keySeq}`;

export function makeStep(id: StepId, tr: Tr, overrides: Settings = {}): WorkflowStep {
  return { key: newStepKey(), id, settings: { ...stepDef(id).defaults(tr), ...overrides } };
}

const roleOf = (id: StepId) => stepDef(id).role;

/** Why `ids` is not a valid order, or null. */
export type OrderProblem = "empty" | "tooMany" | "inputNotFirst" | "finalNotLast";

export function orderProblem(ids: readonly StepId[]): OrderProblem | null {
  if (ids.length === 0) return "empty";
  if (ids.length > MAX_STEPS) return "tooMany";
  if (ids.some((id, i) => roleOf(id) === "input" && i !== 0)) return "inputNotFirst";
  if (ids.some((id, i) => roleOf(id) === "final" && i !== ids.length - 1)) return "finalNotLast";
  return null;
}

/** Why `id` cannot be added to `ids`, or null. */
export type AddBlock = "full" | "firstTaken" | "lastTaken";

export function addBlock(ids: readonly StepId[], id: StepId): AddBlock | null {
  if (ids.length >= MAX_STEPS) return "full";
  const role = roleOf(id);
  if (role === "input" && ids.length > 0 && roleOf(ids[0]) === "input") return "firstTaken";
  if (role === "final" && ids.length > 0 && roleOf(ids[ids.length - 1]) === "final") return "lastTaken";
  return null;
}

/** Where `id` goes when added: an input step first, a final step last, any other before a final step. */
export function insertIndex(ids: readonly StepId[], id: StepId): number {
  const role = roleOf(id);
  if (role === "input") return 0;
  if (role === "final") return ids.length;
  return ids.length > 0 && roleOf(ids[ids.length - 1]) === "final" ? ids.length - 1 : ids.length;
}

/** `steps` with `step` added at its place, or null when it cannot be added. */
export function addStep(steps: readonly WorkflowStep[], step: WorkflowStep): WorkflowStep[] | null {
  const ids = steps.map((s) => s.id);
  if (addBlock(ids, step.id)) return null;
  const next = [...steps];
  next.splice(insertIndex(ids, step.id), 0, step);
  return next;
}

/** `steps` with the step at `from` moved to `to`, or null when that order is not valid. */
export function moveStep(steps: readonly WorkflowStep[], from: number, to: number): WorkflowStep[] | null {
  if (from === to || from < 0 || to < 0 || from >= steps.length || to >= steps.length) return null;
  const next = [...steps];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return orderProblem(next.map((s) => s.id)) ? null : next;
}

export function removeStep(steps: readonly WorkflowStep[], key: string): WorkflowStep[] {
  return steps.filter((s) => s.key !== key);
}

export function updateSettings(steps: readonly WorkflowStep[], key: string, patch: Settings): WorkflowStep[] {
  return steps.map((s) => (s.key === key ? { ...s, settings: { ...s.settings, ...patch } } : s));
}

/** The first step's index and problem, in the UI language, or null when every step is ready. */
export function firstStepProblem(steps: readonly WorkflowStep[], tr: Tr): { index: number; problem: string } | null {
  for (const [index, s] of steps.entries()) {
    const problem = stepProblem(s.id, s.settings, tr);
    if (problem) return { index, problem };
  }
  return null;
}

/** What the run's files must be: the first step's input, or one PDF when the chain starts with a PDF step. */
export function accepts(steps: readonly WorkflowStep[]): "pdf" | "pdfs" | "images" {
  const first = steps[0];
  return first && stepDef(first.id).role === "input" ? stepDef(first.id).accepts : "pdf";
}

/** The steps as the table shows them: the first, the ones between, the last. */
export function columns<T>(steps: readonly T[]): { first: T | null; then: T[]; last: T | null } {
  if (steps.length === 0) return { first: null, then: [], last: null };
  if (steps.length === 1) return { first: steps[0], then: [], last: null };
  return { first: steps[0], then: steps.slice(1, -1), last: steps[steps.length - 1] };
}

/**
 * A setting read back from storage: kept when the field takes it (secrets never), else the default.
 */
export function restoreValue(field: FieldSpec, raw: unknown, fallback: SettingValue): SettingValue {
  switch (field.kind) {
    case "secret":
      return fallback;
    case "choice":
      return (typeof raw === "string" || typeof raw === "number") && field.options.includes(raw) ? raw : fallback;
    case "number":
      return typeof raw === "number" && Number.isInteger(raw) && raw >= field.min && raw <= field.max ? raw : fallback;
    case "text":
      return typeof raw === "string" && raw.length <= field.maxLength ? raw : fallback;
    case "toggle":
      return typeof raw === "boolean" ? raw : fallback;
  }
}

/** The settings of step `id` from unknown JSON: known fields only, secrets empty. */
export function restoreSettings(id: StepId, raw: unknown, tr: Tr): Settings {
  const def = stepDef(id);
  const defaults = def.defaults(tr);
  const source = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: Record<string, SettingValue> = { ...defaults };
  for (const f of def.fields) out[f.key] = restoreValue(f, source[f.key], defaults[f.key]);
  return out;
}

/** The settings safe to store: every field but the secrets. */
export function storableSettings(id: StepId, s: Settings): Record<string, SettingValue> {
  const out: Record<string, SettingValue> = {};
  for (const f of stepDef(id).fields) if (f.kind !== "secret" && s[f.key] !== undefined) out[f.key] = s[f.key];
  return out;
}

/** The step with its secret fields emptied (what a saved workflow keeps in memory too). */
export function withoutSecrets(step: WorkflowStep): WorkflowStep {
  const cleared: Record<string, SettingValue> = {};
  for (const f of stepDef(step.id).fields) if (f.kind === "secret") cleared[f.key] = "";
  return { ...step, settings: { ...step.settings, ...cleared } };
}

/** Steps read back from unknown JSON: unknown step ids dropped; null when what is left is not a valid order. */
export function restoreSteps(raw: unknown, tr: Tr): WorkflowStep[] | null {
  if (!Array.isArray(raw)) return null;
  const steps: WorkflowStep[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue;
    const { step, settings } = item as { step?: unknown; settings?: unknown };
    if (!isStepId(step)) continue;
    steps.push({ key: newStepKey(), id: step, settings: restoreSettings(step, settings, tr) });
  }
  return orderProblem(steps.map((s) => s.id)) ? null : steps;
}

/** Every step id, in menu order. */
export const STEP_IDS: readonly StepId[] = STEPS.map((s) => s.id);
