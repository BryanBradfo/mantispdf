import { describe, expect, it } from "vitest";
import { HeicUnreadableError } from "./heic/client";
import { decodeToRgba, isJpeg, jpegPassthrough, orientationToTransform, readExifOrientation, readJpegFrame, type Orientation } from "./imageInput";

function exifJpeg(little: boolean, value: number, tag = 0x0112): Uint8Array {
  const u16 = (v: number) => (little ? [v & 255, v >> 8] : [v >> 8, v & 255]);
  const u32 = (v: number) => (little ? [v & 255, (v >> 8) & 255, 0, 0] : [0, 0, (v >> 8) & 255, v & 255]);
  const tiff = [
    ...(little ? [0x49, 0x49] : [0x4d, 0x4d]),
    ...u16(42),
    ...u32(8),
    ...u16(1),
    ...u16(tag),
    ...u16(3),
    ...u32(1),
    ...u16(value),
    0,
    0,
    ...u32(0),
  ];
  const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = payload.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...payload, 0xff, 0xd9]);
}

describe("readExifOrientation", () => {
  it("reads every value in both byte orders", () => {
    for (const little of [true, false]) {
      for (let v = 1; v <= 8; v++) expect(readExifOrientation(exifJpeg(little, v))).toBe(v);
    }
  });

  it("defaults to 1 when the tag is missing or out of range", () => {
    expect(readExifOrientation(exifJpeg(true, 6, 0x0100))).toBe(1);
    expect(readExifOrientation(exifJpeg(false, 9))).toBe(1);
    expect(readExifOrientation(exifJpeg(false, 0))).toBe(1);
  });

  it("skips earlier segments", () => {
    const e = exifJpeg(true, 8);
    const app0 = [0xff, 0xe0, 0, 4, 0, 0];
    const bytes = new Uint8Array([0xff, 0xd8, ...app0, ...e.slice(2)]);
    expect(readExifOrientation(bytes)).toBe(8);
  });

  it("is safe on garbage and truncation", () => {
    expect(readExifOrientation(new Uint8Array())).toBe(1);
    expect(readExifOrientation(new Uint8Array([1, 2, 3, 4, 5]))).toBe(1);
    expect(readExifOrientation(new Uint8Array([0xff, 0xd8, 0xff]))).toBe(1);
    const good = exifJpeg(true, 6);
    for (let n = 0; n < good.length; n++) expect(readExifOrientation(good.slice(0, n))).toBeLessThanOrEqual(8);
    const noise = new Uint8Array(200).map((_, i) => (i * 37 + 11) & 255);
    noise[0] = 0xff;
    noise[1] = 0xd8;
    noise[2] = 0xff;
    expect(readExifOrientation(noise)).toBe(1);
    const huge = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0x45]);
    expect(readExifOrientation(huge)).toBe(1);
  });

  it("finds Exif after an XMP APP1", () => {
    const xmp = [0x68, 0x74, 0x74, 0x70, 0x3a, 0x2f, 0x2f, 0x6e, 0x73, 0x2e, 0x61, 0x64, 0x6f, 0x62, 0x65, 0x2e, 0x63];
    const seg = [0xff, 0xe1, 0, xmp.length + 2, ...xmp];
    const e = exifJpeg(false, 6);
    expect(readExifOrientation(new Uint8Array([0xff, 0xd8, ...seg, ...e.slice(2)]))).toBe(6);
  });

  it("reads a LONG-typed tag", () => {
    const b = exifJpeg(true, 6);
    // type field of the entry: 2 (SOI) + 4 (marker, len) + 6 (Exif) + 8 (header) + 2 (count) + 2 (tag)
    b[2 + 4 + 6 + 8 + 2 + 2] = 4;
    expect(readExifOrientation(b)).toBe(6);
  });

  it("returns 1 for exact truncations", () => {
    const b = exifJpeg(true, 6);
    const ifdStart = 2 + 4 + 6 + 8;
    expect(readExifOrientation(b.slice(0, ifdStart + 2))).toBe(1);
    expect(readExifOrientation(b.slice(0, ifdStart + 2 + 11))).toBe(1);
    const far = exifJpeg(true, 6);
    far[2 + 4 + 6 + 4] = 200; // IFD offset past the segment end
    expect(readExifOrientation(far)).toBe(1);
  });

  it("works on a subarray view", () => {
    const e = exifJpeg(false, 3);
    const padded = new Uint8Array([9, 9, ...e]);
    expect(readExifOrientation(padded.subarray(2))).toBe(3);
  });
});

describe("orientationToTransform", () => {
  it("follows the standard table", () => {
    const expected: Record<Orientation, [number, boolean]> = {
      1: [0, false],
      2: [0, true],
      3: [180, false],
      4: [180, true],
      5: [270, true],
      6: [90, false],
      7: [90, true],
      8: [270, false],
    };
    for (const o of [1, 2, 3, 4, 5, 6, 7, 8] as const) {
      expect(orientationToTransform(o)).toEqual({ rotate: expected[o][0], flipX: expected[o][1] });
    }
  });
});

describe("isJpeg", () => {
  it("checks the SOI marker", () => {
    expect(isJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(isJpeg(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
    expect(isJpeg(new Uint8Array())).toBe(false);
  });
});

/** SOI, an optional APP0, a frame header (`sof`, `precision`, `components`) and EOI. */
function frameJpeg(sof: number, precision: number, w: number, h: number, components = 3): Uint8Array {
  const frame = [precision, h >> 8, h & 255, w >> 8, w & 255, components];
  for (let c = 0; c < components; c++) frame.push(c + 1, 0x11, 0);
  const app0 = [0xff, 0xe0, 0, 7, 0x4a, 0x46, 0x49, 0x46, 0];
  return new Uint8Array([0xff, 0xd8, ...app0, 0xff, sof, 0, frame.length + 2, ...frame, 0xff, 0xd9]);
}

describe("readJpegFrame / jpegPassthrough", () => {
  it("reads the frame header", () => {
    expect(readJpegFrame(frameJpeg(0xc2, 8, 300, 200))).toEqual({ sof: 0xc2, precision: 8, width: 300, height: 200, components: 3 });
    expect(readJpegFrame(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(readJpegFrame(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBeNull();
  });

  it("passes through only what the engine embeds: 8-bit baseline, extended or progressive Huffman", () => {
    for (const sof of [0xc0, 0xc1, 0xc2]) expect(jpegPassthrough(frameJpeg(sof, 8, 10, 10))).toBe(true);
    // 12-bit, lossless, arithmetic-coded and hierarchical frames are decoded instead.
    expect(jpegPassthrough(frameJpeg(0xc1, 12, 10, 10))).toBe(false);
    for (const sof of [0xc3, 0xc5, 0xc9, 0xca, 0xcb, 0xcd]) expect(jpegPassthrough(frameJpeg(sof, 8, 10, 10))).toBe(false);
    expect(jpegPassthrough(frameJpeg(0xc0, 8, 10, 10, 2))).toBe(false);
    expect(jpegPassthrough(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBe(false);
  });
});

describe("decodeToRgba HEIC fallback", () => {
  // jsdom decodes no image, like a browser without HEIC support.
  const heicFile = new Blob([new Uint8Array([0, 0, 0, 16, ...[..."ftypheic"].map((c) => c.charCodeAt(0)), 0, 0, 0, 0, 1, 2, 3])]);
  const decoded = { width: 2, height: 1, pixels: new Uint8Array(8) };

  it("hands a HEIC the browser cannot read to the HEIC decoder, with the size check", async () => {
    const calls: unknown[] = [];
    const check = () => null;
    const out = await decodeToRgba(heicFile, check, async (file, c) => {
      calls.push([file, c]);
      return decoded;
    });
    expect(out).toBe(decoded);
    expect(calls).toEqual([[heicFile, check]]);
  });

  it("a file named .heic without a HEIC inside fails as an unreadable HEIC, without the decoder", async () => {
    let used = false;
    const heic = async () => {
      used = true;
      return decoded;
    };
    for (const f of [new File([], "IMG_0002.HEIC"), new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], "cut.heif")]) {
      await expect(decodeToRgba(f, undefined, heic)).rejects.toBeInstanceOf(HeicUnreadableError);
    }
    expect(used).toBe(false);
    // Another name keeps the browser's own error.
    await expect(decodeToRgba(new File([], "empty.png"), undefined, heic)).rejects.not.toBeInstanceOf(HeicUnreadableError);
  });

  it("keeps the browser's error for anything else", async () => {
    let used = false;
    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])]);
    await expect(
      decodeToRgba(png, undefined, async () => {
        used = true;
        return decoded;
      }),
    ).rejects.toBeTruthy();
    expect(used).toBe(false);
  });
});
