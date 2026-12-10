// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import { tFor } from "../../i18n/testUtils";
import { makeStep } from "./model";
import { presetSteps } from "./presets";
import { StepFailed, WorkflowCancelled, baseNameOf, runWorkflow, type RunEvent } from "./runner";
import type { StepServices, Tr, WorkflowEngine } from "./steps";
import { createNodeEngine, fixture, wasmBuilt, type NodeEngine } from "./nodeEngine.testkit";

const tr: Tr = {
  locale: "en",
  wf: tFor("workflows"),
  stamp: tFor("stamp"),
  watermark: tFor("watermark"),
  images: tFor("imagesToPdf"),
  pages: tFor("pages"),
  ocr: tFor("ocr"),
  bates: tFor("bates"),
};

const services: StepServices = {
  recognise: async () => [],
  openPdf: async () => {
    throw new Error("unused");
  },
  describe: (e) => String(e),
};

const pdfFile = (bytes: Uint8Array, name: string) => new File([bytes as Uint8Array<ArrayBuffer>], name, { type: "application/pdf" });

/** An engine whose every method waits for `release` (and records the calls). */
function stalledEngine() {
  const calls: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const engine = new Proxy({} as WorkflowEngine, {
    get: (_t, name: string) => async () => {
      calls.push(name);
      await gate;
      return new ArrayBuffer(1);
    },
  });
  return { engine, calls, release: () => release() };
}

describe("runner", () => {
  it("names the output after the first file", () => {
    expect(baseNameOf([new File([], "report.final.pdf")])).toBe("report.final");
    expect(baseNameOf([])).toBe("document");
  });

  it("cancels mid-step at once and starts nothing after", async () => {
    const { engine, calls, release } = stalledEngine();
    const abort = new AbortController();
    const events: RunEvent[] = [];
    const run = runWorkflow([makeStep("compress", tr), makeStep("removeMetadata", tr)], [pdfFile(new Uint8Array([1]), "a.pdf")], {
      engine,
      tr,
      services,
      signal: abort.signal,
      onEvent: (e) => events.push(e),
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual(["compressPdf"]);
    abort.abort();
    await expect(run).rejects.toBeInstanceOf(WorkflowCancelled);
    release();
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toEqual(["compressPdf"]);
    expect(events).toEqual([{ type: "step-start", index: 0 }]);
  });

  it("rejects at once when cancelled before it starts", async () => {
    const abort = new AbortController();
    abort.abort();
    const { engine } = stalledEngine();
    await expect(runWorkflow([makeStep("compress", tr)], [pdfFile(new Uint8Array([1]), "a.pdf")], { engine, tr, services, signal: abort.signal })).rejects.toBeInstanceOf(
      WorkflowCancelled,
    );
  });
});

describe.skipIf(!wasmBuilt)("runner on the real engine", () => {
  let engine: NodeEngine;
  beforeAll(async () => {
    engine = await createNodeEngine();
  });

  it("runs the steps in order, reports progress in order, and gives the last output", async () => {
    const events: RunEvent[] = [];
    const steps = presetSteps("cleanShare", tr);
    const result = await runWorkflow(steps, [pdfFile(fixture("four-pages.pdf"), "four.pdf")], {
      engine,
      tr,
      services,
      signal: new AbortController().signal,
      onEvent: (e) => events.push(e),
    });
    expect(events.map((e) => `${e.type}:${e.index}`)).toEqual(["step-start:0", "step-done:0", "step-start:1", "step-done:1", "step-start:2", "step-done:2"]);
    if (result.output.kind !== "pdf") throw new Error("expected a PDF");
    // Same as the three tools one after the other.
    const sanitized = (await engine.sanitizePdf(fixture("four-pages.pdf"), false)).bytes;
    const clean = await engine.removeMetadata(sanitized);
    const compressed = new Uint8Array(await engine.compressPdf(pdfFile(clean, "four.pdf")));
    expect(Buffer.from(result.output.bytes).equals(Buffer.from(compressed))).toBe(true);
  });

  it("stops at the failing step, names it, and runs nothing after", async () => {
    const events: RunEvent[] = [];
    const steps = [makeStep("compress", tr), makeStep("removePages", tr, { pages: "9" }), makeStep("rotate", tr)];
    const before = engine.requests.length;
    const run = runWorkflow(steps, [pdfFile(fixture("four-pages.pdf"), "four.pdf")], {
      engine,
      tr,
      services,
      signal: new AbortController().signal,
      onEvent: (e) => events.push(e),
    });
    const err = await run.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StepFailed);
    expect((err as StepFailed).index).toBe(1);
    expect((err as StepFailed).step).toBe("removePages");
    expect((err as StepFailed).message).toMatch(/9/);
    expect(events.map((e) => `${e.type}:${e.index}`)).toEqual(["step-start:0", "step-done:0", "step-start:1"]);
    expect(engine.requests.slice(before).map((r) => r.type)).toEqual(["compress", "count-pages"]);
  });

  it("merges several PDFs, numbers and encrypts them (the preset)", async () => {
    const steps = presetSteps("mergeNumberProtect", tr).map((s) => (s.id === "encrypt" ? { ...s, settings: { password: "pw", confirm: "pw" } } : s));
    const result = await runWorkflow(steps, [pdfFile(fixture("alpha.pdf"), "alpha.pdf"), pdfFile(fixture("bravo.pdf"), "bravo.pdf")], {
      engine,
      tr,
      services,
      signal: new AbortController().signal,
    });
    if (result.output.kind !== "pdf") throw new Error("expected a PDF");
    await expect(engine.countPages(result.output.bytes)).rejects.toThrow(/password/);
    expect(await engine.countPages(await engine.unlockPdf(result.output.bytes, "pw"))).toBe(2);
  });

  it("ends with the parts of a split", async () => {
    const result = await runWorkflow([makeStep("rotate", tr), makeStep("split", tr, { every: 1 })], [pdfFile(fixture("four-pages.pdf"), "four.pdf")], {
      engine,
      tr,
      services,
      signal: new AbortController().signal,
    });
    expect(result.output.kind === "parts" && result.output.parts.length).toBe(4);
  });
});
