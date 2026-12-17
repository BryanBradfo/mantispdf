/**
 * Runs a workflow on the chosen files: one step at a time, each step's output the next one's input.
 * Only the current document is held (the previous step's bytes are dropped as soon as the next step
 * has its own), progress is reported per step, a cancel stops the run at once (a worker operation
 * already started finishes in the background and is ignored), and the first failing step stops the
 * run with its index.
 */
import type { PdfPart } from "../../types/pdf";
import { stepDef, type StepContext, type StepIO, type StepId, type StepServices, type Tr, type WorkflowEngine } from "./steps";
import type { WorkflowStep } from "./model";

export class WorkflowCancelled extends Error {
  constructor() {
    super("Workflow cancelled");
  }
}

/** Step `index` (0-based) failed with `cause`; the run stopped there. */
export class StepFailed extends Error {
  constructor(
    readonly index: number,
    readonly step: StepId,
    readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

export type RunEvent =
  | { type: "step-start"; index: number }
  | { type: "step-progress"; index: number; fraction: number | null }
  | { type: "step-done"; index: number };

export type RunOutput = { kind: "pdf"; bytes: Uint8Array } | { kind: "parts"; parts: PdfPart[] };

export interface RunResult {
  output: RunOutput;
  /** Notes from the steps, in order (the run still finished). */
  warnings: { index: number; text: string }[];
}

export interface RunDeps {
  engine: WorkflowEngine;
  tr: Tr;
  services: StepServices;
  signal: AbortSignal;
  onEvent?: (e: RunEvent) => void;
}

/** `p`, or a `WorkflowCancelled` rejection as soon as `signal` aborts. */
function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  // A step abandoned by a cancel may still reject later: nobody is waiting for it.
  p.catch(() => undefined);
  if (signal.aborted) return Promise.reject(new WorkflowCancelled());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new WorkflowCancelled());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** The name the steps print for {filename}: the first file's name without its extension. */
export function baseNameOf(files: readonly File[]): string {
  return (files[0]?.name ?? "document").replace(/\.[^.]+$/, "") || "document";
}

export async function runWorkflow(steps: readonly WorkflowStep[], files: readonly File[], deps: RunDeps): Promise<RunResult> {
  const { signal, onEvent } = deps;
  const warnings: RunResult["warnings"] = [];
  const baseName = baseNameOf(files);
  // A chain that starts with a PDF step reads the one PDF itself.
  const startsWithInput = steps.length > 0 && stepDef(steps[0].id).role === "input";
  let io: StepIO = startsWithInput
    ? { kind: "files", files: [...files] }
    : { kind: "pdf", bytes: new Uint8Array(await abortable(files[0].arrayBuffer(), signal)) };

  for (const [index, step] of steps.entries()) {
    if (signal.aborted) throw new WorkflowCancelled();
    onEvent?.({ type: "step-start", index });
    const ctx: StepContext = {
      engine: deps.engine,
      tr: deps.tr,
      services: deps.services,
      baseName,
      signal,
      progress: (fraction) => {
        if (!signal.aborted) onEvent?.({ type: "step-progress", index, fraction });
      },
      warn: (text) => warnings.push({ index, text }),
    };
    try {
      // Reassigned at once: the previous step's output is no longer held here.
      io = await abortable(stepDef(step.id).run(io, step.settings, ctx), signal);
    } catch (err) {
      if (err instanceof WorkflowCancelled || signal.aborted) throw new WorkflowCancelled();
      throw new StepFailed(index, step.id, err);
    }
    onEvent?.({ type: "step-done", index });
  }
  if (io.kind === "files") throw new Error("The workflow made no PDF");
  return { output: io, warnings };
}
