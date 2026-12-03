/**
 * PDF to Markdown: the pure layout pipeline (no DOM). A page's text items, in visible page space
 * with y measured DOWN from the top edge, become lines in reading order (`layout.ts`), then blocks
 * (`structure.ts`), then Markdown or plain text (`render.ts`).
 */

/** One run of text from pdf.js, already in the visible page space (rotation applied). */
export interface TextPiece {
  str: string;
  /** Left edge of the run. */
  x: number;
  /** Baseline, measured down from the top edge of the visible page. */
  y: number;
  /** Advance of the whole run along the text. */
  width: number;
  /** Font size (em) in page units. */
  size: number;
  /** pdf.js font id (`fontName` of the text item), when known: the Word export reads weight and style from it. */
  font?: string;
  /** Fill colour of the run as `rrggbb`, when known. */
  color?: string;
  /** Web address of a link annotation over the run (Word export). */
  link?: string;
}

/** Style of a stretch of a line or block: the font id and colour of the pieces it came from. */
export interface StyleSpan {
  /** Offsets in the text, end excluded. */
  start: number;
  end: number;
  font?: string;
  color?: string;
  /** Font size of the stretch. */
  size?: number;
  /** Raised or lowered against the line's baseline (footnote marks, indices). */
  script?: "super" | "sub";
  /** Web address the stretch links to. */
  link?: string;
}

/** The text of one page. */
export interface PageText {
  /** Visible page size (rotation applied). */
  width: number;
  height: number;
  pieces: TextPiece[];
}

/** Where a line sits on a two-column page. */
export type Column = "full" | "left" | "right";

/** A line of text in reading order, with what the structure pass needs to know about it. */
export interface Line {
  /** Page index (0-based). */
  page: number;
  /** Normalised text: words separated by single spaces, no leading or trailing space. */
  text: string;
  x0: number;
  x1: number;
  /** Baseline (down from the top). */
  y: number;
  /** Font size carrying most of the line's characters. */
  size: number;
  column: Column;
  /** Left and right edges of the text block (column or page) the line belongs to. */
  blockLeft: number;
  blockRight: number;
  /** In the top or bottom 8 % of the page (header and footer candidates). */
  zone: "top" | "bottom" | null;
  /** The line ended with a soft hyphen (dropped from `text`): the word goes on on the next line. */
  softHyphen: boolean;
  /** x of the character at a text offset (for the start of a list item's text). */
  xAt: (offset: number) => number;
  /** Font and colour of each stretch of `text` (only when the pieces carried them). */
  runs?: StyleSpan[];
}

/** What a block keeps of its source for richer outputs (Word): its lines and the style of its text. */
interface BlockSource {
  lines?: Line[];
  runs?: StyleSpan[];
}

export type Block =
  | ({ kind: "heading"; level: 1 | 2 | 3; text: string } & BlockSource)
  | ({ kind: "paragraph"; text: string } & BlockSource)
  | ({ kind: "item"; ordered: boolean; number: number; depth: number; text: string } & BlockSource);

export interface Conversion {
  blocks: Block[];
  pages: number;
  words: number;
  headings: number;
  /** Fewer than 20 characters came out of the whole document (a scan without a text layer). */
  empty: boolean;
}
