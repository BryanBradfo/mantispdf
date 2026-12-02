import type { Namespace } from "../../types";

export default {
  seoTitle: "PDF to Markdown: Convert PDF to Markdown or Text | MantisPDF by Bradfo",
  seoDescription:
    "Convert a PDF to clean Markdown or plain text with its headings, lists and paragraphs, ready to paste into an AI assistant. Free, private, nothing is uploaded.",
  heading: "PDF to Markdown",
  intro:
    "Turn the text of a PDF into clean Markdown or plain text, with its headings, lists and paragraphs, ready to paste into an AI assistant or a notes app. The PDF is read on your device, never uploaded.",
  tooLarge: "{name} is larger than {max} MB. PDF to Markdown handles files up to {max} MB.",
  tooManyPages: "{name} has {count} pages. PDF to Markdown handles at most {max} pages.",
  reading: "Reading page {done} of {total}",
  readingStart: "Reading the text",
  progressLabel: "Conversion progress",
  cancelled: "Conversion cancelled.",
  convert: "Convert",
  noText:
    "No text came out of this PDF: its pages are probably scanned images. Run <link>OCR PDF</link> first, then convert the searchable PDF.",
  formatLabel: "Format",
  markdown: "Markdown",
  plainText: "Plain text",
  previewLabel: "Converted text",
  truncated: "The preview shows the first {count} characters. Copy and download hold the whole text.",
  copy: "Copy",
  copied: "Copied",
  copyFailed: "The text could not be copied here. Download the file instead.",
  downloadMd: "Download .md",
  downloadTxt: "Download .txt",
  statPages: { one: "{count} page", other: "{count} pages" },
  statWords: { one: "{count} word", other: "{count} words" },
  statHeadings: { one: "{count} heading", other: "{count} headings" },
  done: "Converted: {pages}, {words}, {headings}",
} as const satisfies Namespace;
