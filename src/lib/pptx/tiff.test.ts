import { zlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readTiff } from "./tiff";

/** One strip; tags are [tag, value or values], all as 32-bit numbers. */
function tiff(data: Uint8Array | number[], tags: [number, number | number[]][], le = true): Uint8Array {
  const all: [number, number[]][] = [...tags, [273, 8], [279, data.length]].map(([t, v]) => [t as number, [v].flat() as number[]]);
  const out = new Uint8Array(8 + data.length + 2 + all.length * 12 + 4000);
  const v = new DataView(out.buffer);
  out.set(le ? [0x49, 0x49] : [0x4d, 0x4d]);
  v.setUint16(2, 42, le);
  out.set(data, 8);
  const at = 8 + data.length;
  v.setUint32(4, at, le);
  v.setUint16(at, all.length, le);
  let spare = at + 2 + all.length * 12;
  all.forEach(([tag, list], i) => {
    const p = at + 2 + i * 12;
    v.setUint16(p, tag, le);
    v.setUint16(p + 2, 4, le);
    v.setUint32(p + 4, list.length, le);
    if (list.length === 1) v.setUint32(p + 8, list[0], le);
    else {
      v.setUint32(p + 8, spare, le);
      for (const n of list) {
        v.setUint32(spare, n, le);
        spare += 4;
      }
    }
  });
  return out;
}
const rgb = (w: number, h: number, compression = 1): [number, number][] => [[256, w], [257, h], [258, 8], [259, compression], [262, 2], [277, 3]];
const colours = (b: Uint8Array) => {
  const d = readTiff(b);
  return d && Array.from({ length: d.width * d.height }, (_, i) => [...d.pixels.subarray(i * 4, i * 4 + 4)]);
};
const RED_BLUE = [[255, 0, 0, 255], [0, 0, 255, 255]];

describe("readTiff", () => {
  it("reads plain, PackBits and Deflate pictures in either byte order", () => {
    const plain = [255, 0, 0, 0, 0, 255];
    for (const le of [true, false]) expect(colours(tiff(plain, rgb(2, 1), le))).toEqual(RED_BLUE);
    expect(colours(tiff([0, 255, 253, 0, 0, 255], rgb(2, 1, 32773)))).toEqual(RED_BLUE);
    expect(colours(tiff(zlibSync(new Uint8Array(plain)), rgb(2, 1, 8)))).toEqual(RED_BLUE);
  });
  it("reads LZW, with a word that names itself, and the difference predictor", () => {
    // 9-bit codes: clear, 255, 258 (the word being defined), end.
    const bits = [256, 255, 258, 257].map((c) => c.toString(2).padStart(9, "0")).join("").padEnd(40, "0");
    const data = Array.from({ length: 5 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8), 2));
    expect(colours(tiff(data, rgb(1, 1, 5)))).toEqual([[255, 255, 255, 255]]);
    expect(colours(tiff([10, 20, 30, 1, 1, 1], [...rgb(2, 1), [317, 2]]))).toEqual([[10, 20, 30, 255], [11, 21, 31, 255]]);
  });
  it("reads black and white, palettes, inks and transparency", () => {
    const small = (w: number, depth: number, kind: number, samples = 1): [number, number][] => [[256, w], [257, 1], [258, depth], [262, kind], [277, samples]];
    expect(colours(tiff([0b10000000], small(2, 1, 0)))).toEqual([[0, 0, 0, 255], [255, 255, 255, 255]]);
    expect(colours(tiff([0b01000000], [...small(2, 1, 3), [320, [0, 65535, 0, 0, 65535, 0]] as unknown as [number, number]]))).toEqual([[0, 0, 255, 255], [255, 0, 0, 255]]);
    expect(colours(tiff([0, 255, 255, 0], small(1, 8, 5, 4)))).toEqual([[255, 0, 0, 255]]);
    expect(colours(tiff([1, 2, 3, 128], [...small(1, 8, 2, 4), [338, 2]]))).toEqual([[1, 2, 3, 128]]);
  });
  it("refuses absurd sizes, unknown kinds and broken files without throwing", () => {
    expect(readTiff(tiff([0], rgb(60_000, 60_000)))).toBeNull();
    expect(readTiff(tiff([0], rgb(2, 1, 7)))).toBeNull();
    expect(readTiff(tiff([1, 2, 3], rgb(2, 1, 8)))).toBeNull();
    expect(readTiff(new Uint8Array([0x49, 0x49, 42, 0, 255, 255, 255, 255]))).toBeNull();
  });
});
