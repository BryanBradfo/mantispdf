import type { ToolId } from "./tools";

/** Who files can be handed to: a tool page, or the Workflows page. */
export type HandoffTarget = ToolId | "workflows";

/**
 * Files chosen on the home page, handed to the tool the person opens next. IN MEMORY ONLY: a
 * module-level slot (never storage, never the URL), taken once by the tool's drop zone.
 *
 * Lifetime: a handoff nobody claims is dropped after `HANDOFF_TTL_MS`. Once the matching tool page
 * mounts it claims the handoff (no more expiry: a slow phone may take a while to load the page and
 * start the engine); the claim ends when the files are taken, when the page unmounts, or when the
 * engine fails to start (`reportEngineFailure`).
 */
export const HANDOFF_TTL_MS = 60_000;

interface Pending {
  tool: HandoffTarget;
  files: File[];
  at: number;
  /** A tool page holds it: no expiry. */
  claimed: boolean;
  /** Slots already taken (Compare reads file 0 into Original and file 1 into Modified). */
  taken: Set<number>;
}

let pending: Pending | null = null;
let expiry: ReturnType<typeof setTimeout> | null = null;
let release: ReturnType<typeof setTimeout> | null = null;

function stopTimers() {
  if (expiry !== null) clearTimeout(expiry);
  if (release !== null) clearTimeout(release);
  expiry = release = null;
}

export function clearHandoff(): void {
  pending = null;
  stopTimers();
}

function live(now: number): Pending | null {
  if (pending && !pending.claimed && now - pending.at > HANDOFF_TTL_MS) clearHandoff();
  return pending;
}

/** Hands `files` to `tool` (replacing any earlier handoff). */
export function setHandoff(tool: HandoffTarget, files: readonly File[], now = Date.now()): void {
  clearHandoff();
  if (files.length === 0) return;
  pending = { tool, files: [...files], at: now, claimed: false, taken: new Set() };
  expiry = setTimeout(() => {
    if (pending && !pending.claimed) clearHandoff();
  }, HANDOFF_TTL_MS);
}

/** The tool page mounted: it holds the handoff until it takes the files or unmounts. True when there is one. */
export function claimHandoff(tool: HandoffTarget, now = Date.now()): boolean {
  const p = live(now);
  if (!p || p.tool !== tool) return false;
  p.claimed = true;
  stopTimers();
  return true;
}

/**
 * The tool page unmounted: its claimed handoff is dropped. Deferred by a tick, so a remount of the
 * same page (React StrictMode in development) claims it again first.
 */
export function releaseHandoff(tool: HandoffTarget): void {
  if (!pending || pending.tool !== tool || !pending.claimed) return;
  if (release !== null) clearTimeout(release);
  release = setTimeout(() => {
    release = null;
    if (pending && pending.tool === tool) clearHandoff();
  }, 0);
}

/**
 * The files waiting for `tool`, or null. Without `slot`, every file, and the handoff is cleared.
 * With `slot`, only that file (null when there is none); cleared once every file has been taken.
 */
export function takeHandoff(tool: HandoffTarget, slot?: number, now = Date.now()): File[] | null {
  const p = live(now);
  if (!p || p.tool !== tool) return null;
  if (slot === undefined) {
    clearHandoff();
    return p.files;
  }
  const file = p.files[slot];
  if (!file || p.taken.has(slot)) return null;
  p.taken.add(slot);
  if (p.taken.size >= p.files.length) clearHandoff();
  return [file];
}

/** True while files (or, with `slot`, that file) wait for `tool`. Never exposes file data. */
export function hasHandoff(tool: HandoffTarget, slot?: number, now = Date.now()): boolean {
  const p = live(now);
  if (!p || p.tool !== tool) return false;
  return slot === undefined || (slot < p.files.length && !p.taken.has(slot));
}

// The PDF engine of the page could not start: a claimed handoff cannot be opened.
const failureListeners = new Set<() => void>();

export function reportEngineFailure(): void {
  for (const l of failureListeners) l();
}

export function subscribeEngineFailure(listener: () => void): () => void {
  failureListeners.add(listener);
  return () => failureListeners.delete(listener);
}
