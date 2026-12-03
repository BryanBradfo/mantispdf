import { toVisible, type PageGeometry } from "../redact/search";
import { visibleSize } from "../markdown/extract";
import type { TextPiece } from "../markdown/types";
import type { Rect } from "./graphics";

/** A web link on a page: where it can be clicked (visible space, y down) and its address. */
export interface PageLink extends Rect {
  url: string;
}

interface AnnotationLike {
  subtype?: string;
  rect?: ArrayLike<number>;
  /** pdf.js sets it only for addresses it considers safe (http, https, mailto, ...). */
  url?: string;
}

/** The web links of a page from its pdf.js annotations (links to places inside the PDF are left out). */
export function readLinks(annotations: ReadonlyArray<object>, geometry: PageGeometry): PageLink[] {
  const { height } = visibleSize(geometry);
  const out: PageLink[] = [];
  for (const a of annotations as ReadonlyArray<AnnotationLike>) {
    if (a.subtype !== "Link" || typeof a.url !== "string" || !/^(https?:|mailto:)/i.test(a.url) || !a.rect || a.rect.length < 4) continue;
    const [ax, ay] = toVisible(geometry, a.rect[0], a.rect[1]);
    const [bx, by] = toVisible(geometry, a.rect[2], a.rect[3]);
    out.push({ x0: Math.min(ax, bx), x1: Math.max(ax, bx), y0: height - Math.max(ay, by), y1: height - Math.min(ay, by), url: a.url });
  }
  return out;
}

/** The nearest word boundary to `i` (a space on either side), or `i` itself when it already is one. */
function snap(s: string, i: number): number {
  if (i <= 0 || i >= s.length || /\s/.test(s[i - 1]) || /\s/.test(s[i])) return i;
  let a = i;
  while (a > 0 && !/\s/.test(s[a - 1])) a--;
  let b = i;
  while (b < s.length && !/\s/.test(s[b])) b++;
  return i - a <= b - i ? a : b;
}

/**
 * Text pieces with the address of the link they sit under. A piece only partly under a link is cut
 * where the link starts and ends (characters taken as equally wide, cuts moved to the nearest word
 * boundary): the linked words become a piece of their own.
 */
export function linkPieces(pieces: TextPiece[], links: PageLink[]): TextPiece[] {
  if (!links.length) return pieces;
  const out: TextPiece[] = [];
  for (const p of pieces) {
    const mid = p.y - 0.3 * p.size;
    const link = links.find((l) => mid >= l.y0 - 1 && mid <= l.y1 + 1 && l.x0 < p.x + p.width - 0.5 && l.x1 > p.x + 0.5);
    const n = p.str.length;
    if (!link || n === 0 || p.width <= 0) {
      out.push(p);
      continue;
    }
    const cw = p.width / n;
    let i0 = Math.max(0, Math.min(n, Math.round((link.x0 - p.x) / cw)));
    let i1 = Math.max(0, Math.min(n, Math.round((link.x1 - p.x) / cw)));
    i0 = snap(p.str, i0);
    i1 = snap(p.str, i1);
    // Leading and trailing spaces stay out of the link.
    while (i0 < i1 && /\s/.test(p.str[i0])) i0++;
    while (i1 > i0 && /\s/.test(p.str[i1 - 1])) i1--;
    if (i1 <= i0) {
      out.push(p);
      continue;
    }
    const part = (from: number, to: number, url?: string): TextPiece => {
      const q: TextPiece = { ...p, str: p.str.slice(from, to), x: p.x + from * cw, width: (to - from) * cw };
      if (url) q.link = url;
      return q;
    };
    if (i0 > 0) out.push(part(0, i0));
    out.push(part(i0, i1, link.url));
    if (i1 < n) out.push(part(i1, n));
  }
  return out;
}
