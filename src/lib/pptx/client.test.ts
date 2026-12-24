import { describe, expect, it } from "vitest";
import { convertPptx, type PptxWorkerLike } from "./client";
import type { PptxRequest, PptxResponse } from "./protocol";

function fake() {
  const w = { sent: [] as PptxRequest[], ended: 0, onmessage: null, onerror: null } as PptxWorkerLike & { sent: PptxRequest[]; ended: number };
  w.postMessage = (m) => void w.sent.push(m);
  w.terminate = () => void w.ended++;
  return { w, answer: (data: PptxResponse) => w.onmessage?.({ data } as MessageEvent<PptxResponse>) };
}
const options = (signal = new AbortController().signal, onProgress: (d: number, t: number) => void = () => undefined) => ({ includeHidden: true, signal, onProgress });

describe("convertPptx", () => {
  it("sends a copy, passes progress on and ends the worker with the result", async () => {
    const { w, answer } = fake();
    const seen: number[] = [];
    const bytes = new Uint8Array([1, 2]);
    const run = convertPptx(bytes, options(undefined, (d) => seen.push(d)), () => w);
    expect(w.sent[0]).toEqual({ bytes, includeHidden: true });
    expect(w.sent[0].bytes).not.toBe(bytes);
    answer({ type: "progress", done: 1, total: 2 });
    expect(w.ended).toBe(0);
    const report = { slides: 1, ratio: 1, hidden: 0, unreadable: 0, pictures: 0, shapes: 0, fonts: [], missing: [] };
    answer({ type: "done", pdf: bytes, report });
    expect(await run).toEqual({ pdf: bytes, report });
    expect([seen, w.ended]).toEqual([[1], 1]);
  });

  it("rejects with the problem, and when the worker dies", async () => {
    const a = fake();
    const first = convertPptx(new Uint8Array(1), options(), () => a.w);
    a.answer({ type: "failed", problem: "legacy", details: "" });
    await expect(first).rejects.toMatchObject({ problem: "legacy" });
    const b = fake();
    const second = convertPptx(new Uint8Array(1), options(), () => b.w);
    b.w.onerror!({ message: "out of memory" } as ErrorEvent);
    await expect(second).rejects.toMatchObject({ problem: "failed", details: "out of memory" });
    expect([a.w.ended, b.w.ended]).toEqual([1, 1]);
  });

  it("cancels at once, before or during the run", async () => {
    const { w } = fake();
    const ctrl = new AbortController();
    const run = convertPptx(new Uint8Array(1), options(ctrl.signal), () => w);
    ctrl.abort();
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(w.ended).toBe(1);
    await expect(convertPptx(new Uint8Array(1), options(ctrl.signal), () => { throw new Error("spawned"); })).rejects.toMatchObject({ name: "AbortError" });
  });
});
