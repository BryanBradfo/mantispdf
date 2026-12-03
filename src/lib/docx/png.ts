import { zlibSync } from "fflate";

/** CRC-32 (PNG chunks). */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC_TABLE[(c ^ p[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  const tag = new Uint8Array([...type].map((c) => c.charCodeAt(0)));
  out.set(tag, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32([tag, data]));
  return out;
}

/** pdf.js `ImageKind`: 1 = 1 bit grey (1 is white), 2 = RGB, 3 = RGBA. */
export type RawKind = 1 | 2 | 3;

/**
 * Raw pdf.js image pixels to a PNG (filter 0, deflate level 6). RGBA whose alpha is opaque everywhere is
 * written as RGB, a third smaller.
 */
export function encodePng(width: number, height: number, kind: RawKind, data: Uint8Array | Uint8ClampedArray): Uint8Array {
  let colorType: number;
  let bitDepth = 8;
  let stride: number;
  let src: Uint8Array | Uint8ClampedArray = data;
  if (kind === 1) {
    colorType = 0;
    bitDepth = 1;
    stride = (width + 7) >> 3;
  } else if (kind === 2) {
    colorType = 2;
    stride = width * 3;
  } else {
    let opaque = true;
    for (let i = 3; i < data.length; i += 4)
      if (data[i] !== 255) {
        opaque = false;
        break;
      }
    if (opaque) {
      const rgb = new Uint8Array(width * height * 3);
      for (let i = 0, j = 0; j < rgb.length; i += 4, j += 3) {
        rgb[j] = data[i];
        rgb[j + 1] = data[i + 1];
        rgb[j + 2] = data[i + 2];
      }
      src = rgb;
        colorType = 2;
      stride = width * 3;
    } else {
      colorType = 6;
      stride = width * 4;
    }
  }
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(src.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", zlibSync(raw, { level: 6 })), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
