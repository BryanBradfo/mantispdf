const powerpointToPdf = {
  seoTitle: "PowerPoint to PDF: convert .pptx slides in your browser | MantisPDF by Bradfo",
  seoDescription:
    "Convert a PowerPoint presentation (.pptx) to PDF with real text, charts, tables, links and bookmarks. Free, private, nothing is uploaded and no Office needed.",
  heading: "PowerPoint to PDF",
  intro:
    "Turn a .pptx presentation into a PDF, one page per slide, with text you can select, working links and the slide titles as bookmarks. The slides are converted on your device, never uploaded.",
  tooLarge: "{name} is over {max} MB. PowerPoint to PDF takes files up to {max} MB.",
  legacy: "{name} is an old .ppt file. Open it in PowerPoint, Keynote, Google Slides or LibreOffice, save it as .pptx and try again.",
  encrypted: "{name} is protected with a password. Open it in PowerPoint, remove the password and try again.",
  wrongType: "{name} is not a PowerPoint presentation (.pptx), or it is damaged.",
  tooBig: "{name} holds too much data to convert here.",
  noSlides: "{name} has no slide to convert.",
  onlyHidden: "Every slide of {name} is hidden.",
  fontsFailed: "The fonts could not be downloaded. Check your connection and try again.",
  failed: "This presentation could not be converted.",
  start: "Opening the presentation",
  converting: "Converting slide {done} of {total}",
  writing: "Writing the PDF",
  progressLabel: "Conversion progress",
  cancelled: "Conversion cancelled.",
  convert: "Convert",
  convertHidden: "Convert hidden slides",
  slides: { one: "{count} slide", other: "{count} slides" },
  done: { one: "Conversion finished: {count} slide", other: "Conversion finished: {count} slides" },
  hidden: { one: "{count} hidden slide was left out.", other: "{count} hidden slides were left out." },
  addHidden: { one: "Add it", other: "Add them" },
  unreadable: { one: "{count} slide is damaged: a blank page keeps its place.", other: "{count} slides are damaged: blank pages keep their place." },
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
  previewLabel: "Preview of the slides",
  slideAlt: "Slide {n}",
} as const;

export default powerpointToPdf;
