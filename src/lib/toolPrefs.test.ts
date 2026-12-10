import { beforeEach, describe, expect, it } from "vitest";
import { getToolPrefs, isPinned, MAX_RECENT, PINNED_KEY, RECENT_KEY, recordRecent, resetToolPrefsCache, subscribeToolPrefs, togglePin } from "./toolPrefs";

beforeEach(() => {
  localStorage.clear();
  resetToolPrefsCache();
});

describe("toolPrefs", () => {
  it("starts empty", () => {
    expect(getToolPrefs()).toEqual({ recent: [], pinned: [] });
  });

  it("tolerates bad JSON, non-arrays, unknown and repeated ids", () => {
    localStorage.setItem(RECENT_KEY, "{not json");
    localStorage.setItem(PINNED_KEY, JSON.stringify(["merge", "nope", 3, "merge", null, "split"]));
    expect(getToolPrefs()).toEqual({ recent: [], pinned: ["merge", "split"] });
    localStorage.setItem(RECENT_KEY, JSON.stringify({ merge: true }));
    resetToolPrefsCache();
    expect(getToolPrefs().recent).toEqual([]);
  });

  it("recent: most recent first, no repeats, capped at 6", () => {
    for (const id of ["merge", "split", "rotate", "crop", "resize", "nUp", "ocr"] as const) recordRecent(id);
    recordRecent("split");
    const recent = getToolPrefs().recent;
    expect(recent).toHaveLength(MAX_RECENT);
    expect(recent).toEqual(["split", "ocr", "nUp", "resize", "crop", "rotate"]);
    expect(JSON.parse(localStorage.getItem(RECENT_KEY)!)).toEqual(recent);
  });

  it("pins keep the order they were pinned in; a second toggle unpins", () => {
    togglePin("sign");
    togglePin("merge");
    togglePin("ocr");
    expect(getToolPrefs().pinned).toEqual(["sign", "merge", "ocr"]);
    togglePin("merge");
    expect(getToolPrefs().pinned).toEqual(["sign", "ocr"]);
    expect(isPinned("sign")).toBe(true);
    expect(isPinned("merge")).toBe(false);
    expect(JSON.parse(localStorage.getItem(PINNED_KEY)!)).toEqual(["sign", "ocr"]);
  });

  it("stores tool ids only", () => {
    recordRecent("compress");
    togglePin("compress");
    expect(Object.keys(localStorage)).toEqual(expect.arrayContaining([RECENT_KEY, PINNED_KEY]));
    expect(localStorage.length).toBe(2);
    expect(localStorage.getItem(RECENT_KEY)).toBe('["compress"]');
  });

  it("notifies subscribers with a new snapshot", () => {
    let calls = 0;
    const off = subscribeToolPrefs(() => calls++);
    const before = getToolPrefs();
    togglePin("merge");
    expect(calls).toBe(1);
    expect(getToolPrefs()).not.toBe(before);
    off();
  });
});
