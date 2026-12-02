import { describe, expect, it } from "vitest";
import { createHeicHandler, type HeifImageLike, type LibheifLike } from "./handler";
import type { HeicRequest, HeicResponse } from "./protocol";

const HEIC_UNREADABLE = "This HEIC photo could not be read";
const HEIC_LOAD_FAILED = "The HEIC decoder could not be loaded. Connect to the internet once and try again.";

interface FakeImage {
  width: number;
  height: number;
  primary?: boolean;
  /** RGBA of every pixel; null makes display() fail like libheif does. */
  rgba?: [number, number, number, number] | null;
}

/** A libheif double: `files` maps the first byte of the input to the images it holds. */
function fakeLib(files: Record<number, FakeImage[]>) {
  const log = { displayed: 0, allocated: [] as number[], freedImages: 0, freedContexts: 0 };
  class Decoder {
    decoder: number | null = null;
    decode(bytes: Uint8Array): HeifImageLike[] {
      this.decoder = 1;
      return (files[bytes[0]] ?? []).map(
        (f): HeifImageLike => ({
          get_width: () => f.width,
          get_height: () => f.height,
          is_primary: () => f.primary ?? true,
          display(target, done) {
            log.displayed++;
            log.allocated.push(target.data.length);
            setTimeout(() => {
              if (f.rgba === null) return done(null);
              const px = f.rgba ?? [1, 2, 3, 255];
              for (let i = 0; i < target.data.length; i += 4) target.data.set(px, i);
              done(target);
            }, 0);
          },
          free: () => {
            log.freedImages++;
          },
        }),
      );
    }
  }
  const lib: LibheifLike = {
    HeifDecoder: Decoder,
    heif_context_free: () => {
      log.freedContexts++;
    },
  };
  return { lib, log };
}

function harness(lib: LibheifLike | (() => Promise<LibheifLike>), maxPixels?: number) {
  const out: HeicResponse[] = [];
  const transfers: Transferable[][] = [];
  let loads = 0;
  const load = typeof lib === "function" ? lib : async () => lib;
  const handle = createHeicHandler(
    async () => {
      loads++;
      return load();
    },
    (res, transfer) => {
      out.push(res);
      transfers.push(transfer ?? []);
    },
    maxPixels,
  );
  const send = (msg: HeicRequest) => handle(msg);
  const until = async (pred: () => boolean) => {
    for (let i = 0; i < 50 && !pred(); i++) await new Promise((r) => setTimeout(r, 0));
  };
  return { out, transfers, send, until, handle, loads: () => loads };
}

const bytes = (first: number) => new Uint8Array([first, 0, 0, 0]).buffer;

describe("HEIC worker handler", () => {
  it("answers the size, waits, then decodes the primary image and transfers its pixels", async () => {
    const { lib, log } = fakeLib({ 7: [{ width: 2, height: 3, primary: false, rgba: [9, 9, 9, 9] }, { width: 3, height: 2, rgba: [255, 0, 0, 255] }] });
    const h = harness(lib);
    const done = h.send({ type: "decode", id: 1, bytes: bytes(7) });
    await h.until(() => h.out.length > 0);
    expect(h.out).toEqual([{ type: "size", id: 1, width: 3, height: 2 }]);
    // Nothing is allocated before the caller says go.
    expect(log.displayed).toBe(0);
    await h.send({ type: "proceed", id: 1 });
    await done;
    await h.until(() => h.out.length > 1);
    const res = h.out[1];
    expect(res).toMatchObject({ type: "success", id: 1, width: 3, height: 2 });
    if (res.type !== "success") return;
    expect([...new Uint8Array(res.pixels).slice(0, 4)]).toEqual([255, 0, 0, 255]);
    expect(new Uint8Array(res.pixels)).toHaveLength(3 * 2 * 4);
    expect(h.transfers[1]).toEqual([res.pixels]);
    expect(log.allocated).toEqual([24]);
    // Every handle and the context are released.
    expect(log.freedImages).toBe(2);
    expect(log.freedContexts).toBe(1);
  });

  it("an abort after the size allocates nothing and answers nothing more", async () => {
    const { lib, log } = fakeLib({ 7: [{ width: 4, height: 4 }] });
    const h = harness(lib);
    const done = h.send({ type: "decode", id: 2, bytes: bytes(7) });
    await h.until(() => h.out.length > 0);
    await h.send({ type: "abort", id: 2 });
    await done;
    expect(h.out).toEqual([{ type: "size", id: 2, width: 4, height: 4 }]);
    expect(log.displayed).toBe(0);
    expect(log.freedImages).toBe(1);
    expect(log.freedContexts).toBe(1);
  });

  it("refuses an image over the pixel limit before asking, without allocating", async () => {
    const { lib, log } = fakeLib({ 7: [{ width: 20, height: 10 }] });
    const h = harness(lib, 100);
    await h.send({ type: "decode", id: 3, bytes: bytes(7) });
    expect(h.out).toEqual([{ type: "failure", id: 3, reason: "too-large", error: "Image is too large to decode (limit 100 megapixels)" }]);
    expect(log.displayed).toBe(0);
  });

  it("answers unreadable for a file libheif cannot parse, and for a failed decode", async () => {
    const { lib } = fakeLib({ 8: [{ width: 2, height: 2, rgba: null }] });
    const h = harness(lib);
    await h.send({ type: "decode", id: 4, bytes: bytes(1) });
    expect(h.out).toEqual([{ type: "failure", id: 4, reason: "unreadable", error: HEIC_UNREADABLE }]);
    const done = h.send({ type: "decode", id: 5, bytes: bytes(8) });
    await h.until(() => h.out.length > 1);
    await h.send({ type: "proceed", id: 5 });
    await done;
    await h.until(() => h.out.length > 2);
    expect(h.out[2]).toEqual({ type: "failure", id: 5, reason: "unreadable", error: HEIC_UNREADABLE });
  });

  it("answers unreadable when libheif throws while parsing", async () => {
    const lib: LibheifLike = {
      HeifDecoder: class {
        decoder = null;
        decode(): HeifImageLike[] {
          throw new Error("RuntimeError: memory access out of bounds");
        }
      },
    };
    const h = harness(lib);
    await h.send({ type: "decode", id: 6, bytes: bytes(1) });
    expect(h.out).toEqual([{ type: "failure", id: 6, reason: "unreadable", error: HEIC_UNREADABLE }]);
  });

  it("loads libheif once, and tries again after a failed load", async () => {
    let fail = true;
    const { lib } = fakeLib({ 7: [{ width: 1, height: 1 }] });
    const h = harness(async () => {
      if (fail) throw new Error("Failed to fetch dynamically imported module");
      return lib;
    });
    await h.send({ type: "decode", id: 7, bytes: bytes(7) });
    expect(h.out[0]).toEqual({ type: "failure", id: 7, reason: "load", error: HEIC_LOAD_FAILED });
    fail = false;
    const one = h.send({ type: "decode", id: 8, bytes: bytes(7) });
    await h.until(() => h.out.length > 1);
    await h.send({ type: "abort", id: 8 });
    await one;
    const two = h.send({ type: "decode", id: 9, bytes: bytes(7) });
    await h.until(() => h.out.length > 2);
    await h.send({ type: "abort", id: 9 });
    await two;
    expect(h.loads()).toBe(2);
  });

  it("a throw inside libheif's own paint callback fails the decode (failActive) and reloads libheif", async () => {
    const { lib } = fakeLib({ 7: [{ width: 2, height: 2 }] });
    // display() never calls back: as when libheif-js throws inside its setTimeout.
    const trapping: LibheifLike = {
      ...lib,
      HeifDecoder: class {
        decoder: unknown = 1;
        decode(bytes: Uint8Array): HeifImageLike[] {
          return new lib.HeifDecoder().decode(bytes).map((im) => ({ ...im, display: () => undefined }));
        }
      },
    };
    const h = harness(trapping);
    const done = h.send({ type: "decode", id: 11, bytes: bytes(7) });
    await h.until(() => h.out.length > 0);
    await h.send({ type: "proceed", id: 11 });
    await new Promise((r) => setTimeout(r, 5));
    expect(h.out).toHaveLength(1);
    h.handle.failActive();
    await done;
    expect(h.out[1]).toEqual({ type: "failure", id: 11, reason: "unreadable", error: HEIC_UNREADABLE });
    // The next decode loads a fresh libheif instance.
    const next = h.send({ type: "decode", id: 12, bytes: bytes(7) });
    await h.until(() => h.out.length > 2);
    await h.send({ type: "abort", id: 12 });
    await next;
    expect(h.loads()).toBe(2);
    // Nothing painting: failActive keeps the instance.
    h.handle.failActive();
    const third = h.send({ type: "decode", id: 13, bytes: bytes(7) });
    await h.until(() => h.out.length > 3);
    await h.send({ type: "abort", id: 13 });
    await third;
    expect(h.loads()).toBe(2);
  });

  it("ignores proceed/abort for unknown ids and unknown messages", async () => {
    const { lib } = fakeLib({});
    const h = harness(lib);
    await h.send({ type: "proceed", id: 42 });
    await h.send({ type: "abort", id: 42 });
    await h.send({ type: "nope", id: 1 } as unknown as HeicRequest);
    expect(h.out).toEqual([]);
  });
});
