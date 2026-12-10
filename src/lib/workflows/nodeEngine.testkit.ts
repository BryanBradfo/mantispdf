/**
 * Test kit (unit tests only, node environment): the real PDF worker (`workers/pdf.worker.ts`) and
 * the real wasm engine, driven through `PdfWorkerClient` like the app does, behind the same method
 * signatures as `usePdfWorker`. Each method sends the message the hook sends for that operation.
 * Needs the wasm package (`npm run build:wasm`).
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PdfWorkerClient } from "../workerClient";
import type { FromWorker, SuccessPayload, ToWorker } from "../workerProtocol";
import { normalizeTypographicSpaces } from "../pdfText";
import type { WorkflowEngine } from "./steps";

const PKG = fileURLToPath(new URL("../../../crates/mantis-wasm/pkg/", import.meta.url));
export const wasmBuilt = existsSync(`${PKG}mantis_wasm_bg.wasm`);

export const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`../../../e2e/fixtures/${name}`, import.meta.url))));

type Handler = (e: { data: ToWorker }) => Promise<void>;
type WorkerSelf = { postMessage: (m: FromWorker) => void; onmessage: Handler };

let handler: Promise<Handler> | null = null;
let deliver: (m: FromWorker) => void = () => undefined;

/** Loads the wasm engine and the worker module once; the worker's replies go to the current client. */
function loadWorker(): Promise<Handler> {
  handler ??= (async () => {
    const wasm = (await import("mantis-wasm")) as unknown as { initSync: (m: { module: BufferSource }) => unknown };
    wasm.initSync({ module: readFileSync(`${PKG}mantis_wasm_bg.wasm`) });
    const self = { postMessage: (m: FromWorker) => deliver(m) } as WorkerSelf;
    (globalThis as unknown as { self: WorkerSelf }).self = self;
    // pdf.js's Node build (core-js) may later set `globalThis.self = globalThis`: the worker's
    // replies must still arrive.
    (globalThis as unknown as { postMessage: (m: FromWorker) => void }).postMessage = (m) => deliver(m);
    await import("../../workers/pdf.worker");
    await self.onmessage({ data: { type: "init" } });
    return self.onmessage;
  })();
  return handler;
}

export type NodeEngine = WorkflowEngine & { requests: ToWorker[] };

const kind = <K extends SuccessPayload["kind"]>(k: K) => (p: SuccessPayload): Extract<SuccessPayload, { kind: K }> => {
  if (p.kind !== k) throw new Error(`Unexpected worker payload ${p.kind}`);
  return p as Extract<SuccessPayload, { kind: K }>;
};

export async function createNodeEngine(): Promise<NodeEngine> {
  const onmessage = await loadWorker();
  const requests: ToWorker[] = [];
  const client = new PdfWorkerClient((msg) => {
    requests.push(msg);
    void onmessage({ data: msg });
  });
  deliver = (m) => client.handleMessage(m);
  const req = <T>(build: (id: number) => ToWorker, extract: (p: SuccessPayload) => T) => client.request(build, extract);
  const read = async (file: File) => file.arrayBuffer();

  return {
    requests,
    mergePdfs: (pdfBuffers) => req((id) => ({ type: "merge", id, pdfBuffers }), (p) => kind("merge")(p).bytes),
    countPages: (pdfBytes) => req((id) => ({ type: "count-pages", id, pdfBytes }), (p) => kind("count")(p).count),
    compressPdf: async (file) => {
      const pdfBytes = await read(file);
      return req((id) => ({ type: "compress", id, pdfBytes }), (p) => kind("buffer")(p).result);
    },
    rotatePdf: async (file, rotations) => {
      const pdfBytes = await read(file);
      return req((id) => ({ type: "rotate", id, pdfBytes, rotations }), (p) => kind("buffer")(p).result);
    },
    applyPagePlan: (pdfBuffers, plan) => req((id) => ({ type: "page-plan", id, pdfBuffers, plan }), (p) => kind("merge")(p).bytes),
    watermarkPdf: async (file, text, fontSize, opacity, angle, r, g, b) => {
      const pdfBytes = await read(file);
      return req(
        (id) => ({ type: "watermark", id, pdfBytes, text: normalizeTypographicSpaces(text), fontSize, opacity, angle, r, g, b }),
        (p) => kind("buffer")(p).result,
      );
    },
    encryptPdf: async (file, userPassword, ownerPassword) => {
      const pdfBytes = await read(file);
      return req((id) => ({ type: "encrypt", id, pdfBytes, userPassword, ownerPassword }), (p) => kind("buffer")(p).result);
    },
    sanitizePdf: (pdfBytes, keepComments) =>
      req(
        (id) => ({ type: "sanitize", id, pdfBytes, keepComments }),
        (p) => {
          const r = kind("sanitized")(p).report;
          return {
            bytes: kind("sanitized")(p).bytes,
            report: {
              linksKept: r[0] ?? 0,
              linksDropped: r[1] ?? 0,
              commentsKept: r[2] ?? 0,
              commentsDropped: r[3] ?? 0,
              fieldsFlattened: r[4] ?? 0,
              warnings: r[5] ?? 0,
              deepContentDropped: r[6] ?? 0,
              imagesCleaned: r[7] ?? 0,
            },
          };
        },
      ),
    stampPdf: (pdfBytes, job) => req((id) => ({ type: "stamp", id, pdfBytes, job }), (p) => ({ bytes: kind("stamped")(p).bytes, stampedPages: kind("stamped")(p).stampedPages })),
    listForm: (pdfBytes) => req((id) => ({ type: "list-form", id, pdfBytes }), (p) => kind("form")(p).info),
    fillForm: (pdfBytes, values, flatten, fonts) => req((id) => ({ type: "fill-form", id, pdfBytes, values, flatten, fonts }), (p) => kind("merge")(p).bytes),
    redactSearch: (pdfBytes, query, options) => req((id) => ({ type: "redact-search", id, pdfBytes, query, options }), (p) => kind("redact-search")(p).result),
    redactPlan: (pdfBytes, rects) => req((id) => ({ type: "redact-plan", id, pdfBytes, rects }), (p) => kind("redact-plan")(p).pages),
    redactPdf: (pdfBytes, job) => req((id) => ({ type: "redact", id, pdfBytes, job }), (p) => kind("redacted")(p).result),
    addTextLayer: (pdfBytes, pages) =>
      req((id) => ({ type: "ocr-text-layer", id, pdfBytes, pages }), (p) => ({ bytes: kind("text-layer")(p).bytes, alreadyOcrPages: kind("text-layer")(p).alreadyOcrPages })),
    resizePdf: (pdfBytes, job) => req((id) => ({ type: "resize", id, pdfBytes, job }), (p) => kind("merge")(p).bytes),
    nupPdf: (pdfBytes, job) =>
      req((id) => ({ type: "nup", id, pdfBytes, job }), (p) => ({ bytes: kind("nup")(p).bytes, sheets: kind("nup")(p).sheets, undecodable: kind("nup")(p).undecodable })),
    imagesToPdf: (images, layout) => req((id) => ({ type: "images-to-pdf", id, images, layout }), (p) => kind("merge")(p).bytes),
    pageSizes: (pdfBytes) => req((id) => ({ type: "page-sizes", id, pdfBytes }), (p) => kind("sizes")(p).sizes),
    removeMetadata: (pdfBytes) => req((id) => ({ type: "remove-metadata", id, pdfBytes }), (p) => kind("merge")(p).bytes),
    readMetadata: (pdfBytes) =>
      req(
        (id) => ({ type: "read-metadata", id, pdfBytes }),
        (p) => {
          const [title = "", author = "", subject = "", keywords = ""] = kind("metadata")(p).values;
          return { title, author, subject, keywords };
        },
      ),
    setMetadata: (pdfBytes, m) =>
      req((id) => ({ type: "set-metadata", id, pdfBytes, title: m.title, author: m.author, subject: m.subject, keywords: m.keywords }), (p) => kind("merge")(p).bytes),
    unlockPdf: (pdfBytes, password) => req((id) => ({ type: "unlock", id, pdfBytes, password }), (p) => kind("merge")(p).bytes),
    splitPdf: (pdfBytes, splitAfterPages) => req((id) => ({ type: "split", id, pdfBytes, splitAfterPages }), (p) => kind("split")(p).parts),
  };
}
