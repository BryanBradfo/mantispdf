import { afterEach, describe, expect, it, vi } from "vitest";
import { BudgetError } from "../decodeLimits";
import { HEIC_TIMEOUT_MS, HeicUnreadableError, createHeicDecoder, type HeicWorkerLike } from "./client";
import { createHeicHandler, type HeifImageLike, type LibheifLike } from "./handler";
import type { HeicRequest, HeicResponse } from "./protocol";

const HEIC_UNREADABLE = "This HEIC photo could not be read";
const HEIC_LOAD_FAILED = "The HEIC decoder could not be loaded. Connect to the internet once and try again.";

/** libheif double: an input starting with 0 is unreadable, any other byte is a width x 2 image of that colour. */
const lib: LibheifLike = {
  HeifDecoder: class {
    decoder: unknown = null;
    decode(bytes: Uint8Array): HeifImageLike[] {
      const v = bytes[0];
      if (!v) return [];
      return [
        {
          get_width: () => v,
          get_height: () => 2,
          is_primary: () => true,
          display(target, done) {
            target.data.fill(v);
            setTimeout(() => done(target), 0);
          },
          free: () => undefined,
        },
      ];
    }
  },
};

/** A worker double running the real handler asynchronously. */
function fakeWorker(load: () => Promise<LibheifLike> = async () => lib, silent = false) {
  const sent: HeicRequest[] = [];
  let terminated = false;
  const w: HeicWorkerLike & { sent: HeicRequest[]; terminated: () => boolean } = {
    onmessage: null,
    onerror: null,
    postMessage(msg: HeicRequest) {
      sent.push(msg);
      if (!silent) setTimeout(() => void handle(msg), 0);
    },
    terminate() {
      terminated = true;
    },
    sent,
    terminated: () => terminated,
  };
  const handle = createHeicHandler(load, (res: HeicResponse) => setTimeout(() => w.onmessage?.({ data: res } as MessageEvent<HeicResponse>), 0));
  return w;
}

const file = (first: number) => new Blob([new Uint8Array([first, 1, 2, 3])]);

describe("createHeicDecoder", () => {
  it("decodes through the worker, checking the size before the pixels", async () => {
    const w = fakeWorker();
    const decoder = createHeicDecoder(() => w);
    const seen: [number, number][] = [];
    const out = await decoder.decode(file(3), (width, height) => {
      seen.push([width, height]);
      return null;
    });
    expect(seen).toEqual([[3, 2]]);
    expect(out.width).toBe(3);
    expect(out.height).toBe(2);
    expect([...out.pixels]).toEqual(new Array(24).fill(3));
    expect(w.sent.map((m) => m.type)).toEqual(["decode", "proceed"]);
  });

  it("a refused budget rejects with the check's message and tells the worker to drop the image", async () => {
    const w = fakeWorker();
    const decoder = createHeicDecoder(() => w);
    await expect(decoder.decode(file(5), () => "too big for this PDF")).rejects.toEqual(new BudgetError("too big for this PDF"));
    expect(w.sent.map((m) => m.type)).toEqual(["decode", "abort"]);
  });

  it("an unreadable HEIC fails alone: the next decode on the same worker works", async () => {
    const spawned: ReturnType<typeof fakeWorker>[] = [];
    const decoder = createHeicDecoder(() => {
      const w = fakeWorker();
      spawned.push(w);
      return w;
    });
    const failed = decoder.decode(file(0));
    await expect(failed).rejects.toThrow(HEIC_UNREADABLE);
    await expect(failed).rejects.toBeInstanceOf(HeicUnreadableError);
    expect((await decoder.decode(file(4))).width).toBe(4);
    // The worker is created once and kept for the session.
    expect(spawned).toHaveLength(1);
  });

  it("reports a decoder that could not be loaded", async () => {
    const decoder = createHeicDecoder(() =>
      fakeWorker(async () => {
        throw new Error("offline");
      }),
    );
    await expect(decoder.decode(file(2))).rejects.toThrow(HEIC_LOAD_FAILED);
  });

  it("correlates concurrent decodes by id", async () => {
    const decoder = createHeicDecoder(() => fakeWorker());
    const [a, b] = await Promise.all([decoder.decode(file(6)), decoder.decode(file(7))]);
    expect([a.width, b.width]).toEqual([6, 7]);
  });

  it("a crashed worker rejects what is pending and is replaced on the next decode", async () => {
    const spawned: ReturnType<typeof fakeWorker>[] = [];
    const decoder = createHeicDecoder(() => {
      // The first worker never answers (it dies), the next one works.
      const w = fakeWorker(undefined, spawned.length === 0);
      spawned.push(w);
      return w;
    });
    const pending = decoder.decode(file(2));
    await expect.poll(() => spawned[0]?.sent.length).toBe(1);
    spawned[0].onerror?.(new Event("error"));
    await expect(pending).rejects.toThrow(HEIC_LOAD_FAILED);
    expect(spawned[0].terminated()).toBe(true);
    expect((await decoder.decode(file(3))).width).toBe(3);
    expect(spawned).toHaveLength(2);
  });

  describe("safety net", () => {
    afterEach(() => vi.useRealTimers());

    it("a worker that never answers fails the request as unreadable after the timeout and is replaced", async () => {
      vi.useFakeTimers();
      const spawned: ReturnType<typeof fakeWorker>[] = [];
      const decoder = createHeicDecoder(() => {
        // The first worker swallows everything (stuck, or died without an error event).
        const w = fakeWorker(undefined, spawned.length === 0);
        spawned.push(w);
        return w;
      }, 1000);
      const stuck = decoder.decode(file(2));
      const failed = expect(stuck).rejects.toBeInstanceOf(HeicUnreadableError);
      await vi.advanceTimersByTimeAsync(999);
      expect(spawned[0].terminated()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await failed;
      expect(spawned[0].terminated()).toBe(true);
      const next = decoder.decode(file(3));
      await vi.advanceTimersByTimeAsync(50);
      expect((await next).width).toBe(3);
      expect(spawned).toHaveLength(2);
    });

    it("answers in time clear the timer: a finished decode never fails later", async () => {
      vi.useFakeTimers();
      const w = fakeWorker();
      const decoder = createHeicDecoder(() => w, 1000);
      const done = decoder.decode(file(4));
      await vi.advanceTimersByTimeAsync(50);
      expect((await done).width).toBe(4);
      await vi.advanceTimersByTimeAsync(5000);
      expect(w.terminated()).toBe(false);
      expect(HEIC_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
    });
  });
});
