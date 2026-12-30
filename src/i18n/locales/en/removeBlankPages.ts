import type { Namespace } from "../../types";

export default {
  seoTitle: "Remove Blank Pages from PDF | MantisPDF by Bradfo",
  seoDescription: "Find and delete the blank pages of a PDF, scans included. You check the selection before saving. Free, private, nothing is uploaded.",
  heading: "Remove Blank Pages",
  intro: "The empty pages are found and selected for you. Check them, then download the rest.",
  rangeLabel: "Pages to remove",

  levelLabel: "What counts as blank",
  "level.strict": "Fully empty",
  "level.normal": "Standard",
  "level.scan": "Worn scan",
  "levelHelp.strict": "Only pages with nothing at all on them.",
  "levelHelp.normal": "Paper colour, dust and thin scanner shadows are ignored.",
  "levelHelp.scan": "Text showing through from the other side, spots and punch holes are ignored too. Faint writing can be taken for blank: check the selection.",
  searching: "Looking for blank pages",
  searchingProgress: "Page {done} of {total}",
  found: { one: "{count} blank page found: {pages}", other: "{count} blank pages found: {pages}" },
  none: "No blank page found.",
  check: {
    one: "{count} page is nearly empty or holds something you cannot see, and was not selected: {pages}. Check it before you remove it.",
    other: "{count} pages are nearly empty or hold something you cannot see, and were not selected: {pages}. Check them before you remove them.",
  },
  selectChecked: { one: "Select this page too", other: "Select these pages too" },
} as const satisfies Namespace;
