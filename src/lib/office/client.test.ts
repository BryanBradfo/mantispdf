import { describe, expect, it } from "vitest";
import { runConversion, type ConversionResponse, type ConversionWorker } from "./client";

type Request = { bytes: Uint8Array; includeHidden: boolean };
type FakeWorker = ConversionWorker<Request, { pages: number }> & { sent: Request[]; ended: number };

function fake() {
  const w = { sent: [] as Request[], ended: 0, onmessage: null, onerror: null } as unknown as FakeWorker;
  w.postMessage = (m) => void w.sent.push(m);
  w.terminate = () => void w.ended++;
  return { w, answer: (data: ConversionResponse<{ pages: number }>) => w.onmessage?.({ data } as MessageEvent<ConversionResponse<{ pages: number }>>) };
}
const options = (signal = new AbortController().signal, onProgress: (d: number, t: number) => void = () => undefined) => ({ signal, onProgress });

describe("runConversion", () => {
  it("sends a copy, passes progress on and ends the worker with the result", async () => {
    const { w, answer } = fake();
    const seen: number[] = [];
    const bytes = new Uint8Array([1, 2]);
    const run = runConversion({ bytes, includeHidden: true }, options(undefined, (d) => seen.push(d)), () => w);
    expect(w.sent[0]).toEqual({ bytes, includeHidden: true });
    expect(w.sent[0].bytes).not.toBe(bytes);
    answer({ type: "progress", done: 1, total: 2 });
    expect(w.ended).toBe(0);
    const report = { pages: 1 };
    answer({ type: "done", pdf: bytes, report });
    expect(await run).toEqual({ pdf: bytes, report });
    expect([seen, w.ended]).toEqual([[1], 1]);
  });

  it("rejects with the problem, and when the worker dies", async () => {
    const a = fake();
    const first = runConversion({ bytes: new Uint8Array(1), includeHidden: false }, options(), () => a.w);
    a.answer({ type: "failed", problem: "legacy", details: "" });
    await expect(first).rejects.toMatchObject({ problem: "legacy" });
    const b = fake();
    const second = runConversion({ bytes: new Uint8Array(1), includeHidden: false }, options(), () => b.w);
    b.w.onerror!({ message: "out of memory" } as ErrorEvent);
    await expect(second).rejects.toMatchObject({ problem: "failed", details: "out of memory" });
    expect([a.w.ended, b.w.ended]).toEqual([1, 1]);
  });

  it("cancels at once, before or during the run", async () => {
    const { w } = fake();
    const ctrl = new AbortController();
    const run = runConversion({ bytes: new Uint8Array(1), includeHidden: false }, options(ctrl.signal), () => w);
    ctrl.abort();
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(w.ended).toBe(1);
    await expect(runConversion({ bytes: new Uint8Array(1), includeHidden: false }, options(ctrl.signal), () => { throw new Error("spawned"); })).rejects.toMatchObject({ name: "AbortError" });
  });
});
