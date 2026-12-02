import { BudgetError } from "../decodeLimits";
import type { HeicRequest, HeicResponse } from "./protocol";

/** libheif could not read this HEIC photo (the message is describeError's "This HEIC photo could not be read"). */
export class HeicUnreadableError extends Error {}

/** The parts of a Worker used here (lets tests inject a fake). */
export interface HeicWorkerLike {
  postMessage(msg: HeicRequest, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: MessageEvent<HeicResponse>) => void) | null;
  onerror: ((e: Event) => void) | null;
}

export interface DecodedImage {
  width: number;
  height: number;
  pixels: Uint8Array;
}

/** Called with the size before the pixels are allocated; a returned message aborts the decode. */
export type SizeCheck = (width: number, height: number) => string | null;

const defaultSpawn = (): HeicWorkerLike =>
  new Worker(new URL("../../workers/heic.worker.ts", import.meta.url), { type: "module" }) as unknown as HeicWorkerLike;

interface Pending {
  check?: SizeCheck;
  resolve: (r: DecodedImage) => void;
  reject: (e: Error) => void;
  /** The safety-net timer of this request (see `timeoutMs`). */
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Longest wait for one answer of the worker (the size, then the pixels). Far above a real decode (a
 * 48 MP photo takes seconds); it only fires when the worker is stuck or died without an `error` event.
 */
export const HEIC_TIMEOUT_MS = 180_000;

/**
 * HEIC decoding off the main thread (libheif in src/workers/heic.worker.ts). The worker is created on
 * the first decode and kept; if it crashes (or its script cannot load), what is pending rejects and the
 * next decode starts a fresh one. Request-ID correlated; see lib/heic/protocol for the size handshake.
 * Safety net: a request with no answer for `timeoutMs` fails as unreadable (a batch then goes on without
 * it) and the worker is replaced, so the page never waits forever.
 */
export function createHeicDecoder(spawn: () => HeicWorkerLike = defaultSpawn, timeoutMs = HEIC_TIMEOUT_MS) {
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let worker: HeicWorkerLike | null = null;

  /** Removes a request (and its timer); returns it if it was still pending. */
  const take = (id: number): Pending | undefined => {
    const p = pending.get(id);
    if (p) clearTimeout(p.timer);
    pending.delete(id);
    return p;
  };
  /** Fails every pending request and drops the worker: the next decode spawns a fresh one. */
  const reset = (w: HeicWorkerLike, error: () => Error) => {
    for (const id of [...pending.keys()]) take(id)?.reject(error());
    w.terminate();
    if (worker === w) worker = null;
  };
  const arm = (id: number, w: HeicWorkerLike) =>
    setTimeout(() => {
      if (pending.has(id)) reset(w, () => new HeicUnreadableError("This HEIC photo could not be read"));
    }, timeoutMs);

  const ensure = (): HeicWorkerLike => {
    if (worker) return worker;
    const w = spawn();
    w.onmessage = (e) => {
      const msg = e.data;
      const p = pending.get(msg.id);
      if (!p) return;
      if (msg.type === "size") {
        clearTimeout(p.timer);
        p.timer = arm(msg.id, w);
        let problem: string | null = null;
        try {
          problem = p.check?.(msg.width, msg.height) ?? null;
        } catch (err) {
          problem = err instanceof Error ? err.message : String(err);
        }
        if (problem === null) {
          w.postMessage({ type: "proceed", id: msg.id });
          return;
        }
        w.postMessage({ type: "abort", id: msg.id });
        take(msg.id);
        p.reject(new BudgetError(problem));
        return;
      }
      take(msg.id);
      if (msg.type === "success") p.resolve({ width: msg.width, height: msg.height, pixels: new Uint8Array(msg.pixels) });
      else p.reject(msg.reason === "unreadable" ? new HeicUnreadableError(msg.error) : new Error(msg.error));
    };
    w.onerror = () => {
      if (worker !== w) return;
      reset(w, () => new Error("The HEIC decoder could not be loaded. Connect to the internet once and try again."));
    };
    worker = w;
    return w;
  };

  return {
    async decode(file: Blob, check?: SizeCheck): Promise<DecodedImage> {
      const bytes = await file.arrayBuffer();
      const id = nextId++;
      return new Promise<DecodedImage>((resolve, reject) => {
        try {
          const w = ensure();
          pending.set(id, { check, resolve, reject, timer: arm(id, w) });
          w.postMessage({ type: "decode", id, bytes }, [bytes]);
        } catch (e) {
          take(id);
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
    },
  };
}

let shared: ReturnType<typeof createHeicDecoder> | null = null;

/** Decodes a HEIC/HEIF photo (primary image, upright) with the session's shared worker. */
export function decodeHeic(file: Blob, check?: SizeCheck): Promise<DecodedImage> {
  shared ??= createHeicDecoder();
  return shared.decode(file, check);
}
