import type { Block } from "./types";

/** Characters that mean something anywhere in a Markdown line. */
export function escapeInline(text: string): string {
  return text.replace(/[\\`*_[\]<]/g, "\\$&");
}

/**
 * Text that starts a block but is not a heading or a list: a leading `#`, `>`, `~` (fence), `+ ` or
 * `- ` (or a rule `---`), or `1. ` / `1) ` gets a backslash so it stays text. Run after `escapeInline`.
 */
export function escapeBlockStart(text: string): string {
  // CommonMark: "+" and "-" make a list only before a space or the line end ("---" is a rule); "1." and
  // "1)" too, so "3.1 Organizing" and "0.7 1.0" stay as they are.
  if (/^([#>~]|[+-](\s|$)|-{2,})/.test(text)) return `\\${text}`;
  return text.replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2");
}

/** A heading's text: inline escapes, and a trailing ` #` that would read as a closing sequence. */
function escapeHeading(text: string): string {
  return escapeInline(text).replace(/(\s)(#+)$/, "$1\\$2");
}

/** Indentation of each list item: the width of its parents' markers ("- " = 2, "12. " = 4). */
function itemIndents(blocks: Block[]): Map<Block, number> {
  const out = new Map<Block, number>();
  let widths: number[] = [];
  for (const b of blocks) {
    if (b.kind !== "item") {
      widths = [];
      continue;
    }
    widths = widths.slice(0, b.depth);
    while (widths.length < b.depth) widths.push(2);
    out.set(b, widths.reduce((s, w) => s + w, 0));
    widths.push(b.ordered ? `${b.number}. `.length : 2);
  }
  return out;
}

function join(blocks: Block[], render: (b: Block) => string): string {
  let out = "";
  blocks.forEach((b, i) => {
    if (i > 0) out += b.kind === "item" && blocks[i - 1].kind === "item" ? "\n" : "\n\n";
    out += render(b);
  });
  return out ? `${out}\n` : "";
}

export function toMarkdown(blocks: Block[]): string {
  const indents = itemIndents(blocks);
  return join(blocks, (b) => {
    if (b.kind === "heading") return `${"#".repeat(b.level)} ${escapeHeading(b.text)}`;
    const text = escapeBlockStart(escapeInline(b.text));
    if (b.kind === "paragraph") return text;
    return `${" ".repeat(indents.get(b) ?? 0)}${b.ordered ? `${b.number}.` : "-"} ${text}`;
  });
}

/** The same structure without syntax: headings as their text, "- " and "1. " items, blank lines between blocks. */
export function toPlainText(blocks: Block[]): string {
  const indents = itemIndents(blocks);
  return join(blocks, (b) => {
    if (b.kind !== "item") return b.text;
    return `${" ".repeat(indents.get(b) ?? 0)}${b.ordered ? `${b.number}.` : "-"} ${b.text}`;
  });
}
