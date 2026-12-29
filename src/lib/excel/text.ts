import type { Canvas } from "../pptx/canvas";
import { BLACK, type Colour } from "../pptx/colour";
import type { FontBook } from "../pptx/fonts";
import { chain, translate, type Matrix } from "../pptx/matrix";
import { Path } from "../pptx/path";
import type { Font } from "./styles";

export interface Piece {
  text: string;
  font: Font;
}
interface Span {
  text: string;
  font: number;
  size: number;
  stretch: number;
  rise: number;
  flags: number;
  box: readonly [number, number];
  colour: Colour;
  underline?: "single" | "double";
  strike: boolean;
}
interface Line {
  width: number;
  ascent: number;
  descent: number;
  runs: { span: number; x: number; width: number }[];
}
/** Text broken into lines, ready to draw any number of times. */
export interface Block {
  id: number;
  spans: Span[];
  lines: Line[];
  width: number;
  height: number;
}

/** Spreadsheets neither kern nor join letters. */
const PLAIN = 32 | 64;
const WIDE = 1e6;
const RTL = /^[^\p{L}]*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u;

/** Lays text out for cells, headers and footers. */
export class Typesetter {
  constructor(
    readonly canvas: Canvas,
    private readonly fonts: FontBook,
  ) {}

  /** `width`: where lines wrap; without it they only end at line breaks. */
  async set(pieces: Piece[], { width, justify = false, rtl }: { width?: number; justify?: boolean; rtl?: boolean } = {}): Promise<Block> {
    const spans: Span[] = [];
    for (const { text, font } of pieces) {
      const size = Math.min(1638, Math.max(1, font.size));
      const raised = font.vertical === "superscript" ? 0.33 : font.vertical === "subscript" ? -0.12 : 0;
      for (const p of await this.fonts.split(text, { latin: font.name, eastAsian: font.name, complex: "", bold: font.bold, italic: font.italic }))
        spans.push({
          text: p.text, font: p.font, size: raised ? size * 0.65 : size, stretch: p.stretch, rise: raised * size, box: p.box ?? [0, 0],
          flags: (p.fakeBold ? 1 : 0) + (p.fakeItalic ? 2 : 0) + PLAIN, colour: font.colour ?? BLACK, underline: font.underline, strike: font.strike,
        });
    }
    const across = Math.max(1, width ?? WIDE);
    const out = this.canvas.writer.layout(
      spans.map((s) => s.text),
      spans.map((s) => String(s.font)),
      Float64Array.from(spans.flatMap((s) => [s.size, 0, s.stretch, s.rise, s.flags, ...s.box])),
      Float64Array.from([across, across, 0, 0, 36]),
      new Float64Array(),
      (rtl ?? RTL.test(pieces.map((p) => p.text).join("").slice(0, 40))) ? 1 : 0,
      justify ? 0 : -1,
    );
    let i = 0;
    const next = () => out[i++];
    const id = next();
    const lines = Array.from({ length: next() }, (): Line => {
      const [w, ascent, descent] = [next(), next(), next()];
      next();
      return { width: w, ascent, descent, runs: Array.from({ length: next() }, () => ({ span: next(), x: next(), width: next() })) };
    });
    return { id, spans, lines, width: lines.reduce((w, l) => Math.max(w, l.width), 0), height: lines.reduce((h, l) => h + l.ascent + l.descent, 0) };
  }

  private readonly widths = new Map<string, number>();
  /** Width of a text on one line; nothing of it is kept. */
  async measure(text: string, font: Font): Promise<number> {
    const key = `${font.name}/${font.size}/${font.bold}/${font.italic}/${font.vertical}/${text}`;
    let width = this.widths.get(key);
    if (width === undefined) {
      const { writer } = this.canvas;
      const count = writer.paragraph_count();
      ({ width } = await this.set([{ text, font }]));
      writer.forget_paragraphs(count);
      if (this.widths.size > 5000) this.widths.clear();
      this.widths.set(key, width);
    }
    return width;
  }

  /** Draws the lines down from `y`; `lean` (0 to 1) places each in the room from `x` on. `ink` replaces the text's colour. */
  draw(block: Block, m: Matrix, x: number, y: number, room: number, lean: number, ink?: Colour): void {
    const { canvas } = this;
    const { id, spans, lines } = block;
    const placed = lines.map((l) => {
      const at = { l, x: x + (room - l.width) * lean, base: y + l.ascent };
      y += l.ascent + l.descent;
      return at;
    });
    canvas.text(m, (put) => placed.forEach(({ l, x: left, base }, i) => l.runs.length > 0 && put(id, i, left, base, l.runs.map((r) => ink ?? spans[r.span].colour))), true);
    for (const { l, x: left, base } of placed)
      for (const r of l.runs) {
        const s = spans[r.span];
        const thin = Math.max(0.4, s.size * 0.05);
        const bar = (up: number) => {
          const box = { x: 0, y: 0, w: r.width, h: thin };
          canvas.fill(new Path().rect(0, 0, r.width, thin).segments, chain(m, translate(left + r.x, base - s.rise + up)), { kind: "solid", colour: ink ?? s.colour }, box);
        };
        if (s.underline) bar(s.size * 0.1);
        if (s.underline === "double") bar(s.size * 0.1 + thin * 2);
        if (s.strike) bar(-s.size * 0.28);
      }
  }
}
