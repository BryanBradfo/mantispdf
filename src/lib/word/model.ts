import type { Colour } from "../pptx/colour";
import type { El } from "../pptx/xml";
import type { Label } from "./numbering";
import type { ParaProps, RunProps, Side } from "./props";

export type Link = { url: string } | { anchor: string };

export type Inline = { r: RunProps; link?: Link } & (
  | { kind: "text"; text: string }
  | { kind: "tab" }
  /** A tab to a place of the line whatever its stops: "center" or "right". */
  | { kind: "place"; align: string }
  | { kind: "break"; what: "line" | "page" | "column" }
  | { kind: "field"; field: PageField; target: string; format?: string; saved: string }
  /** A picture, shape, chart or formula, in the line or anchored to the paragraph. */
  | { kind: "drawing"; el: El; part: string }
  | { kind: "math"; el: El; block?: string }
  | { kind: "note"; note: Note; text: string }
  | { kind: "bookmark"; name: string }
);
export type PageField = "PAGE" | "NUMPAGES" | "SECTIONPAGES" | "PAGEREF";

export interface Note {
  end: boolean;
  blocks: Block[];
}

export interface Paragraph {
  kind: "p";
  p: ParaProps;
  style: string | undefined;
  inlines: Inline[];
  /** Style of the paragraph mark: the height of an empty paragraph. */
  mark: RunProps;
  /** It holds nothing but the end of its section. */
  closes?: boolean;
  label?: Label;
}

export interface Cell {
  col: number;
  cols: number;
  /** Rows it covers from its own on; 0 for a cell covered by the one above. */
  rows: number;
  blocks: Block[];
  /** Top, right, bottom, left. */
  margins: [number, number, number, number];
  shade: Colour | null;
  borders: Record<"top" | "right" | "bottom" | "left", Side | undefined>;
  diagonals: [Side | undefined, Side | undefined];
  align: string;
  turn: 0 | 90 | -90;
  width?: { value: number; pct: boolean };
}

export interface Row {
  cells: Cell[];
  height: number;
  exact: boolean;
  header: boolean;
  whole: boolean;
}

export interface Table {
  kind: "tbl";
  rows: Row[];
  /** Saved column widths; empty when the file has none it can be trusted with. */
  grid: number[];
  columns: number;
  fixed: boolean;
  width?: { value: number; pct: boolean };
  align: string;
  indent: number;
  rtl: boolean;
  /** Room between the cells. */
  gap: number;
  place?: El;
  style: string | undefined;
}

export type Block = Paragraph | Table;

export interface Section {
  /** `sectPr`; undefined when the document has none. */
  props: El | undefined;
  blocks: Block[];
}
