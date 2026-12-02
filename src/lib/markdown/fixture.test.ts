// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PdfLike } from "../compare/extract";
import { convertDocument } from "./convert";
import { toMarkdown, toPlainText } from "./render";

const ROOT = resolve(__dirname, "../../..");

/** The whole pipeline on the e2e fixture, through the real pdf.js text extraction. */
describe("markdown-sample.pdf (scripts/make-markdown-fixture.py)", () => {
  it("comes out with its headings, lists, joined paragraphs and column order, without header or page numbers", async () => {
    const data = new Uint8Array(readFileSync(resolve(ROOT, "e2e/fixtures/markdown-sample.pdf")));
    const doc = await pdfjs.getDocument({ data, isEvalSupported: false, standardFontDataUrl: `${resolve(ROOT, "node_modules/pdfjs-dist/standard_fonts")}/` }).promise;
    try {
      const c = await convertDocument(doc as unknown as PdfLike);
      expect(toMarkdown(c.blocks)).toBe(
        [
          "# Markdown Sample",
          "## Introduction",
          "This sample document checks how a PDF becomes Markdown. Each line of this paragraph is set as a separate line of text, and the tool should convert them into one paragraph, with the hyphenated word put back together and no line breaks left inside the paragraph.",
          "### Lists",
          "- First bullet item\n- Second bullet item\n1. First numbered step\n2. Second numbered step",
          "### Page break",
          "This paragraph starts on the first page, and its last sentence goes on over the page break, so that the text at the top of the following page must join the same paragraph without any blank line in between.",
          "## Details",
          "The second page has a short paragraph of its own.",
          "## Two columns",
          "Left column text is read first, from the top of the column down to its very last line, and only then does the reader move on to the right column, which carries on with the same paragraph and ends the sample at the bottom of this third and final page.",
        ].join("\n\n") + "\n",
      );
      expect(toPlainText(c.blocks)).toMatch(/^Markdown Sample\n\nIntroduction\n\nThis sample/);
      expect(c).toMatchObject({ pages: 3, headings: 6, empty: false });
    } finally {
      await doc.destroy();
    }
  });
});
