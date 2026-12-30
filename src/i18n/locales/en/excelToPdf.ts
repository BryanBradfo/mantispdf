const excelToPdf = {
  seoTitle: "Excel to PDF: convert .xlsx in your browser | MantisPDF by Bradfo",
  seoDescription:
    "Convert an Excel workbook (.xlsx) to PDF: wide tables fitted to the page, charts, colours, print areas and links. Free, private, nothing is uploaded.",
  heading: "Excel to PDF",
  intro:
    "Turn an .xlsx workbook into a PDF ready to send or print: every sheet, its charts and colours, with wide tables fitted to the width of the page. The workbook is converted on your device, never uploaded.",
  tooLarge: "{name} is over {max} MB. Excel to PDF takes files up to {max} MB.",
  legacy: "{name} is an old .xls file. Open it in Excel, Numbers, Google Sheets or LibreOffice, save it as .xlsx and try again.",
  encrypted: "{name} is protected with a password. Open it in Excel, remove the password and try again.",
  wrongType: "{name} is not an Excel workbook (.xlsx), or it is damaged.",
  tooBig: "{name} would make more than 5,000 pages, or holds too much data to convert here. Set a print area in it, or delete the rows you do not need, and try again.",
  empty: "{name} has nothing to print: its sheets are empty.",
  onlyHidden: "Every sheet of {name} is hidden. Show the ones you want in the PDF, save the file and try again.",
  fontsFailed: "The fonts could not be downloaded. Check your connection and try again.",
  failed: "This workbook could not be converted.",
  start: "Opening the workbook",
  layout: "Laying out sheet {sheet}",
  drawing: "Drawing page {done} of {total}",
  writing: "Writing the PDF",
  progressLabel: "Conversion progress",
  cancelled: "Conversion cancelled.",
  convert: "Convert",
  pages: { one: "{count} page", other: "{count} pages" },
  done: { one: "Conversion finished: {count} page", other: "Conversion finished: {count} pages" },
  shrunk: {
    one: "{count} sheet was too wide for the page and was made smaller.",
    other: "{count} sheets were too wide for the page and were made smaller.",
  },
  actualSize: "Keep the actual size",
  split: { one: "The columns of {count} sheet go on over several pages.", other: "The columns of {count} sheets go on over several pages." },
  fitWidth: "Fit to the page width",
  hidden: { one: "{count} hidden sheet was left out.", other: "{count} hidden sheets were left out." },
  damaged: { one: "{count} sheet is damaged: some of it may be missing.", other: "{count} sheets are damaged: some of them may be missing." },
  uncalculated: {
    one: "{count} formula has no saved result, so its cell is empty. Open the workbook in Excel, save it and try again.",
    other: "{count} formulas have no saved result, so their cells are empty. Open the workbook in Excel, save it and try again.",
  },
  narrow: {
    one: "{count} number does not fit in its column and shows as ###, as in Excel. Widen the column in the workbook to see it.",
    other: "{count} numbers do not fit in their columns and show as ###, as in Excel. Widen the columns in the workbook to see them.",
  },
  rules: {
    one: "{count} conditional formatting rule could not be fully worked out here (rare formula or too many cells): some of its colours may be missing.",
    other: "{count} conditional formatting rules could not be fully worked out here (rare formulas or too many cells): some of their colours may be missing.",
  },
  fonts: {
    one: "This font is not available here and was replaced with a near match: {names}.",
    other: "These fonts are not available here and were replaced with near matches: {names}.",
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

export default excelToPdf;
