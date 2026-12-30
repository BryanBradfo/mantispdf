import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** A stand-in for pdf.js: page 2 never finishes drawing, page 3 throws, the others are white. */
const workers: { destroyed: boolean }[] = [];
const { getPage } = vi.hoisted(() => ({
  getPage: async (n: number) => ({
    pageNumber: n,
    getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
    getViewport: ({ scale }: { scale: number }) => ({ width: 72 * scale, height: 72 * scale }),
    render: () => ({ promise: n === 2 ? new Promise(() => {}) : n === 3 ? Promise.reject(new Error("bad page")) : Promise.resolve() }),
    objs: {},
    commonObjs: {},
    getAnnotations: async () => [],
    getTextContent: async () => ({ items: n === 4 ? [{ str: "hidden" }] : [] }),
    cleanup: () => {},
  }),
}));
vi.mock("./pdf", () => ({
  pdfjs: {
    OPS: {},
    PDFWorker: class {
      destroyed = false;
      port = new EventTarget();
      constructor() {
        workers.push(this);
      }
      destroy() {
        this.destroyed = true;
      }
    },
    getDocument: () => ({ promise: Promise.resolve({ numPages: 5, getPage }) }),
  },
}));

import { findBlankPages } from "./blankPages";

beforeEach(() => {
  workers.length = 0;
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
    getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) }),
  })) as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps a page that never finishes, one that fails and one with hidden text, and goes on", async () => {
  const seen: number[] = [];
  const work = findBlankPages(new Uint8Array(4), { onProgress: (done) => seen.push(done) });
  await vi.advanceTimersByTimeAsync(21_000);
  const found = await work;
  expect([...found].map(([, v]) => v.normal)).toEqual(["blank", "check", "check", "check", "blank"]);
  expect(seen).toEqual([1, 2, 3, 4, 5]);
  // The stuck worker was stopped and replaced; both are gone at the end.
  expect(workers.map((w) => w.destroyed)).toEqual([true, true]);
});

it("stops at once when cancelled, in the middle of a page", async () => {
  const ctrl = new AbortController();
  const work = findBlankPages(new Uint8Array(4), { signal: ctrl.signal });
  const ended = expect(work).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(100);
  ctrl.abort();
  await ended;
  expect(workers.map((w) => w.destroyed)).toEqual([true]);
});
