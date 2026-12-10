import { afterEach, describe, expect, it, vi } from "vitest";
import { claimHandoff, clearHandoff, hasHandoff, HANDOFF_TTL_MS, releaseHandoff, setHandoff, takeHandoff } from "./handoff";

const file = (name: string) => new File(["x"], name, { type: "application/pdf" });

afterEach(() => {
  clearHandoff();
  vi.useRealTimers();
});

describe("handoff store", () => {
  it("gives the files to their tool once", () => {
    const a = file("a.pdf");
    setHandoff("pdfToWord", [a]);
    expect(takeHandoff("pdfToWord")).toEqual([a]);
    expect(takeHandoff("pdfToWord")).toBeNull();
  });

  it("is per tool: another tool gets nothing and does not clear it", () => {
    setHandoff("merge", [file("a.pdf"), file("b.pdf")]);
    expect(takeHandoff("split")).toBeNull();
    expect(takeHandoff("merge")?.map((f) => f.name)).toEqual(["a.pdf", "b.pdf"]);
  });

  it("expires after 60 s, on read and by timer", () => {
    setHandoff("compress", [file("a.pdf")], 1000);
    expect(takeHandoff("compress", undefined, 1000 + HANDOFF_TTL_MS + 1)).toBeNull();

    vi.useFakeTimers();
    setHandoff("compress", [file("a.pdf")]);
    expect(hasHandoff("compress")).toBe(true);
    vi.advanceTimersByTime(HANDOFF_TTL_MS + 1);
    expect(hasHandoff("compress")).toBe(false);
    expect(takeHandoff("compress")).toBeNull();
  });

  it("a newer handoff replaces the older one", () => {
    setHandoff("merge", [file("a.pdf")]);
    setHandoff("split", [file("b.pdf")]);
    expect(takeHandoff("merge")).toBeNull();
    expect(takeHandoff("split")?.[0].name).toBe("b.pdf");
  });

  it("slots: Compare takes file 0 and file 1 separately, then it is gone", () => {
    setHandoff("compare", [file("a.pdf"), file("b.pdf")]);
    expect(takeHandoff("compare", 1)?.[0].name).toBe("b.pdf");
    expect(takeHandoff("compare", 1)).toBeNull();
    expect(hasHandoff("compare")).toBe(true);
    expect(takeHandoff("compare", 0)?.[0].name).toBe("a.pdf");
    expect(hasHandoff("compare")).toBe(false);
  });

  it("slots: one file fills the first slot and the second gets nothing", () => {
    setHandoff("compare", [file("a.pdf")]);
    expect(takeHandoff("compare", 0)?.[0].name).toBe("a.pdf");
    expect(takeHandoff("compare", 1)).toBeNull();
  });

  it("an empty list hands nothing", () => {
    setHandoff("merge", []);
    expect(hasHandoff("merge")).toBe(false);
  });
});

describe("claims", () => {
  it("a claimed handoff no longer expires: a slow page and engine keep it", () => {
    vi.useFakeTimers();
    setHandoff("pdfToWord", [file("a.pdf")]);
    expect(claimHandoff("pdfToWord")).toBe(true);
    vi.advanceTimersByTime(HANDOFF_TTL_MS * 3);
    expect(takeHandoff("pdfToWord", undefined, Date.now() + HANDOFF_TTL_MS * 3)?.[0].name).toBe("a.pdf");
  });

  it("only the matching tool claims it", () => {
    setHandoff("merge", [file("a.pdf")]);
    expect(claimHandoff("split")).toBe(false);
    expect(claimHandoff("merge")).toBe(true);
  });

  it("an unclaimed handoff still expires", () => {
    vi.useFakeTimers();
    setHandoff("merge", [file("a.pdf")]);
    vi.advanceTimersByTime(HANDOFF_TTL_MS + 1);
    expect(claimHandoff("merge")).toBe(false);
  });

  it("released when the page unmounts, a tick later; a remount in between (StrictMode) keeps it", () => {
    vi.useFakeTimers();
    setHandoff("merge", [file("a.pdf")]);
    claimHandoff("merge");
    releaseHandoff("merge");
    claimHandoff("merge");
    vi.advanceTimersByTime(1);
    expect(hasHandoff("merge")).toBe(true);
    releaseHandoff("merge");
    vi.advanceTimersByTime(1);
    expect(hasHandoff("merge")).toBe(false);
  });

  it("hasHandoff with a slot: only that file, until taken", () => {
    setHandoff("compare", [file("a.pdf")]);
    expect(hasHandoff("compare", 0)).toBe(true);
    expect(hasHandoff("compare", 1)).toBe(false);
  });
});
