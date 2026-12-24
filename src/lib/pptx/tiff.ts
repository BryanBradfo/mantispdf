import { unzlibSync } from "fflate";
import type { Dib } from "./dib";

const MAX_PIXELS = 100_000_000;

/** PackBits: a count, then as many bytes, or one byte to repeat. */
function packBits(src: Uint8Array, out: Uint8Array): void {
  for (let i = 0, o = 0; i < src.length && o < out.length; ) {
    const n = src[i++];
    if (n < 128) {
      const part = src.subarray(i, i + Math.min(n + 1, out.length - o));
      out.set(part, o);
      [i, o] = [i + n + 1, o + n + 1];
    } else if (n > 128) {
      out.fill(src[i++] ?? 0, o, o + 257 - n);
      o += 257 - n;
    }
  }
}

/** TIFF's LZW: codes of 9 to 12 bits, highest bit first, one code early. */
function lzw(src: Uint8Array, out: Uint8Array): void {
  const prefix = new Uint16Array(4096);
  const last = new Uint8Array(4096);
  const length = new Uint16Array(4096).fill(1);
  for (let i = 0; i < 256; i++) last[i] = i;
  let [bits, held, width, next, previous, o] = [0, 0, 9, 258, -1, 0];
  /** Writes a word backwards from its end and gives its first byte. */
  const write = (code: number): number => {
    const size = length[code];
    let first = 0;
    for (let k = size - 1, c = code; k >= 0; k--, c = prefix[c]) {
      first = last[c];
      if (o + k < out.length) out[o + k] = first;
    }
    o += size;
    return first;
  };
  for (const byte of src) {
    bits = ((bits << 8) | byte) & 0xffffff;
    held += 8;
    if (held < width) continue;
    held -= width;
    const code = (bits >> held) & ((1 << width) - 1);
    if (code === 257 || o >= out.length) return;
    if (code === 256) {
      [width, next, previous] = [9, 258, -1];
      continue;
    }
    if (code > next || (code === next && previous < 0)) return;
    if (previous >= 0 && next < 4096) {
      prefix[next] = previous;
      length[next] = length[previous] + 1;
      if (code === next) {
        // The word being defined: the previous one and its own first byte.
        let c = previous;
        while (length[c] > 1) c = prefix[c];
        last[next] = last[c];
        write(code);
      } else {
        last[next] = write(code);
      }
      next++;
    } else write(code);
    previous = code;
    if (next >= (1 << width) - 1 && width < 12) width++;
  }
}

/** A TIFF picture: plain, PackBits, LZW or Deflate; null for the kinds nobody puts on a slide (fax, JPEG inside). */
export function readTiff(b: Uint8Array): Dib | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 8) return null;
  const le = b[0] === 0x49;
  if (v.getUint16(2, le) !== 42) return null;
  const at = v.getUint32(4, le);
  if (at + 2 > b.length) return null;
  const tags = new Map<number, number[]>();
  for (let i = 0, n = v.getUint16(at, le); i < n && at + 14 + i * 12 <= b.length; i++) {
    const p = at + 2 + i * 12;
    const [tag, type, count] = [v.getUint16(p, le), v.getUint16(p + 2, le), v.getUint32(p + 4, le)];
    const size = type === 3 ? 2 : type === 4 ? 4 : type === 1 ? 1 : 0;
    const from = size * count > 4 ? v.getUint32(p + 8, le) : p + 8;
    if (size === 0 || count > 1e6 || from + size * count > b.length) continue;
    tags.set(tag, Array.from({ length: count }, (_, k) => (size === 1 ? b[from + k] : size === 2 ? v.getUint16(from + 2 * k, le) : v.getUint32(from + 4 * k, le))));
  }
  const one = (tag: number, fallback: number) => tags.get(tag)?.[0] ?? fallback;
  const [width, height, compression, photometric] = [one(256, 0), one(257, 0), one(259, 1), one(262, 1)];
  const [depth, samples, separate] = [one(258, 1), one(277, 1), one(284, 1) === 2];
  if (width === 0 || height === 0 || width * height > MAX_PIXELS || samples > 8) return null;
  if (![1, 5, 8, 32773, 32946].includes(compression) || ![1, 2, 4, 8, 16].includes(depth) || one(339, 1) !== 1) return null;
  const colours = photometric === 2 ? 3 : photometric === 5 ? 4 : photometric <= 1 || photometric === 3 ? 1 : 0;
  const map = tags.get(320);
  if (colours === 0 || samples < colours || (photometric === 3 && (!map || map.length < 3 << depth))) return null;

  const tiled = tags.has(322);
  const [tw, th] = tiled ? [one(322, width), one(323, height)] : [width, Math.min(height, one(278, height))];
  const [offsets, counts] = [tags.get(tiled ? 324 : 273) ?? [], tags.get(tiled ? 325 : 279) ?? []];
  if (tw === 0 || th === 0 || tw * th > MAX_PIXELS) return null;
  const across = Math.ceil(width / tw);
  const planes = separate ? samples : 1;
  const each = separate ? 1 : samples;
  const row = Math.ceil((tw * each * depth) / 8);
  const pixels = new Uint8Array(width * height * 4).fill(255);
  const cmyk = photometric === 5 ? new Uint8Array(width * height * 4) : pixels;
  const extra = one(338, 0);
  const alpha = samples > colours && (extra === 1 || extra === 2) ? colours : -1;
  const top = (1 << Math.min(8, depth)) - 1;
  const part = new Uint8Array(row * th);
  const perPlane = across * Math.ceil(height / th);

  for (let i = 0; i < Math.min(offsets.length, perPlane * planes); i++) {
    const src = b.subarray(offsets[i], offsets[i] + (counts[i] ?? (compression === 1 ? part.length : b.length)));
    part.fill(0);
    if (compression === 1) part.set(src.subarray(0, part.length));
    else if (compression === 5) lzw(src, part);
    else if (compression === 32773) packBits(src, part);
    else {
      try {
        // Given its room, the unpacker stops there.
        unzlibSync(src, { out: part });
      } catch {
        return null;
      }
    }
    if (one(317, 1) === 2) {
      // Each sample is stored as its difference from the one before it.
      const step = each * (depth === 16 ? 2 : 1);
      if (depth === 8) for (let y = 0; y < th; y++) for (let x = step; x < row; x++) part[y * row + x] += part[y * row + x - step];
      else if (depth === 16) {
        const [hi, lo] = le ? [1, 0] : [0, 1];
        for (let y = 0; y < th; y++) for (let x = step; x + 1 < row; x += 2) {
          const p = y * row + x;
          const sum = part[p + hi] * 256 + part[p + lo] + part[p - step + hi] * 256 + part[p - step + lo];
          [part[p + hi], part[p + lo]] = [sum >> 8, sum];
        }
      }
    }
    const plane = Math.floor(i / perPlane);
    const [left, up] = [((i % perPlane) % across) * tw, Math.floor((i % perPlane) / across) * th];
    for (let y = 0; y < th && up + y < height; y++) for (let x = 0; x < tw && left + x < width; x++) {
      const to = ((up + y) * width + left + x) * 4;
      for (let k = 0; k < each; k++) {
        const c = separate ? plane : k;
        const n = x * each + k;
        let s: number;
        if (depth === 8) s = part[y * row + n];
        else if (depth === 16) s = part[y * row + 2 * n + (le ? 1 : 0)];
        else s = (part[y * row + ((n * depth) >> 3)] >> (8 - depth - ((n * depth) & 7))) & top;
        if (c === alpha) pixels[to + 3] = (s * 255) / top;
        else if (c >= colours) continue;
        else if (photometric === 3 && map) for (let j = 0; j < 3; j++) pixels[to + j] = map[(j << depth) + s] >> 8;
        else if (photometric <= 1) pixels.fill(((photometric === 0 ? top - s : s) * 255) / top, to, to + 3);
        else if (photometric === 5) cmyk[to + c] = s;
        else pixels[to + c] = (s * 255) / top;
      }
    }
  }
  if (photometric === 5) for (let i = 0; i < pixels.length; i += 4) for (let j = 0; j < 3; j++) pixels[i + j] = ((255 - cmyk[i + j]) * (255 - cmyk[i + 3])) / 255;
  return { width, height, pixels, bottomUp: false, mono: false };
}
