import type { FontEntry, FontManifest } from "../fonts/manifest";
import { fontCovers } from "../fonts/manifest";
import type { Writer } from "./canvas";

/** A shipped family standing in for a presentation's font. */
interface Match {
  family: string;
  /** Horizontal stretch that brings its widths close to the original's. */
  stretch: number;
  /** The family has the very widths of the original (lines break as they did). */
  exact: boolean;
  bold?: boolean;
}

/** Room the original fonts keep above and below the baseline, in em, where the stand-in's differs. */
const LINE_BOX: Record<string, readonly [number, number]> = {
  arial: [0.921, 0.228], calibri: [0.952, 0.269], "times new roman": [0.912, 0.237], cambria: [0.95, 0.222], georgia: [0.917, 0.219], "courier new": [0.833, 0.3], consolas: [0.743, 0.257], verdana: [1.005, 0.21], tahoma: [1, 0.207],
  "segoe ui": [1.079, 0.251], "trebuchet ms": [0.939, 0.222], "century gothic": [1.006, 0.22], garamond: [0.862, 0.263], "palatino linotype": [1.05, 0.283], "gill sans mt": [0.918, 0.231], aptos: [0.939, 0.282], "aptos narrow": [0.939, 0.282],
};

const FAMILY_BOX: Record<string, string> = { Carlito: "calibri", Arimo: "arial", Tinos: "times new roman", Caladea: "cambria", Gelasio: "georgia" };

const exact = (family: string): Match => ({ family, stretch: 1, exact: true });
const near = (family: string, stretch = 1, bold = false): Match => ({ family, stretch, exact: false, ...(bold ? { bold } : {}) });

const SANS = "Arimo";
const SERIF = "Tinos";
const MONO = "Noto Sans Mono";

const FONTS: Record<string, Match> = {
  calibri: exact("Carlito"), carlito: exact("Carlito"), "calibri light": near("Carlito"),
  arial: exact(SANS), arimo: exact(SANS), helvetica: exact(SANS), "liberation sans": exact(SANS),
  "helvetica neue": near(SANS), "arial narrow": near(SANS, 0.82), "arial black": near(SANS, 1.16, true),
  "times new roman": exact(SERIF), times: exact(SERIF), tinos: exact(SERIF), "liberation serif": exact(SERIF),
  cambria: exact("Caladea"), caladea: exact("Caladea"), "cambria math": near("Caladea"), "stix two math": exact("STIX Two Math"), georgia: exact("Gelasio"), gelasio: exact("Gelasio"),
  "courier new": exact(MONO), courier: exact(MONO), "noto sans mono": exact(MONO), consolas: near(MONO, 0.916), "lucida console": exact(MONO), menlo: exact(MONO), monaco: exact(MONO),
  "noto sans": exact("Noto Sans"), "noto serif": exact("Noto Serif"), "open sans": near("Noto Sans", 0.99), "segoe ui": near("Noto Sans", 0.94),
  "segoe ui light": near("Noto Sans", 0.92), "segoe ui semibold": near("Noto Sans", 0.96, true), "segoe ui semilight": near("Noto Sans", 0.93),
  aptos: near(SANS, 1), "aptos narrow": near(SANS, 0.88), "aptos display": near(SANS, 0.96), "aptos light": near(SANS, 0.97), tahoma: near("Noto Sans", 0.93), verdana: near("Noto Sans", 1.08),
  "lucida sans unicode": near("Noto Sans", 0.99), "lucida sans": near("Noto Sans", 0.99), "lucida grande": near("Noto Sans", 0.99), "trebuchet ms": near("Noto Sans", 0.93), corbel: near("Carlito", 1.02), candara: near("Carlito", 1.03), constantia: near("Gelasio", 0.98),
  "century gothic": near(SANS, 1.07), "gill sans mt": near("Carlito", 1.02), "gill sans": near("Carlito", 1.02), "franklin gothic book": near(SANS, 0.95), "franklin gothic medium": near(SANS, 0.97),
  "tw cen mt": near("Carlito", 0.97), roboto: near(SANS, 0.99), lato: near("Carlito", 1.07), montserrat: near("Noto Sans", 1.08), poppins: near("Noto Sans", 1.08),
  inter: near("Noto Sans", 1.01), raleway: near(SANS, 1.03), "source sans pro": near("Carlito", 1.02), "myriad pro": near("Carlito", 1.03), "century schoolbook": near(SERIF, 1.1), "book antiqua": near(SERIF, 1.08),
  "palatino linotype": near(SERIF, 1.08), palatino: near(SERIF, 1.08), garamond: near(SERIF, 0.92), "bookman old style": near("Gelasio", 1.08), rockwell: near("Gelasio"),
};

function match(name: string): Match {
  const key = name.toLowerCase().trim();
  if (Object.prototype.hasOwnProperty.call(FONTS, key)) return FONTS[key];
  const heavy = /\b(bold|black|heavy|semibold|extrabold)\b/.test(key);
  const plain = key.replace(/\s+(light|thin|medium|book|semibold|demi|bold|black|heavy|regular|extrabold|extralight|semilight|display|text|variable|pro|mt|ms|lt|std)\b/g, "").trim();
  if (plain !== key && Object.prototype.hasOwnProperty.call(FONTS, plain)) return { ...FONTS[plain], exact: false, ...(heavy ? { bold: true } : {}) };
  if (/\b(mono|code|console|typewriter)\b|mono$|courier/.test(key)) return near(MONO, 1, heavy);
  if (/serif|roman|garamond|baskerville|bodoni|didot|merriweather|playfair|slab|minion|caslon|lora|book/.test(key) && !/sans/.test(key)) return near(SERIF, 1, heavy);
  return near(SANS, 1, heavy);
}

/** East Asian fonts are matched by their characters, so their absence is not worth a notice. */
const isEastAsian = (name: string) => /[^\x00-\x7F]|gothic ui|mincho|gothic$|yahei|simsun|simhei|malgun|batang|gulim|jhenghei|mingliu|dengxian|meiryo|pingfang|hiragino|noto sans (cjk|sc|tc|jp|kr)/i.test(name) && !/century gothic|franklin gothic/i.test(name);

const WINGDINGS: Record<number, string> = {
  0x28: "☎", 0x2a: "✉", 0x46: "☞", 0x4a: "☺", 0x4c: "☹", 0x6c: "●", 0x6d: "○", 0x6e: "■", 0x6f: "□", 0x70: "□", 0x71: "□", 0x72: "□", 0x73: "◆", 0x74: "◆", 0x75: "◆", 0x76: "❖", 0x77: "◆",
  0x9e: "·", 0x9f: "•", 0xa0: "▪", 0xa1: "○", 0xa4: "●", 0xa7: "▪", 0xa8: "□", 0xab: "★", 0xb2: "◇", 0xd8: "➢", 0xdf: "←", 0xe0: "→", 0xe1: "↑", 0xe2: "↓", 0xe8: "➔", 0xef: "⇐", 0xf0: "⇒", 0xf1: "⇑",
  0xf2: "⇓", 0xf3: "⇔", 0xfb: "✗", 0xfc: "✓", 0xfd: "☒", 0xfe: "☑",
};
const WINGDINGS2: Record<number, string> = { 0x4f: "✗", 0x50: "✓", 0x51: "☒", 0x52: "☑", 0x95: "●", 0x96: "●", 0x97: "●", 0x98: "●", 0xa1: "▪", 0xa2: "■", 0xa3: "□" };
const WINGDINGS3: Record<number, string> = { 0x22: "→", 0x66: "→", 0x67: "↑", 0x68: "↓", 0x75: "►", 0x70: "▲", 0x71: "▼", 0x74: "◄", 0x7d: "►", 0x84: "►", 0x86: "►" };
const WEBDINGS: Record<number, string> = { 0x33: "◄", 0x34: "►", 0x35: "▲", 0x36: "▼", 0x3d: "■", 0x61: "✓", 0x63: "□", 0x67: "■", 0x6e: "●", 0x72: "✗" };
const SYMBOL_LOWER = "αβχδεφγηιϕκλμνοπθρστυϖωξψζ";
const SYMBOL_UPPER = "ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ";
const SYMBOL: Record<number, string> = {
  0xa2: "′", 0xa3: "≤", 0xa4: "/", 0xa5: "∞", 0xa7: "♣", 0xa8: "♦", 0xa9: "♥", 0xaa: "♠", 0xab: "↔", 0xac: "←", 0xad: "↑", 0xae: "→", 0xaf: "↓", 0xb0: "°", 0xb1: "±", 0xb2: "″", 0xb3: "≥", 0xb4: "×",
  0xb5: "∝", 0xb6: "∂", 0xb7: "•", 0xb8: "÷", 0xb9: "≠", 0xba: "≡", 0xbb: "≈", 0xbc: "…", 0xc5: "⊕", 0xc6: "∅", 0xc7: "∩", 0xc8: "∪", 0xcc: "⊂", 0xce: "∈", 0xd1: "∇", 0xd5: "∏", 0xd6: "√", 0xd7: "·", 0xdb: "⇔", 0xdc: "⇐", 0xde: "⇒", 0xe5: "∑", 0xf2: "∫",
};

/** Text typed in a symbol font, as the characters it shows; null for an ordinary font. */
export function fromSymbolFont(text: string, font: string): string | null {
  const key = font.toLowerCase().trim();
  const table = key === "wingdings" ? WINGDINGS : key === "wingdings 2" ? WINGDINGS2 : key === "wingdings 3" ? WINGDINGS3 : key === "symbol" ? SYMBOL : key === "webdings" ? WEBDINGS : null;
  if (!table) return null;
  return Array.from(text, (ch) => {
    const cp = ch.codePointAt(0)!;
    // Symbol fonts put their glyphs at F000 + code in the private use area.
    const code = cp >= 0xf000 && cp <= 0xf0ff ? cp - 0xf000 : cp;
    if (code > 0xff) return ch;
    if (table[code]) return table[code];
    if (key === "symbol") {
      if (code >= 0x61 && code <= 0x7a) return SYMBOL_LOWER[code - 0x61];
      if (code >= 0x41 && code <= 0x5a) return SYMBOL_UPPER[code - 0x41];
      return ch;
    }
    return code <= 0x20 ? ch : "•";
  }).join("");
}

/** Characters few fonts have, and what to write instead when none of ours does. */
const STAND_INS: Record<string, string> = {
  "➢": "►", "➤": "►", "➔": "→", "➜": "→", "➡": "→", "⮕": "→", "⇨": "⇒", "✔": "✓", "✗": "×", "✘": "×", "✕": "×", "✖": "×", "❌": "×", "✅": "✓", "☐": "□", "◻": "□", "◼": "■", "⬛": "■", "☑": "✓", "☒": "×",
  "\u2011": "-", "\u2010": "-", "⦁": "•", "∙": "·", "\u202f": "\u00a0", "\u2028": " ",
};
/** Shown by nothing on their own. */
const INVISIBLE = /^[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff\u00ad\u{e0100}-\u{e01ef}]$/u;
const COMBINING = /^\p{M}$/u;

export interface FontSpec {
  latin: string;
  eastAsian: string;
  complex: string;
  bold: boolean;
  italic: boolean;
  lang?: string;
}

/** A piece of text one font draws. */
export interface FontPiece {
  text: string;
  font: number;
  stretch: number;
  fakeBold: boolean;
  fakeItalic: boolean;
  /** Line box of the original font, when known. */
  box?: readonly [number, number];
}

/** Picks, loads and remembers the fonts of a deck. */
export class FontBook {
  private readonly loaded = new Map<string, number>();
  /** Fonts replaced by one of other widths. */
  readonly replaced = new Set<string>();
  /** Characters left out: no font has them. */
  readonly missing = new Set<string>();

  constructor(
    private readonly writer: Writer,
    private readonly manifest: FontManifest,
    private readonly fetchFont: (file: string) => Promise<Uint8Array>,
  ) {}

  private entry(family: string, bold: boolean, italic: boolean): FontEntry | undefined {
    const faces = this.manifest.fonts.filter((f) => f.family === family);
    const pick = (b: boolean, i: boolean) => faces.find((f) => (f.weight === 700) === b && !!f.italic === i);
    return pick(bold, italic) ?? pick(bold, false) ?? pick(false, italic) ?? pick(false, false);
  }

  private async load(entry: FontEntry): Promise<number> {
    let index = this.loaded.get(entry.file);
    if (index === undefined) {
      index = this.writer.add_font(entry.file, await this.fetchFont(entry.file));
      this.loaded.set(entry.file, index);
    }
    return index;
  }

  /** `text` cut where the font changes, each piece with a loaded font; characters no font has are dropped. */
  async split(text: string, spec: FontSpec): Promise<FontPiece[]> {
    const main = match(spec.latin);
    const bold = spec.bold || !!main.bold;
    const family = this.entry(main.family, bold, spec.italic);
    if (!family) throw new Error("No font");
    if (!main.exact && spec.latin && !isEastAsian(spec.latin) && /[\p{L}\p{N}]/u.test(text)) this.replaced.add(spec.latin);
    const serif = main.family === SERIF || main.family === "Caladea" || main.family === "Gelasio";
    const lang = (spec.lang ?? "").toLowerCase();
    const cjk = /[\u3040-\u30ff]/.test(text) || lang.startsWith("ja") || /mincho|meiryo|gothic|hiragino|ＭＳ|游/i.test(spec.eastAsian)
      ? ["JP", "SC", "TC", "KR"]
      : /[\uac00-\ud7af]/.test(text) || lang.startsWith("ko")
        ? ["KR", "SC", "TC", "JP"]
        : /^zh-(tw|hk|mo|hant)/.test(lang) || /jhenghei|mingliu/i.test(spec.eastAsian)
          ? ["TC", "SC", "JP", "KR"]
          : ["SC", "TC", "JP", "KR"];
    const chain = [
      family,
      ...(serif ? [SERIF, "Noto Serif"] : [SANS]).concat("Noto Sans", MONO, "Noto Sans Arabic", "Noto Sans Hebrew", "Noto Sans Devanagari", "Noto Sans Thai", ...cjk.map((f) => `Noto Sans ${f}`), "STIX Two Math").map((f) => this.entry(f, bold, spec.italic)),
    ].filter((f): f is FontEntry => f !== undefined);
    const find = (cp: number) => chain.find((f) => fontCovers(f, cp));

    const runs: { text: string; entry: FontEntry }[] = [];
    const add = (ch: string, entry: FontEntry) => {
      const last = runs[runs.length - 1];
      if (last?.entry === entry) last.text += ch;
      else runs.push({ text: ch, entry });
    };
    for (let ch of text) {
      const before = runs[runs.length - 1]?.entry;
      let cp = ch.codePointAt(0)!;
      if (ch === "\n" || ch === "\t" || ch === " ") {
        add(ch, before ?? family);
        continue;
      }
      if (INVISIBLE.test(ch)) {
        if (before && fontCovers(before, cp)) add(ch, before);
        continue;
      }
      let entry = COMBINING.test(ch) && before && fontCovers(before, cp) ? before : find(cp);
      if (!entry && STAND_INS[ch]) {
        ch = STAND_INS[ch];
        cp = ch.codePointAt(0)!;
        entry = find(cp);
      }
      if (entry) add(ch, entry);
      else if (cp > 0x20) this.missing.add(ch);
    }
    if (runs.length === 0) runs.push({ text: "", entry: family });
    const own = (name: string) => (Object.prototype.hasOwnProperty.call(LINE_BOX, name) ? LINE_BOX[name] : undefined);
    const box = own(spec.latin.toLowerCase().trim()) ?? own(FAMILY_BOX[main.family] ?? "");
    return Promise.all(
      runs.map(async ({ text: piece, entry }) => ({
        text: piece,
        font: await this.load(entry),
        stretch: entry === family ? main.stretch : 1,
        // Scripts with tall lines of their own keep them.
        ...(box && !/ (SC|TC|JP|KR|Thai|Devanagari)$/.test(entry.family) ? { box } : {}),
        fakeBold: bold && entry.weight !== 700,
        // Upright scripts are not slanted.
        fakeItalic: spec.italic && !entry.italic && !/ (SC|TC|JP|KR|Arabic|Hebrew|Thai|Devanagari)$/.test(entry.family),
      })),
    );
  }

  /** Whether one of the light fonts (not the 6 to 10 MB East Asian ones) has the character. */
  covered(ch: string, latin: string): boolean {
    const cp = ch.codePointAt(0)!;
    return [match(latin).family, SANS, "Noto Sans", MONO].some((f) => {
      const e = this.entry(f, false, false);
      return e !== undefined && fontCovers(e, cp);
    });
  }
}
