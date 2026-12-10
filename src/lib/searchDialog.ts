/** Open state of the one Ctrl+K tool search dialog (mounted by the header, opened from anywhere). */
let open = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (next === open) return;
  open = next;
  for (const l of listeners) l();
}

export function isSearchOpen(): boolean {
  return open;
}

export function subscribeSearch(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function openSearch(): void {
  set(true);
}

export function closeSearch(): void {
  set(false);
}

/** True while focus is in a place that takes typing (inputs, text areas, selects, contenteditable). */
export function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) {
    return !["button", "checkbox", "radio", "submit", "reset", "file", "range", "color", "image"].includes(el.type);
  }
  return false;
}

/**
 * The shortcut that opens the dialog: Cmd+K on Apple keyboards, Ctrl+K elsewhere (on a Mac, Ctrl+K
 * deletes to the end of the line in text fields, so it is left alone), and "/" when not typing in a field.
 */
export function isSearchShortcut(e: KeyboardEvent, mac = isMacLike()): boolean {
  if (e.defaultPrevented || e.altKey) return false;
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (mod && !e.shiftKey && e.key.toLowerCase() === "k") return true;
  return e.key === "/" && !e.ctrlKey && !e.metaKey && !isEditableTarget(e.target);
}

/** Apple keyboards show ⌘ (the hint reads "⌘K" there, "CTRL K" elsewhere). */
export function isMacLike(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? nav.platform ?? "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}
