import { describe, expect, it } from "vitest";
import { HEAD_BYTES, IMAGE_ACCEPT, acceptsImageFile, formatLabel, hasHeicExtension, isHeic } from "./detect";

/** An ISO-BMFF `ftyp` box: size, "ftyp", major brand, minor version 0, compatible brands. */
function ftyp(major: string, compatible: string[] = []): Uint8Array {
  const size = 16 + 4 * compatible.length;
  const out = new Uint8Array(size + 8);
  new DataView(out.buffer).setUint32(0, size);
  const ascii = (s: string, at: number) => [...s].forEach((c, i) => (out[at + i] = c.charCodeAt(0)));
  ascii("ftyp", 4);
  ascii(major, 8);
  compatible.forEach((b, i) => ascii(b, 16 + 4 * i));
  ascii("meta", size + 4);
  return out;
}

describe("isHeic", () => {
  it.each(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"])("recognises the %s brand", (brand) => {
    expect(isHeic(ftyp(brand))).toBe(true);
  });

  it("recognises a HEIC listed as a compatible brand after a generic major brand", () => {
    expect(isHeic(ftyp("mif1", ["mif1", "heic", "miaf"]))).toBe(true);
  });

  it.each(["mp42", "isom", "avif", "avis", "M4A ", "qt  ", "crx "])("refuses the %s brand", (brand) => {
    expect(isHeic(ftyp(brand))).toBe(false);
  });

  it("refuses an AVIF that declares the generic mif1 brand", () => {
    expect(isHeic(ftyp("avif", ["mif1", "miaf"]))).toBe(false);
    expect(isHeic(ftyp("mif1", ["avif", "mif1", "miaf"]))).toBe(false);
  });

  it("refuses other formats, truncation and garbage", () => {
    expect(isHeic(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);
    expect(isHeic(ftyp("heic").slice(0, 11))).toBe(false);
    expect(isHeic(new Uint8Array(0))).toBe(false);
    const bad = ftyp("heic");
    bad[4] = 0x46; // "Ftyp"
    expect(isHeic(bad)).toBe(false);
  });

  it("reads brands only inside the box, on a subarray view too", () => {
    const outer = new Uint8Array(40);
    outer.set(ftyp("heic"), 8);
    expect(isHeic(outer.subarray(8))).toBe(true);
    expect(HEAD_BYTES).toBeGreaterThanOrEqual(32);
  });
});

describe("hasHeicExtension", () => {
  it("matches .heic and .heif in any case", () => {
    expect(hasHeicExtension("IMG_0001.HEIC")).toBe(true);
    expect(hasHeicExtension("photo.heif")).toBe(true);
    expect(hasHeicExtension("photo.heic.jpg")).toBe(false);
    expect(hasHeicExtension("heic")).toBe(false);
  });
});

describe("acceptsImageFile", () => {
  it("accepts by MIME type, by .heic/.heif extension or by sniffed type", () => {
    expect(acceptsImageFile({ name: "a.png", type: "image/png" }, null)).toBe(true);
    expect(acceptsImageFile({ name: "IMG_1.HEIC", type: "" }, null)).toBe(true);
    expect(acceptsImageFile({ name: "IMG_1.heif", type: "application/octet-stream" }, null)).toBe(true);
    expect(acceptsImageFile({ name: "blob", type: "" }, "image/heic")).toBe(true);
    expect(acceptsImageFile({ name: "notes.txt", type: "text/plain" }, null)).toBe(false);
    expect(acceptsImageFile({ name: "doc.pdf", type: "application/pdf" }, null)).toBe(false);
  });

  it("offers HEIC in the file picker, which does not map it to image/* on Linux and Windows", () => {
    expect(IMAGE_ACCEPT.split(",")).toEqual(["image/*", ".heic", ".heif", "image/heic", "image/heif"]);
  });
});

describe("formatLabel", () => {
  it("names the extension, else the sniffed type, else nothing", () => {
    expect(formatLabel("IMG_0001.heic", "image/heic")).toBe("HEIC");
    expect(formatLabel("photo", "image/heic")).toBe("HEIC");
    expect(formatLabel("scan", "image/webp")).toBe("WEBP");
    expect(formatLabel("blob", null)).toBe("");
  });
});
