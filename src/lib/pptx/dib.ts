/** Device-independent bitmaps: the pictures inside Windows metafiles. */
export interface Dib {
  width: number;
  height: number;
  /** RGBA, first row on top. */
  pixels: Uint8Array;
  /** Rows were stored from the bottom: source rectangles then count from there. */
  bottomUp: boolean;
  /** One bit a pixel: often a mask. */
  mono: boolean;
}
/** A whole JPEG or PNG file standing for the pixels. */
export interface EncodedDib {
  width: number;
  height: number;
  type: "image/jpeg" | "image/png";
  bytes: Uint8Array;
}

const MAX_PIXELS = 40_000_000;

const channel = (mask: number): ((v: number) => number) => {
  if (mask === 0) return () => 0;
  const shift = 31 - Math.clz32(mask & -mask);
  const most = mask >>> shift;
  return (v) => Math.round((((v & mask) >>> shift) * 255) / most);
};

/** Run-length data (`bits` 4 or 8) as one palette index per pixel, bottom row first. */
function unpack(data: Uint8Array, width: number, height: number, bits: number): Uint8Array {
  const out = new Uint8Array(width * height);
  let [x, y] = [0, 0];
  const put = (v: number) => {
    if (x < width && y < height) out[y * width + x] = v;
    x++;
  };
  for (let i = 0; i + 1 < data.length && y < height; ) {
    const [n, v] = [data[i], data[i + 1]];
    i += 2;
    if (n > 0) for (let k = 0; k < n; k++) put(bits === 8 ? v : k % 2 ? v & 15 : v >> 4);
    else if (v === 0) [x, y] = [0, y + 1];
    else if (v === 1) break;
    else if (v === 2) {
      x += data[i] ?? 0;
      y += data[i + 1] ?? 0;
      i += 2;
    } else {
      for (let k = 0; k < v; k++) put(bits === 8 ? (data[i + k] ?? 0) : k % 2 ? (data[i + (k >> 1)] ?? 0) & 15 : (data[i + (k >> 1)] ?? 0) >> 4);
      const used = bits === 8 ? v : (v + 1) >> 1;
      i += used + (used % 2);
    }
  }
  return out;
}

/** Reads a bitmap from its header `info` and its `bits` (which follow the header when not given). */
export function readDib(info: Uint8Array, bits?: Uint8Array): Dib | EncodedDib | null {
  const view = new DataView(info.buffer, info.byteOffset, info.byteLength);
  if (info.length < 12) return null;
  const headerSize = view.getUint32(0, true);
  const core = headerSize === 12;
  if (!core && (headerSize < 40 || info.length < 40)) return null;
  const width = core ? view.getUint16(4, true) : view.getInt32(4, true);
  const signed = core ? view.getUint16(6, true) : view.getInt32(8, true);
  const height = Math.abs(signed);
  const depth = view.getUint16(core ? 10 : 14, true);
  const compression = core ? 0 : view.getUint32(16, true);
  if (width <= 0 || height <= 0 || width * height > MAX_PIXELS) return null;

  const used = core ? 0 : view.getUint32(32, true);
  const masked = !core && headerSize === 40 && (compression === 3 || compression === 6);
  const paletteAt = headerSize + (masked ? (compression === 6 ? 16 : 12) : 0);
  const entry = core ? 3 : 4;
  const colours = depth <= 8 ? Math.min(used || 1 << depth, 256) : Math.min(used, 256);
  const data = bits ?? info.subarray(paletteAt + colours * entry);
  if (compression === 4 || compression === 5) return { width, height, type: compression === 4 ? "image/jpeg" : "image/png", bytes: data };
  if (![1, 4, 8, 16, 24, 32].includes(depth) || compression > 6) return null;

  const pixels = new Uint8Array(width * height * 4);
  const palette = (i: number): [number, number, number] => {
    const at = paletteAt + i * entry;
    if (i < colours && at + 2 < info.length) return [info[at + 2], info[at + 1], info[at]];
    return depth === 1 ? (i ? [255, 255, 255] : [0, 0, 0]) : [0, 0, 0];
  };
  const table = depth <= 8 ? Array.from({ length: 1 << depth }, (_, i) => palette(i)) : [];
  const rle = compression === 1 ? 8 : compression === 2 ? 4 : 0;
  const indices = rle ? unpack(data, width, height, rle) : null;
  const stride = ((width * depth + 31) >> 5) * 4;
  const mask = (i: number, fallback: number) => ((compression === 3 || compression === 6) && info.length >= 52 ? view.getUint32(40 + 4 * i, true) : fallback);
  const [red, green, blue] = depth === 16 ? [mask(0, 0x7c00), mask(1, 0x3e0), mask(2, 0x1f)].map(channel) : [mask(0, 0xff0000), mask(1, 0xff00), mask(2, 0xff)].map(channel);
  let opacity = 0;
  for (let row = 0; row < height; row++) {
    const from = row * stride;
    let to = (signed < 0 ? row : height - 1 - row) * width * 4;
    for (let x = 0; x < width; x++, to += 4) {
      let [r, g, b, a] = [0, 0, 0, 255];
      if (depth <= 8) {
        const i = indices ? indices[row * width + x] : ((data[from + ((x * depth) >> 3)] ?? 0) >> (8 - depth - ((x * depth) & 7))) & ((1 << depth) - 1);
        [r, g, b] = table[i];
      } else if (depth === 24) {
        const at = from + x * 3;
        [r, g, b] = [data[at + 2] ?? 0, data[at + 1] ?? 0, data[at] ?? 0];
      } else {
        const at = from + (x * depth) / 8;
        const v = depth === 16 ? (data[at] ?? 0) | ((data[at + 1] ?? 0) << 8) : (data[at] ?? 0) | ((data[at + 1] ?? 0) << 8) | ((data[at + 2] ?? 0) << 16) | ((data[at + 3] ?? 0) << 24);
        [r, g, b] = [red(v), green(v), blue(v)];
        if (depth === 32) a = v >>> 24;
      }
      pixels[to] = r;
      pixels[to + 1] = g;
      pixels[to + 2] = b;
      pixels[to + 3] = a;
      opacity |= a;
    }
  }
  // The fourth byte usually means nothing: only alpha blending reads it, and never when it is all zero.
  if (opacity === 0) for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  return { width, height, pixels, bottomUp: signed > 0, mono: depth === 1 };
}
