import { TOOLS, type ToolId } from "./tools";

/**
 * Recently used and pinned tools, in localStorage. Only tool ids are stored, never file names or
 * data. Reads tolerate anything (bad JSON, unknown or repeated ids, blocked storage).
 */
export const RECENT_KEY = "mantis:recent";
export const PINNED_KEY = "mantis:pinned";
export const MAX_RECENT = 6;

const KNOWN = new Set<string>(TOOLS.map((t) => t.id));

function readIds(key: string): ToolId[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return [];
  }
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const ids: ToolId[] = [];
  for (const v of parsed) {
    if (typeof v === "string" && KNOWN.has(v) && !seen.has(v)) {
      seen.add(v);
      ids.push(v as ToolId);
    }
  }
  return ids;
}

function writeIds(key: string, ids: readonly ToolId[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    // Storage blocked or full: the list lasts until the page closes (the snapshot below keeps it).
  }
}

interface Prefs {
  recent: readonly ToolId[];
  pinned: readonly ToolId[];
}

const EMPTY: Prefs = { recent: [], pinned: [] };
let snapshot: Prefs | null = null;
const listeners = new Set<() => void>();

function emit(next: Prefs) {
  snapshot = next;
  for (const l of listeners) l();
}

/** The current lists (stable object between changes, for `useSyncExternalStore`). */
export function getToolPrefs(): Prefs {
  if (!snapshot) snapshot = { recent: readIds(RECENT_KEY), pinned: readIds(PINNED_KEY) };
  return snapshot;
}

/** Server and prerender snapshot: nothing (the rows render on the client only). */
export function getServerToolPrefs(): Prefs {
  return EMPTY;
}

export function subscribeToolPrefs(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab changed the lists.
  const onStorage = (e: StorageEvent) => {
    if (e.key === RECENT_KEY || e.key === PINNED_KEY || e.key === null) {
      snapshot = null;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** A tool page was opened: it moves to the front of the recent list (at most `MAX_RECENT`). */
export function recordRecent(id: ToolId): void {
  const recent = [id, ...getToolPrefs().recent.filter((r) => r !== id)].slice(0, MAX_RECENT);
  writeIds(RECENT_KEY, recent);
  emit({ ...getToolPrefs(), recent });
}

export function isPinned(id: ToolId): boolean {
  return getToolPrefs().pinned.includes(id);
}

/** Pins (at the end, keeping the order the person chose) or unpins a tool. */
export function togglePin(id: ToolId): void {
  const current = getToolPrefs().pinned;
  const pinned = current.includes(id) ? current.filter((p) => p !== id) : [...current, id];
  writeIds(PINNED_KEY, pinned);
  emit({ ...getToolPrefs(), pinned });
}

/** Forgets the cached snapshot (tests reset localStorage between cases). */
export function resetToolPrefsCache(): void {
  snapshot = null;
}
