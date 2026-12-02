import { describe, expect, it } from "vitest";
import { convertDocument, convertPages } from "./convert";
import { pageTextFromItems, visibleSize } from "./extract";
import { pageLines } from "./layout";
import { mergeSpacingDiacritics, normalizeRun } from "./normalize";
import { escapeBlockStart, escapeInline, toMarkdown, toPlainText } from "./render";
import { isPageNumber, listMarker } from "./structure";
import type { PageText, TextPiece } from "./types";

const W = 612;
const H = 792;
/** A run of text; width from an average glyph of half an em. */
const run = (str: string, x: number, y: number, size = 11, width = str.length * size * 0.5): TextPiece => ({ str, x, y, width, size });
const page = (pieces: TextPiece[], width = W, height = H): PageText => ({ width, height, pieces });
/** Lines of body text, one run each, 14 pt apart from `y`. */
const body = (texts: string[], x = 72, y = 100, size = 11, step = 14) => texts.map((t, i) => run(t, x, y + i * step, size));
const md = (pages: PageText[]) => toMarkdown(convertPages(pages).blocks);
const texts = (p: PageText) => pageLines(p, 0).map((l) => l.text);

describe("lines and spaces", () => {
  it("puts a space where the gap exceeds a quarter em, and none where it is smaller", () => {
    const a = run("Hello", 72, 100);
    expect(texts(page([a, run("world", a.x + a.width + 4, 100)]))).toEqual(["Hello world"]);
    expect(texts(page([a, run("world", a.x + a.width + 2, 100)]))).toEqual(["Helloworld"]);
  });

  it("never doubles a space a run already has", () => {
    const a = run("Hello ", 72, 100);
    expect(texts(page([a, run("world", a.x + a.width + 5, 100)]))).toEqual(["Hello world"]);
    expect(texts(page([run("a   b", 72, 100)]))).toEqual(["a b"]);
  });

  it("groups runs by baseline (half an em), sorted left to right, and orders lines top down", () => {
    const pieces = [run("second", 72, 114), run("right", 200, 100.4), run("left", 72, 100), run("2", 100, 96, 6)];
    expect(texts(page(pieces))).toEqual(["left 2 right", "second"]);
  });

  it("drops text drawn twice a hair apart (fake bold)", () => {
    expect(texts(page([run("Bold", 72, 100), run("Bold", 72.3, 100)]))).toEqual(["Bold"]);
  });
});

describe("normalisation", () => {
  it("expands ligatures, drops soft hyphens and control characters, keeps NBSP as a space, composes NFC", () => {
    expect(normalizeRun("e\uFB03cient \uFB01ne \uFB02ow")).toBe("efficient fine flow");
    expect(normalizeRun("a\u00A0b\u0007c\u200B")).toBe("a bc");
    expect(normalizeRun("e\u0301t\u00E9")).toBe("\u00E9t\u00E9");
    expect(texts(page([run("hy\u00ADphen", 72, 100)]))).toEqual(["hyphen"]);
  });

  it("joins a word split by a soft hyphen at the end of a line", () => {
    expect(md([page(body(["The infor\u00AD", "mation flows on."]))])).toBe("The information flows on.\n");
  });
});

describe("spacing accents", () => {
  it("puts a TeX spacing accent on the letter after it", () => {
    expect(mergeSpacingDiacritics("Marek \u02C7Suppa, Endr\u00B4edy, M\u00A8uller, h\u02C6otel, Espa\u02DCna, voil`a")).toBe(
      "Marek \u0160uppa, Endr\u00E9dy, M\u00FCller, h\u00F4tel, Espa\u00F1a, voil\u00E0",
    );
    expect(texts(page([run("Th", 72, 100), run("\u00B4", 82.5, 100, 11, 3), run("erien", 83, 100)]))).toEqual(["Th\u00E9rien"]);
  });

  it("leaves accents with no precomposed letter, and backticks that open code", () => {
    expect(mergeSpacingDiacritics("don\u00B4t")).toBe("don\u00B4t");
    expect(mergeSpacingDiacritics("call `apply` now")).toBe("call `apply` now");
  });
});

describe("space-only runs", () => {
  it("keep the space they stand for between two words at a font change", () => {
    const pieces = [run("for", 72, 100, 10, 12), run(" ", 84, 100, 10, 1.7), run("any", 85.7, 100, 10, 15)];
    expect(texts(page(pieces))).toEqual(["for any"]);
    expect(texts(page([pieces[0], pieces[2]]))).toEqual(["forany"]);
  });

  it("do not split a superscript from its number", () => {
    const pieces = [run("43", 72, 100, 10, 10), run(" ", 82, 100, 10, 1.7), run("rd", 82.5, 97, 7, 6)];
    expect(texts(page(pieces))).toEqual(["43rd"]);
  });
});

describe("margin line numbers", () => {
  it("drops a column of numbers down the edge of a review copy", () => {
    const pieces = Array.from({ length: 8 }, (_, i) => [run(String(i).padStart(3, "0"), 20, 100 + i * 14, 8, 13), run(`Body line ${i} of the paper.`, 108, 100 + i * 14)]).flat();
    expect(texts(page(pieces))).toEqual(Array.from({ length: 8 }, (_, i) => `Body line ${i} of the paper.`));
  });

  it("keeps numbers that are content (a few rows, or in the body)", () => {
    const table = [run("12", 20, 100, 11, 11), run("Apples", 108, 100), run("7", 20, 114, 11, 6), run("Pears", 108, 114)];
    expect(texts(page(table))).toEqual(["12 Apples", "7 Pears"]);
  });
});

describe("two columns", () => {
  const left = body(["Left one starts here and", "left two goes on and", "left three ends."], 50, 200);
  const right = body(["Right one starts here and", "right two goes on and", "right three ends."], 330, 200);
  for (const p of [...left, ...right]) p.width = 230;

  it("reads the left column, then the right one; a full-width title keeps its place", () => {
    const title = run("A title across both columns of the page", 50, 150, 11);
    title.width = 500;
    const footer = run("A closing line spanning both columns as well", 50, 400, 11);
    footer.width = 500;
    const lines = pageLines(page([title, ...right, ...left, footer]), 0);
    expect(lines.map((l) => l.text)).toEqual([
      "A title across both columns of the page",
      "Left one starts here and",
      "left two goes on and",
      "left three ends.",
      "Right one starts here and",
      "right two goes on and",
      "right three ends.",
      "A closing line spanning both columns as well",
    ]);
    expect(lines.map((l) => l.column)).toEqual(["full", "left", "left", "left", "right", "right", "right", "full"]);
  });

  it("finds the gutter even when a centred page number and a running header cross it", () => {
    const pieces: TextPiece[] = [];
    for (let i = 0; i < 20; i++) {
      pieces.push({ ...run(`Left line ${i} of text`, 55.4, 100 + i * 12, 10), width: 235.7 });
      pieces.push({ ...run(`Right line ${i} of text`, 307.4, 100 + i * 12, 10), width: 234 });
    }
    const header = { ...run("Running header centred over the page", 200, 40, 9), width: 210 };
    const number = { ...run("3", 295.9, 740, 10), width: 5 };
    const lines = pageLines(page([...pieces, header, number]), 0);
    const body = lines.filter((l) => !l.zone);
    expect(body.slice(0, 2).map((l) => l.text)).toEqual(["Left line 0 of text", "Left line 1 of text"]);
    expect(body[20].text).toBe("Right line 0 of text");
    expect(body.every((l, i) => l.column === (i < 20 ? "left" : "right"))).toBe(true);
  });

  it("keeps a centred line whose words sit either side of the gutter as one line, in its place", () => {
    const pieces: TextPiece[] = [];
    for (let i = 0; i < 10; i++) {
      pieces.push({ ...run(`Left line ${i} of text`, 55, 200 + i * 12, 10), width: 236 });
      pieces.push({ ...run(`Right line ${i} of text`, 307, 200 + i * 12, 10), width: 234 });
    }
    const authors = [{ ...run("Eliya Habba", 246, 150, 10), width: 53.3 }, { ...run("22", 301, 147, 7), width: 7 }, { ...run("Usman Gohar", 314.6, 150, 10), width: 60 }];
    const lines = pageLines(page([...authors, ...pieces]), 0);
    expect(lines[0]).toMatchObject({ text: "Eliya Habba22 Usman Gohar", column: "full" });
    expect(lines[1]).toMatchObject({ text: "Left line 0 of text", column: "left" });
  });

  it("lays out a dense page with many full-width lines fast (bands found once per line)", () => {
    const pieces: TextPiece[] = [];
    for (let i = 0; i < 400; i++) {
      const y = 20 + i * 4;
      if (i % 5 < 2) pieces.push({ ...run(`full width line of text across the page ${i}`, 20, y, 3.5), width: 560 });
      else pieces.push({ ...run(`left ${i}`, 20, y, 3.5), width: 250 }, { ...run(`right ${i}`, 320, y, 3.5), width: 250 });
    }
    const dense = page(pieces, 612, 20 + 400 * 4 + 40);
    const t0 = performance.now();
    const lines = pageLines(dense, 0);
    const ms = performance.now() - t0;
    expect(lines.filter((l) => l.column !== "full").length).toBe(480);
    expect(ms).toBeLessThan(100);
  });

  it("keeps a one-column page in line order (no gutter)", () => {
    const lines = body(["One column of text that runs across the page", "and more text that also runs across it"]);
    for (const p of lines) p.width = 460;
    expect(pageLines(page(lines), 0).every((l) => l.column === "full")).toBe(true);
  });

  it("does not split for a single line on the right (a date, a stray label)", () => {
    const pieces = [...body(["Short left line", "Another short one", "And a third one"]), run("12 May", 450, 100)];
    expect(pageLines(page(pieces), 0).every((l) => l.column === "full")).toBe(true);
  });

  it("needs a gutter at least 2 % of the page wide", () => {
    const l = body(["aaa", "bbb", "ccc"], 50, 200).map((p) => ({ ...p, width: 250 }));
    const r = body(["ddd", "eee", "fff"], 305, 200).map((p) => ({ ...p, width: 250 }));
    expect(pageLines(page([...l, ...r]), 0).map((x) => x.column)).toEqual(["full", "full", "full"]);
  });

  it("flows a paragraph from the left column into the right one", () => {
    const l = body(["The paragraph starts in the left", "column and goes on in the"], 50, 200).map((p) => ({ ...p, width: 230 }));
    const r = body(["right column without a break.", "Then it ends here."], 330, 200).map((p) => ({ ...p, width: 230 }));
    r[1].width = 100;
    l.push({ ...run("x", 50, 228), width: 230, str: "third line on the left that is full" });
    expect(md([page([...l, ...r])])).toBe(
      "The paragraph starts in the left column and goes on in the third line on the left that is full right column without a break. Then it ends here.\n",
    );
  });
});

describe("headers, footers and page numbers", () => {
  const doc = (n: number, header = (_: number) => "Annual Report 2026", footer = (i: number) => `Page ${i + 1} of ${n}`) =>
    Array.from({ length: n }, (_, i) =>
      page([run(header(i), 72, 40, 9), ...body([`A full line of body text on page ${i + 1} and then`, "its end."], 72, 300).map((p, k) => ({ ...p, width: k ? 40 : 400 })), run(footer(i), 72, 770, 9)]),
    );

  it("drops a line repeated at the top or bottom of at least half the pages (3 or more)", () => {
    expect(md(doc(4))).toBe(
      [1, 2, 3, 4].map((n) => `A full line of body text on page ${n} and then its end.\n`).join("\n"),
    );
  });

  it("keeps a top line found on fewer than 3 pages", () => {
    const out = md(doc(2, (i) => `Chapter ${i + 1}`, () => "Body"));
    expect(out).toContain("Chapter 1");
    expect(out).toContain("Chapter 2");
  });

  it("keeps a repeated line that is not at the top or bottom", () => {
    const pages = Array.from({ length: 4 }, () => page(body(["Same line in the body.", "Another line"], 72, 300, 11, 40)));
    expect(md(pages).match(/Same line in the body\./g)).toHaveLength(4);
  });

  it("drops lone page numbers at the bottom, keeps a number in the body", () => {
    const p = page([...body(["The total of", "the year", "comes to", "this:"], 72, 300), run("3", 72, 400), run("- 7 -", 300, 770, 9)]);
    expect(md([p])).toBe("The total of the year comes to this:\n\n3\n");
  });

  it("knows the page number forms", () => {
    for (const t of ["3", "- 3 -", "Page 3", "3 / 12", "Page 3 of 12", "Page 3 sur 12", "p. 3", "iv", "xii"]) expect(isPageNumber(t), t).toBe(true);
    for (const t of ["civil", "3 apples", "Page three", "Chapter 3"]) expect(isPageNumber(t), t).toBe(false);
  });
});

describe("headings", () => {
  it("maps distinct sizes at least 1.15 x body to #, ## and ###, smaller ones folding into ###", () => {
    const pieces = [
      run("Title", 72, 60, 24),
      run("Section", 72, 100, 16),
      ...body(["Body text that is long enough to be the body size of this page."], 72, 130),
      run("Subsection", 72, 160, 14),
      run("Minor", 72, 190, 13),
      ...body(["More body text so that eleven points carries most characters."], 72, 220),
    ];
    expect(md([page(pieces)])).toBe(
      "# Title\n\n## Section\n\nBody text that is long enough to be the body size of this page.\n\n### Subsection\n\n### Minor\n\nMore body text so that eleven points carries most characters.\n",
    );
  });

  it("merges consecutive heading lines of the same size", () => {
    const pieces = [run("A long title that", 72, 60, 20), run("wraps on two lines", 72, 84, 20), ...body(["Body text, the most characters here by far."], 72, 130)];
    expect(md([page(pieces)])).toBe("# A long title that wraps on two lines\n\nBody text, the most characters here by far.\n");
  });

  it("does not invent headings: not from body size, long lines, or text without letters", () => {
    const long = "L".repeat(121);
    const pieces = [run(long, 72, 60, 14), run("42 %", 72, 90, 30), ...body(["Body text, the most characters here by far, much more than the rest."], 72, 130)];
    expect(md([page(pieces)])).not.toMatch(/^#/m);
    expect(md([page(body(["Every line the same size.", "So nothing is a heading."]))])).not.toMatch(/^#/m);
  });
});

describe("paragraphs", () => {
  it("starts a paragraph after a gap wider than 1.5 x the median line gap", () => {
    const pieces = [...body(["First paragraph line one", "line two."]), ...body(["Second paragraph", "goes on."], 72, 150)];
    expect(md([page(pieces)])).toBe("First paragraph line one line two.\n\nSecond paragraph goes on.\n");
  });

  it("starts a paragraph on a first-line indent after a line that ended early", () => {
    const lines = body(["A full line of text that reaches the right margin", "and a short end.", "Indented start of the next", "paragraph text that reaches the margin."]);
    for (const p of lines) p.width = 400;
    lines[1].width = 100;
    lines[2].x = 72 + 22;
    lines[2].width = 378;
    expect(md([page(lines)])).toBe(
      "A full line of text that reaches the right margin and a short end.\n\nIndented start of the next paragraph text that reaches the margin.\n",
    );
  });

  it("flows across pages when the sentence goes on, and breaks after a finished short last line", () => {
    const full = (texts: string[], y = 100) => body(texts, 72, y).map((p) => ({ ...p, width: 400 }));
    const p1 = page(full(["The sentence starts on one page", "and is cut at the end of it"]));
    const p2 = page(full(["right here, on the next page.", "End."]));
    p2.pieces[1].width = 40;
    const p3 = page(full(["A new paragraph on page three.", "It goes on."]));
    expect(md([p1, p2, p3])).toBe(
      "The sentence starts on one page and is cut at the end of it right here, on the next page. End.\n\nA new paragraph on page three. It goes on.\n",
    );
  });

  it("joins hyphenated words: exam- + ple = example, Jean- + Pierre keeps its hyphen", () => {
    expect(md([page(body(["A good exam-", "ple of it."]))])).toBe("A good example of it.\n");
    expect(md([page(body(["Ask Jean-", "Pierre today."]))])).toBe("Ask Jean-Pierre today.\n");
    expect(md([page(body(["A dash -", "then text."]))])).toBe("A dash - then text.\n");
  });
});

describe("indented blocks", () => {
  it("keeps an abstract indented on both sides as one paragraph", () => {
    const lines = body(["To date, there exist almost no culturally-specific evaluation", "benchmarks for large language models that cover many", "languages and cultures. In this paper, we present a"], 100, 300).map((p) => ({ ...p, width: 380 }));
    const wide = body(["Body text runs from margin to margin, wider than the abstract above it.", "More body text from margin to margin."], 72, 400).map((p) => ({ ...p, width: 460 }));
    expect(md([page([...lines, ...wide])])).toBe(
      "To date, there exist almost no culturally-specific evaluation benchmarks for large language models that cover many languages and cultures. In this paper, we present a\n\nBody text runs from margin to margin, wider than the abstract above it. More body text from margin to margin.\n",
    );
  });
});

describe("lists", () => {
  it("knows bullets and numbers", () => {
    expect(listMarker("• item")).toEqual({ ordered: false, number: 0, offset: 2 });
    expect(listMarker("•item")).toEqual({ ordered: false, number: 0, offset: 1 });
    for (const t of ["◦ a", "▪ a", "‣ a", "– a", "- a", "* a", "· a"]) expect(listMarker(t)?.ordered, t).toBe(false);
    expect(listMarker("3. item")).toMatchObject({ ordered: true, number: 3 });
    expect(listMarker("12) item")).toMatchObject({ ordered: true, number: 12 });
    expect(listMarker("b) item")).toMatchObject({ ordered: true, number: 2 });
    expect(listMarker("(c) item")).toMatchObject({ ordered: true, number: 3 });
    expect(listMarker("iv. item")).toMatchObject({ ordered: true, number: 4 });
    expect(listMarker("(ii) item")).toMatchObject({ ordered: true, number: 2 });
    for (const t of ["-5 degrees", "1.5 kg", "2020 was", "*emphasis*", "Item"]) expect(listMarker(t), t).toBeNull();
  });

  it("turns bullets into - items and numbers into numbered items, number kept", () => {
    const pieces = body(["Intro text before the list.", "• First item", "– Second item", "3. Third", "4) Fourth", "a) Lettered"]);
    expect(md([page(pieces)])).toBe("Intro text before the list.\n\n- First item\n- Second item\n3. Third\n4. Fourth\n1. Lettered\n");
  });

  it("reads a lone \"* \" line as a footnote mark, not a list; two make a list", () => {
    const note = [...body(["Body text of the page, long enough to be the body size here."]), run("* Lead authors \u22C4 Top contributors", 72, 200, 9)];
    expect(md([page(note)])).toContain("\n\n\\* Lead authors");
    expect(listMarker("*Lead authors")).toBeNull();
    expect(md([page(body(["* one", "* two"]))])).toBe("- one\n- two\n");
  });

  it("joins a continuation line indented like the item text", () => {
    const pieces = [run("•", 72, 100), run("An item whose text", 84, 100), run("wraps to a second line", 84, 114), run("• Next item", 72, 128), run("Back to normal text.", 72, 160)];
    expect(md([page(pieces)])).toBe("- An item whose text wraps to a second line\n- Next item\n\nBack to normal text.\n");
  });

  it("nests deeper markers under the item above", () => {
    const pieces = [run("1. Outer", 72, 100), run("• Inner", 90, 114), run("2. Outer again", 72, 128)];
    expect(md([page(pieces)])).toBe("1. Outer\n   - Inner\n2. Outer again\n");
    expect(toPlainText(convertPages([page(pieces)]).blocks)).toBe("1. Outer\n   - Inner\n2. Outer again\n");
  });
});

describe("escaping", () => {
  it("escapes inline Markdown characters", () => {
    expect(escapeInline("*a* _b_ `c` [d] <e> \\f")).toBe("\\*a\\* \\_b\\_ \\`c\\` \\[d\\] \\<e> \\\\f");
  });

  it("escapes a block start that would read as a heading, quote, list or fence", () => {
    expect(escapeBlockStart("# not a heading")).toBe("\\# not a heading");
    expect(escapeBlockStart("> quote")).toBe("\\> quote");
    expect(escapeBlockStart("+ plus")).toBe("\\+ plus");
    expect(escapeBlockStart("- dash")).toBe("\\- dash");
    expect(escapeBlockStart("---")).toBe("\\---");
    expect(escapeBlockStart("-5 degrees")).toBe("-5 degrees");
    expect(escapeBlockStart("+5 points")).toBe("+5 points");
    expect(escapeBlockStart("3.1 Organizing")).toBe("3.1 Organizing");
    expect(escapeBlockStart("0.7 1.0")).toBe("0.7 1.0");
    expect(escapeBlockStart("7.")).toBe("7\\.");
    expect(escapeBlockStart("~~~")).toBe("\\~~~");
    expect(escapeBlockStart("2020. A year")).toBe("2020\\. A year");
    expect(escapeBlockStart("Plain")).toBe("Plain");
  });

  it("escapes paragraphs and item text but never the real list or heading syntax", () => {
    const pieces = [run("C# and *stars*", 72, 60, 20), ...body(["# hashtag at the start of a paragraph, long enough to be body.", "- item with [link] text", "2020. Was a year"], 72, 120, 11, 30)];
    expect(md([page(pieces)])).toBe(
      "# C# and \\*stars\\*\n\n\\# hashtag at the start of a paragraph, long enough to be body.\n\n- item with \\[link\\] text\n\n2020\\. Was a year\n",
    );
  });

  it("escapes a trailing # in a heading (it would read as a closing sequence)", () => {
    const pieces = [run("Learn C #", 72, 60, 20), ...body(["Body text, the most characters here by far."], 72, 120)];
    expect(md([page(pieces)])).toBe("# Learn C \\#\n\nBody text, the most characters here by far.\n");
  });
});

describe("plain text", () => {
  it("keeps the structure without syntax or escapes", () => {
    const pieces = [run("Title *one*", 72, 60, 20), ...body(["Some body text with a_b.", "goes on."], 72, 100), ...body(["• Item"], 72, 150)];
    expect(toPlainText(convertPages([page(pieces)]).blocks)).toBe("Title *one*\n\nSome body text with a_b. goes on.\n\n- Item\n");
  });
});

describe("empty documents", () => {
  it("flags fewer than 20 characters as empty (scans)", () => {
    expect(convertPages([])).toMatchObject({ empty: true, pages: 0, words: 0, headings: 0 });
    expect(convertPages([page([]), page([])])).toMatchObject({ empty: true, pages: 2 });
    expect(convertPages([page([run("Short text", 72, 300)])]).empty).toBe(true);
    expect(convertPages([page(body(["Enough text to count as a document."]))]).empty).toBe(false);
  });

  it("counts words and headings", () => {
    const c = convertPages([page([run("Heading", 72, 60, 20), ...body(["Three words here and more of them."], 72, 100)])]);
    expect(c).toMatchObject({ words: 8, headings: 1, pages: 1, empty: false });
  });
});

describe("pdf.js items", () => {
  const item = (str: string, transform: number[], width = 50) => ({ str, transform, width, height: 12, hasEOL: false });

  it("places text in the visible space, y down from the top", () => {
    const p = pageTextFromItems([item("Hi", [12, 0, 0, 12, 72, 700]), { type: "beginMarkedContent" }], { view: [0, 0, 612, 792], rotate: 0 });
    expect(p).toEqual({ width: 612, height: 792, pieces: [{ str: "Hi", x: 72, y: 92, width: 50, size: 12 }] });
  });

  it("follows the page rotation and drops text that runs sideways once upright", () => {
    const g = { view: [0, 0, 612, 792] as [number, number, number, number], rotate: 90 };
    expect(visibleSize(g)).toEqual({ width: 792, height: 612 });
    // On a page turned 90 degrees, text drawn upward reads left to right.
    const p = pageTextFromItems([item("Up", [0, 12, -12, 0, 100, 50]), item("Side", [12, 0, 0, 12, 100, 300])], g);
    expect(p.pieces).toEqual([{ str: "Up", x: 50, y: 612 - 512, width: 50, size: 12 }]);
  });
});

describe("convertDocument", () => {
  const fakeDoc = (pages: string[][]) => ({
    numPages: pages.length,
    getPage: async (n: number) => ({
      view: [0, 0, 612, 792],
      rotate: 0,
      getTextContent: async () => ({
        items: pages[n - 1].map((s, i) => ({ str: s, transform: [11, 0, 0, 11, 72, 700 - i * 14], width: s.length * 5.5, hasEOL: false })),
      }),
    }),
  });

  it("reports progress per page and yields between pages", async () => {
    const progress: string[] = [];
    let yields = 0;
    const c = await convertDocument(fakeDoc([["Page one has some text and"], ["it goes on on page two."]]), {
      onProgress: (d, t) => progress.push(`${d}/${t}`),
      yieldToUi: async () => void yields++,
    });
    expect(progress).toEqual(["1/2", "2/2"]);
    expect(yields).toBe(2);
    expect(toMarkdown(c.blocks)).toBe("Page one has some text and it goes on on page two.\n");
  });

  it("stops between pages when aborted", async () => {
    const ctrl = new AbortController();
    const run = convertDocument(fakeDoc([["one"], ["two"], ["three"]]), {
      onProgress: (d) => d === 1 && ctrl.abort(),
      yieldToUi: async () => undefined,
      signal: ctrl.signal,
    });
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
  });
});
