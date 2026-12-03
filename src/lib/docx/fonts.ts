/**
 * What a PDF font name says about the face: a Word family to ask for, weight and slant. pdf.js does not
 * expose the font descriptor flags, so the PostScript name is all there is ("ABCDEF+Arial-BoldMT",
 * "NimbusRomNo9L-Medi", "CMBX12").
 */
export interface FontInfo {
  family: string;
  bold: boolean;
  italic: boolean;
  mono: boolean;
}

/** The serif family every Word install has (LibreOffice maps it to Liberation Serif). */
export const TIMES = "Times New Roman";

/** PDF base names (after the subset prefix) to a family every Word install has, or its usual twin. */
const FAMILIES: [RegExp, string][] = [
  [/^(Times|NimbusRom|TeXGyreTermes|LiberationSerif|Tinos|STIX|Nimbus ?Roman|TimesNewRoman)/i, TIMES],
  [/^(Helvetica|Arial|NimbusSan|LiberationSans|Arimo|TeXGyreHeros|Nimbus ?Sans)/i, "Arial"],
  [/^(Courier|NimbusMon|LiberationMono|Cousine|CMTT|SFTT|LMMono|Inconsolata|TeXGyreCursor)/i, "Courier New"],
  [/^(CMSY|CMEX|MSBM|MSAM|LMMathSymbols|Symbol)/i, "Cambria Math"],
  [/^(CM|LM|SF[A-Z]{2}\d|LatinModern|cmr)/i, TIMES],
  [/^Caladea/i, "Cambria"],
  [/^Carlito/i, "Calibri"],
  [/^Gelasio/i, "Georgia"],
  [/^(DejaVuSans|Verdana)/i, "Verdana"],
];

const BOLD = /(bold|black|heavy|semibold|demibold|-Medi$|-Demi$|^CMBX|^CMB\d|^SFBX|^LMRoman\d+-Bold|Bd$|-Hv$|-Blk$|,Bold)/i;
const ITALIC = /(italic|oblique|-Ital$|-It$|-Obl$|^CMTI|^CMMI|^CMSL|^SFTI|^SFSL|-Slanted|,Italic|-BoldIt$|-MediItal$|-ReguItal$)/i;

export function fontInfo(pdfName: string | undefined, fallbackSerif = true): FontInfo {
  const name = (pdfName ?? "").replace(/^[A-Z]{6}\+/, "");
  const base = name.split(/[-,]/)[0];
  let family = FAMILIES.find(([re]) => re.test(base))?.[1];
  if (!family) {
    // "OpenSans" -> "Open Sans", "SourceSerifPro" -> "Source Serif Pro"; nameless fonts get a default face.
    family = base ? base.replace(/(MT|PS|Std|LT)$/, "").replace(/([a-z])([A-Z])/g, "$1 $2") : fallbackSerif ? TIMES : "Arial";
  }
  return { family, bold: BOLD.test(name), italic: ITALIC.test(name), mono: family === "Courier New" };
}

/** Natural line height (ascent + descent, in em) of the families above: Word's "single" spacing. */
export function lineHeightEm(family: string): number {
  switch (family) {
    case "Calibri":
      return 1.22;
    case "Cambria":
      return 1.17;
    case "Courier New":
      return 1.13;
    case "Verdana":
      return 1.22;
    default:
      return 1.15;
  }
}
