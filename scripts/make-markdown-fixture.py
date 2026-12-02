#!/usr/bin/env python3
"""Regenerate the PDF to Markdown e2e fixture in e2e/fixtures/ (needs pypdf).

    python3 scripts/make-markdown-fixture.py

Output (deterministic): markdown-sample.pdf, 3 pages (US Letter), Helvetica:
  - a running header ("MantisPDF Sample Report") and "Page n of 3" footers on every page
  - a 24 pt title, 16 pt and 13 pt headings over 11 pt body text
  - a paragraph with a word hyphenated at a line end ("con-" / "version")
  - a bullet list and a numbered list
  - a paragraph that runs over the page break from page 1 to page 2
  - page 3: a heading, then two columns of text (left column to be read first)
"""
from pathlib import Path

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

OUT = Path(__file__).resolve().parent.parent / "e2e" / "fixtures"
PAGES = 3


def esc(s: str) -> bytes:
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)").encode("cp1252")


def font(w: PdfWriter, base: str):
    return w._add_object(DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject(base),
        NameObject("/Encoding"): NameObject("/WinAnsiEncoding"),
    }))


class Page:
    def __init__(self, n: int):
        self.n = n
        self.ops: list[bytes] = []
        self.text(72, 760, "MantisPDF Sample Report", size=9)
        self.text(470, 40, f"Page {n} of {PAGES}", size=9)

    def text(self, x: float, y: float, s: str, size: float = 11, bold: bool = False):
        f = "/F2" if bold else "/F1"
        self.ops.append(b"BT " + f"{f} {size} Tf {x} {y} Td (".encode() + esc(s) + b") Tj ET")

    def body(self, x: float, y: float, lines: list[str], leading: float = 14) -> float:
        for i, line in enumerate(lines):
            self.text(x, y - i * leading, line)
        return y - len(lines) * leading


def add(w: PdfWriter, fonts, page: Page):
    p = w.add_blank_page(width=612, height=792)
    stream = DecodedStreamObject()
    stream.set_data(b"\n".join(page.ops))
    p[NameObject("/Contents")] = w._add_object(stream)
    p[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({NameObject("/F1"): fonts[0], NameObject("/F2"): fonts[1]}),
    })


def main():
    w = PdfWriter()
    fonts = (font(w, "/Helvetica"), font(w, "/Helvetica-Bold"))

    p1 = Page(1)
    p1.text(72, 690, "Markdown Sample", size=24, bold=True)
    p1.text(72, 650, "Introduction", size=16, bold=True)
    y = p1.body(72, 620, [
        "This sample document checks how a PDF becomes Markdown. Each line of",
        "this paragraph is set as a separate line of text, and the tool should con-",
        "vert them into one paragraph, with the hyphenated word put back together",
        "and no line breaks left inside the paragraph.",
    ])
    p1.text(72, y - 14, "Lists", size=13, bold=True)
    y = p1.body(72, y - 40, ["•  First bullet item", "•  Second bullet item"])
    y = p1.body(72, y - 8, ["1.  First numbered step", "2.  Second numbered step"])
    p1.text(72, y - 14, "Page break", size=13, bold=True)
    p1.body(72, y - 40, [
        "This paragraph starts on the first page, and its last sentence goes on",
        "over the page break, so that the text at the top of the following",
    ])
    add(w, fonts, p1)

    p2 = Page(2)
    y = p2.body(72, 700, ["page must join the same paragraph without any blank line in between."])
    p2.text(72, y - 18, "Details", size=16, bold=True)
    p2.body(72, y - 46, ["The second page has a short paragraph of its own."])
    add(w, fonts, p2)

    p3 = Page(3)
    p3.text(72, 690, "Two columns", size=16, bold=True)
    p3.body(72, 660, [
        "Left column text is read first,",
        "from the top of the column down",
        "to its very last line, and only",
        "then does the reader move on to",
    ])
    p3.body(330, 660, [
        "the right column, which carries",
        "on with the same paragraph and",
        "ends the sample at the bottom",
        "of this third and final page.",
    ])
    add(w, fonts, p3)

    w.add_metadata({"/Producer": "mantispdf fixtures"})
    path = OUT / "markdown-sample.pdf"
    w.write(str(path))
    print(f"wrote {path}")


main()
