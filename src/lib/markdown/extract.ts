import { toVisible, type PageGeometry } from "../redact/search";
import type { PageText, TextPiece } from "./types";

/** The parts of a pdf.js `TextItem` the conversion uses. */
interface TextItemLike {
  str: string;
  /** Text space to user space: `[a, b, c, d, e, f]`. */
  transform: number[];
  /** Advance of the whole string in user space units. */
  width: number;
  height?: number;
  fontName?: string;
  /** Set by the Word export's page reader (`rrggbb`), not by pdf.js. */
  color?: string;
}

const isTextItem = (item: object): item is TextItemLike => "str" in item && "transform" in item;

/** Visible page size: the CropBox, sides swapped on pages turned a quarter. */
export function visibleSize({ view, rotate }: PageGeometry): { width: number; height: number } {
  const w = Math.abs(view[2] - view[0]);
  const h = Math.abs(view[3] - view[1]);
  return ((rotate % 180) + 180) % 180 === 90 ? { width: h, height: w } : { width: w, height: h };
}

/**
 * pdf.js text items to pieces in the visible page space (page rotation applied, y down from the top).
 * Only text that reads left to right once the page is shown upright is kept: sideways text (margin
 * stamps, rotated labels) would cut into the lines.
 */
export function pageTextFromItems(items: ReadonlyArray<object>, geometry: PageGeometry): PageText {
  const { width, height } = visibleSize(geometry);
  const pieces: TextPiece[] = [];
  for (const item of items) {
    if (!isTextItem(item) || !item.str) continue;
    const [a, b, c, d, e, f] = item.transform;
    const along = Math.hypot(a, b);
    const size = Math.hypot(c, d) || item.height || 0;
    if (!along || !size) continue;
    const [x0, y0] = toVisible(geometry, e, f);
    const [x1, y1] = toVisible(geometry, e + a / along, f + b / along);
    if (x1 - x0 < 0.9 || Math.abs(y1 - y0) > 0.2) continue;
    const piece: TextPiece = { str: item.str, x: x0, y: height - y0, width: item.width, size };
    if (item.fontName) piece.font = item.fontName;
    if (item.color) piece.color = item.color;
    pieces.push(piece);
  }
  return { width, height, pieces };
}
