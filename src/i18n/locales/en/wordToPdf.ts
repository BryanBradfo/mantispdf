const wordToPdf = {
  seoTitle: "Word to PDF: convert .docx documents in your browser | MantisPDF by Bradfo",
  seoDescription:
    "Convert a Word document (.docx) to PDF with real text, tables, headers, footnotes, links and bookmarks. Free, private, nothing is uploaded and no Office needed.",
  heading: "Word to PDF",
  intro:
    "Turn a .docx document into a PDF, laid out page by page like in Word, with text you can select, working links and the headings as bookmarks. The document is converted on your device, never uploaded.",
  tooLarge: "{name} is over {max} MB. Word to PDF takes files up to {max} MB.",
  legacy: "{name} is an old .doc file. Open it in Word, Pages, Google Docs or LibreOffice, save it as .docx and try again.",
  encrypted: "{name} is protected with a password. Open it in Word, remove the password and try again.",
  wrongType: "{name} is not a Word document (.docx), or it is damaged.",
  tooBig: "{name} holds too much data to convert here.",
  fontsFailed: "The fonts could not be downloaded. Check your connection and try again.",
  failed: "This document could not be converted.",
  start: "Opening the document",
  layout: "Laying out page {page}",
  drawing: "Drawing page {done} of {total}",
  writing: "Writing the PDF",
  progressLabel: "Conversion progress",
  cancelled: "Conversion cancelled.",
  convert: "Convert",
  pages: { one: "{count} page", other: "{count} pages" },
  done: { one: "Conversion finished: {count} page", other: "Conversion finished: {count} pages" },
  changes: "This document has tracked changes: the PDF shows the text as if they were all accepted.",
  fonts: {
    one: "This font is not available here and was replaced with a near match, so some lines may break elsewhere: {names}.",
    other: "These fonts are not available here and were replaced with near matches, so some lines may break elsewhere: {names}.",
  },
  missing: { one: "No font here has this character, so it was left out: {chars}", other: "No font here has these characters, so they were left out: {chars}" },
  pictures: {
    one: "{count} picture could not be read and was left out.",
    other: "{count} pictures could not be read and were left out.",
  },
  shapes: {
    one: "{count} item was simplified or left out (rare chart, damaged object or unknown shape).",
    other: "{count} items were simplified or left out (rare charts, damaged objects or unknown shapes).",
  },
  previewLabel: "Preview of the pages",
  pageAlt: "Page {n}",
} as const;

export default wordToPdf;
