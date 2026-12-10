/**
 * Saved workflows, in localStorage: a name, the step ids and their non-secret settings. Never a file,
 * never a password (secret fields are left out when saving and empty when read back). Reading is
 * defensive: bad JSON gives an empty list, unknown step ids are dropped, a workflow whose steps are
 * no longer in a valid order is dropped.
 */
import { newStepKey, restoreSteps, storableSettings, withoutSecrets, type WorkflowStep } from "./model";
import type { Tr } from "./steps";

export const SAVED_KEY = "mantis.workflows.v1";
export const MAX_SAVED = 50;
export const MAX_NAME = 60;

export interface SavedWorkflow {
  id: string;
  name: string;
  steps: WorkflowStep[];
}

type Store = Pick<Storage, "getItem" | "setItem">;

/** localStorage, or null where it cannot be used (private mode, server). */
export function browserStore(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadSaved(store: Store | null, tr: Tr): SavedWorkflow[] {
  let raw: unknown;
  try {
    raw = JSON.parse(store?.getItem(SAVED_KEY) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: SavedWorkflow[] = [];
  const ids = new Set<string>();
  for (const item of raw.slice(0, MAX_SAVED)) {
    if (item === null || typeof item !== "object") continue;
    const { id, name, steps } = item as { id?: unknown; name?: unknown; steps?: unknown };
    if (typeof id !== "string" || id === "" || ids.has(id)) continue;
    if (typeof name !== "string" || name.trim() === "") continue;
    const restored = restoreSteps(steps, tr);
    if (!restored) continue;
    ids.add(id);
    out.push({ id, name: name.trim().slice(0, MAX_NAME), steps: restored });
  }
  return out;
}

/** The JSON stored for `list`: names, step ids and settings without secrets. */
export function serializeSaved(list: readonly SavedWorkflow[]): string {
  return JSON.stringify(
    list.map((w) => ({ id: w.id, name: w.name, steps: w.steps.map((s) => ({ step: s.id, settings: storableSettings(s.id, s.settings) })) })),
  );
}

function write(store: Store | null, list: readonly SavedWorkflow[]): void {
  try {
    store?.setItem(SAVED_KEY, serializeSaved(list));
  } catch {
    // Storage full or refused: the list still works for this visit.
  }
}

/** `list` with a new workflow first (oldest dropped past `MAX_SAVED`), written to `store`. */
export function addSaved(store: Store | null, list: readonly SavedWorkflow[], name: string, steps: readonly WorkflowStep[], id = newSavedId()): SavedWorkflow[] {
  const kept = steps.map((s) => ({ ...withoutSecrets(s), key: newStepKey() }));
  const next = [{ id, name: name.trim().slice(0, MAX_NAME), steps: kept }, ...list].slice(0, MAX_SAVED);
  write(store, next);
  return next;
}

export function deleteSaved(store: Store | null, list: readonly SavedWorkflow[], id: string): SavedWorkflow[] {
  const next = list.filter((w) => w.id !== id);
  write(store, next);
  return next;
}

function newSavedId(): string {
  return `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
