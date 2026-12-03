import type { Namespace } from "../../types";

export default {
  seoTitle: "PDF to Word: Convert PDF to an Editable .docx | MantisPDF by Bradfo",
  seoDescription:
    "Convert a PDF to an editable Word document (.docx) with its headings, lists, tables, images and links. Free, private, nothing is uploaded.",
  heading: "PDF to Word",
  intro:
    "Turn a PDF into an editable .docx document with its headings, paragraphs, lists, tables, images and links. It opens in Word, LibreOffice and Google Docs. The PDF is converted on your device, never uploaded.",
  tooLarge: "{name} is larger than {max} MB. PDF to Word handles files up to {max} MB.",
  tooManyPages: "{name} has {count} pages. PDF to Word handles at most {max} pages.",
  reading: "Reading page {done} of {total}",
  readingStart: "Reading the pages",
  writing: "Writing the document",
  progressLabel: "Conversion progress",
  cancelled: "Conversion cancelled.",
  convert: "Convert",
  noText:
    "No text came out of this PDF: its pages are probably scanned images. Run <link>OCR PDF</link> first, then convert the searchable PDF.",
  options: "Options",
  pageBreaks: "Keep page breaks",
  pageBreaksHint: "Start a new page where the PDF does. Off, the text flows from page to page.",
  images: "Include images",
  imagesHint: "Pictures, charts and diagrams.",
  tables: "Detect tables",
  tablesHint: "Tables drawn with lines become editable tables. Off, their text becomes paragraphs.",
  opensIn: "A .docx file: it opens in Word, LibreOffice and Google Docs.",
  download: "Download .docx",
  statPages: { one: "{count} page", other: "{count} pages" },
  statParagraphs: { one: "{count} paragraph", other: "{count} paragraphs" },
  statTables: { one: "{count} table", other: "{count} tables" },
  statImages: { one: "{count} image", other: "{count} images" },
  done: "Converted: {pages}, {paragraphs}, {tables}, {images}",
} as const satisfies Namespace;
