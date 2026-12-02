const LIGATURES: Record<string, string> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "st",
  "\uFB06": "st",
};

/** Spaces of every width (NBSP, en/em/thin/narrow spaces, ideographic) and tabs or breaks inside a run. */
const SPACES = /[\t\n\r\u000B\u000C\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/g;
/** C0 and C1 control characters, zero-width characters and the BOM. */
const CONTROLS = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u200B-\u200D\u2060\uFEFF]/g;

/** A soft hyphen at the end of a run (the producer's hyphenation point). */
export const SOFT_HYPHEN = "\u00AD";

/**
 * Text of one pdf.js run, cleaned: NFC, ligatures expanded, spaces of any kind become a plain space,
 * control and zero-width characters dropped. Soft hyphens are kept here (a trailing one tells the line
 * builder that the word goes on); `stripSoftHyphens` removes them once the line is known.
 */
export function normalizeRun(str: string): string {
  return str
    .replace(/[\uFB00-\uFB06]/g, (c) => LIGATURES[c] ?? c)
    .replace(SPACES, " ")
    .replace(CONTROLS, "")
    .normalize("NFC");
}

export function stripSoftHyphens(text: string): string {
  return text.split(SOFT_HYPHEN).join("");
}

/** Spacing accents (as TeX fonts draw them, before the letter) and their combining forms. */
const SPACING_ACCENTS: Record<string, string> = {
  "\u00B4": "\u0301", // acute
  "\u02C6": "\u0302", // circumflex
  "\u02DC": "\u0303", // tilde
  "\u00AF": "\u0304", // macron
  "\u02D8": "\u0306", // breve
  "\u02D9": "\u0307", // dot above
  "\u00A8": "\u0308", // diaeresis
  "\u02DA": "\u030A", // ring above
  "\u02DD": "\u030B", // double acute
  "\u02C7": "\u030C", // caron
  "\u00B8": "\u0327", // cedilla
  "\u02DB": "\u0328", // ogonek
};

/**
 * A spacing accent right before a letter becomes that letter with the accent (caron + C = Č,
 * acute + e = é, diaeresis + u = ü, circumflex + o = ô, tilde + n = ñ), only where such a precomposed
 * letter exists. A grave written as a backtick (`a = à) only inside a word, after a letter: a backtick
 * after a space or at the start opens code ("`apply`") and stays.
 */
export function mergeSpacingDiacritics(text: string): string {
  if (!/[\u00B4\u02C6\u02DC\u00AF\u02D8\u02D9\u00A8\u02DA\u02DD\u02C7\u00B8\u02DB`]/.test(text)) return text;
  return text
    .replace(/([\u00B4\u02C6\u02DC\u00AF\u02D8\u02D9\u00A8\u02DA\u02DD\u02C7\u00B8\u02DB])(\p{L})/gu, (pair: string, accent: string, letter: string) => {
      // Only where a precomposed letter exists: "don´t" is an apostrophe, not a t with an acute.
      const merged = (letter + SPACING_ACCENTS[accent]).normalize("NFC");
      return [...merged].length === 1 ? merged : pair;
    })
    .replace(/(?<=\p{L})`([aeiouAEIOU])/gu, (_, letter: string) => `${letter}\u0300`)
    .normalize("NFC");
}
