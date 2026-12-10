/** The Watermark tool's settings, shared by its page and the workflow step (same defaults, same call). */

/** The colour chips of the Watermark tool, as RGB in 0..1. */
export const WATERMARK_COLORS = [
  { id: "gray", r: 0.5, g: 0.5, b: 0.5 },
  { id: "black", r: 0, g: 0, b: 0 },
  { id: "red", r: 0.8, g: 0.08, b: 0.08 },
  { id: "blue", r: 0.08, g: 0.27, b: 0.8 },
] as const;

/** The page's starting values: opacity in percent (5..100), font size in points, angle in degrees. */
export const WATERMARK_DEFAULTS = { opacity: 30, fontSize: 60, angle: 45, colorIdx: 0 } as const;

export const WATERMARK_OPACITY_RANGE = [5, 100] as const;

export interface WatermarkSettings {
  text: string;
  /** Percent, 5..100. */
  opacity: number;
  fontSize: number;
  angle: number;
  colorIdx: number;
}

/**
 * The arguments of `watermarkPdf` after the file: the trimmed text (or the fallback word when it is
 * blank), size, opacity as 0..1, angle and colour.
 */
export function watermarkArgs(s: WatermarkSettings, fallbackText: string): [string, number, number, number, number, number, number] {
  const c = WATERMARK_COLORS[s.colorIdx] ?? WATERMARK_COLORS[0];
  return [s.text.trim() || fallbackText, s.fontSize, s.opacity / 100, s.angle, c.r, c.g, c.b];
}
