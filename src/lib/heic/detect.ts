/** HEIC/HEIF detection (ISO-BMFF `ftyp` brands) and the file acceptance rules of the image tools. */

/** Leading bytes to read for sniffing: enough for an `ftyp` box with several compatible brands. */
export const HEAD_BYTES = 64;

/** HEVC-coded image brands. */
const HEVC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx"]);
/** Generic HEIF brands: HEIC unless the file says it is AVIF. */
const GENERIC_BRANDS = new Set(["mif1", "msf1"]);
const AVIF_BRANDS = new Set(["avif", "avis"]);

/** The DropZone `accept`: Linux and Windows pickers do not count HEIC as `image/*`. */
export const IMAGE_ACCEPT = "image/*,.heic,.heif,image/heic,image/heif";

/** True for a HEIC/HEIF still image: its `ftyp` major brand (or, after a generic one, a compatible brand) is HEVC. */
export function isHeic(head: Uint8Array): boolean {
  if (head.length < 12) return false;
  const ascii = (at: number) => String.fromCharCode(head[at], head[at + 1], head[at + 2], head[at + 3]);
  if (ascii(4) !== "ftyp") return false;
  const size = ((head[0] << 24) | (head[1] << 16) | (head[2] << 8) | head[3]) >>> 0;
  const major = ascii(8);
  if (HEVC_BRANDS.has(major)) return true;
  if (!GENERIC_BRANDS.has(major)) return false;
  // Compatible brands follow the minor version (offset 16), up to the end of the box.
  const end = Math.min(size, head.length);
  const compatible: string[] = [];
  for (let at = 16; at + 4 <= end; at += 4) compatible.push(ascii(at));
  if (compatible.some((b) => HEVC_BRANDS.has(b))) return true;
  return !compatible.some((b) => AVIF_BRANDS.has(b));
}

export function hasHeicExtension(name: string): boolean {
  return /.\.hei[cf]$/i.test(name);
}

/** Whether the image tools take a file: an image MIME type, a .heic/.heif name, or a sniffed image type. */
export function acceptsImageFile(file: { name: string; type: string }, sniffed: string | null): boolean {
  return file.type.startsWith("image/") || hasHeicExtension(file.name) || sniffed !== null;
}

/**
 * What an image card shows when the browser cannot preview the file: its extension, else the format
 * its bytes were sniffed as ("HEIC" for `image/heic`), else nothing.
 */
export function formatLabel(name: string, sniffed: string | null): string {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1];
  if (ext) return ext.toUpperCase();
  return sniffed?.startsWith("image/") ? sniffed.slice(6).toUpperCase() : "";
}
