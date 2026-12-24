import { describe, expect, it } from "vitest";
import { readDib, type Dib } from "./dib";
import { readMetafile, type MetaItem } from "./metafile";

/** Little-endian bytes: numbers are 16-bit words, `u32` makes two of them. */
const words = (...list: number[]) => list.flatMap((v) => [v & 255, (v >> 8) & 255]);
const u32 = (v: number) => [v & 0xffff, v >>> 16];
const record = (type: number, ...params: number[]) => words(...u32(params.length + 3), type, ...params);

/** A placeable WMF of 1000 x 500 units at 1000 to the inch: 72 x 36 points. */
function wmf(...records: number[][]): Uint8Array {
  const placeable = words(...u32(0x9ac6cdd7), 0, 0, 0, 1000, 500, 1000, 0, 0, 0);
  return new Uint8Array([...placeable, ...words(1, 9, 0x300, 0, 0, 0, 0, 0, 0), ...records.flat(), ...record(0)]);
}
const RED = u32(0x0000ff);
const fills = (items: MetaItem[]) => items.filter((i) => i.kind === "fill");

describe("readMetafile", () => {
  it("replays pens, brushes and outlines in points", () => {
    const file = readMetafile(
      wmf(record(0x2fa, 0, 20, 0, ...u32(0)), record(0x2fc, 0, ...RED, 0), record(0x12d, 0), record(0x12d, 1), record(0x41b, 250, 500, 0, 0)),
    )!;
    expect([file.width, file.height]).toEqual([72, 36]);
    const [fill, stroke] = file.items;
    expect(fill).toMatchObject({ kind: "fill", colour: { r: 1, g: 0, b: 0 } });
    if (fill.kind !== "fill" || stroke.kind !== "stroke") throw new Error("kinds");
    expect(fill.path[2]).toEqual(["L", 36, 18]);
    expect(stroke.pen.width).toBeCloseTo(1.44, 5);
  });

  it("joins lines drawn one after the other", () => {
    const { items } = readMetafile(wmf(record(0x214, 0, 0), record(0x213, 0, 500), record(0x213, 500, 500)))!;
    expect(items).toHaveLength(1);
    expect(items[0].kind === "stroke" && items[0].path.map((s) => s[0])).toEqual(["M", "L", "L"]);
  });

  it("keeps the clip and colours of a saved state", () => {
    const box = record(0x41b, 500, 1000, 0, 0);
    const { items } = readMetafile(wmf(record(0x1e), record(0x416, 100, 100, 0, 0), box, record(0x127, 0xffff), box))!;
    expect(fills(items).map((i) => i.clip.length)).toEqual([1, 0]);
  });

  it("reads text with its font, colour, side and length", () => {
    const face = [..."Arial\0"].map((c) => c.charCodeAt(0));
    const font = [0xffff - 99, 0, 0, 0, 700, 1, 0, 0, 0].flatMap((v) => v);
    const faceWords = [0, 2, 4].map((i) => face[i] | (face[i + 1] << 8));
    const file = readMetafile(
      wmf(record(0x2fb, ...font, ...faceWords), record(0x12d, 0), record(0x209, ...RED), record(0x12e, 6), record(0xa32, 100, 500, 2, 0, 0x69 << 8 | 0x48, 60, 30)),
    )!;
    const [item] = file.items;
    if (item.kind !== "text") throw new Error("kind");
    expect(item.text).toMatchObject({ text: "Hi", font: "Arial", bold: true, italic: true, align: 0.5, vertical: "top", colour: { r: 1, g: 0, b: 0 }, x: 36 });
    expect(item.text.size).toBeCloseTo(7.2, 1);
    expect(item.text.width).toBeCloseTo(90 * 0.072, 5);
  });

  it("cuts a picture out with the mask drawn before it, each from its own part of a bitmap", () => {
    // Two pixels wide; the mask is twice as tall as the part used, as in icons.
    const header = (h: number, bits: number) => words(...u32(40), ...u32(2), ...u32(h), 1, bits, ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0));
    const toWords = (b: number[]) => Array.from({ length: b.length / 2 }, (_, i) => b[2 * i] | (b[2 * i + 1] << 8));
    // Bottom row first: all white, then (top, the part used) black and white.
    const mask = [...header(2, 1), 0, 0, 0, 0, 255, 255, 255, 0, 0xc0, 0, 0, 0, 0x40, 0, 0, 0];
    const colour = [...header(1, 24), 0, 0, 255, 0, 255, 0, 0, 0];
    const blit = (rop: number, dib: number[]) => record(0xb41, ...u32(rop), 1, 2, 0, 0, 500, 1000, 0, 0, ...toWords(dib));
    const { items } = readMetafile(wmf(blit(0x8800c6, mask), blit(0x660046, colour)))!;
    expect(items).toHaveLength(1);
    const image = items[0].kind === "image" ? (items[0].image as Dib) : null;
    expect([...image!.pixels]).toEqual([255, 0, 0, 255, 0, 255, 0, 0]);
  });

  it("skips a record cut short and says so, and refuses other bytes", () => {
    const bad = record(0x324, 5000, 1, 1);
    const file = readMetafile(wmf(bad, record(0x41b, 250, 500, 0, 0)))!;
    expect(file.incomplete).toBe(true);
    expect(fills(file.items)).toHaveLength(1);
    expect(readMetafile(new Uint8Array(200))).toBeNull();
    expect(readMetafile(wmf())).toBeNull();
  });
});

describe("readDib", () => {
  const header = (w: number, h: number, bits: number, compression = 0) =>
    words(...u32(40), ...u32(w), ...u32(h), 1, bits, ...u32(compression), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0));

  it("unpacks run lengths", () => {
    const palette = [0, 0, 0, 0, 0, 0, 255, 0, ...new Array<number>(254 * 4).fill(0)];
    const dib = readDib(new Uint8Array([...header(4, 2, 8, 1), ...palette, 4, 1, 0, 0, 0, 3, 0, 1, 0, 0, 0, 1])) as Dib;
    const red = Array.from({ length: 8 }, (_, i) => dib.pixels[i * 4]);
    // The first row stored is the bottom one.
    expect(red).toEqual([0, 255, 0, 0, 255, 255, 255, 255]);
  });

  it("refuses a bitmap with an absurd size", () => {
    expect(readDib(new Uint8Array(header(60_000, 60_000, 24)))).toBeNull();
  });
});
