import type { Theme } from "../pptx/theme";
import type { El } from "../pptx/xml";
import { attr, flag, readPara, readRun, type ParaProps, type RunProps } from "./props";

const ROMAN: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
function roman(n: number): string {
  let out = "";
  let rest = Math.min(n, 9999);
  for (const [v, r] of ROMAN) for (; rest >= v; rest -= v) out += r;
  return out;
}
/** a to z, then aa, bb... */
const letters = (n: number, first: number, count: number) => String.fromCodePoint(first + ((n - 1) % count)).repeat(Math.min(20, Math.floor((n - 1) / count) + 1));

const HAN = [..."〇一二三四五六七八九"];
function chinese(n: number): string {
  if (n > 9999) return String(n);
  let out = "";
  let gap = false;
  for (const [unit, name] of [[1000, "千"], [100, "百"], [10, "十"], [1, ""]] as const) {
    const d = Math.floor(n / unit) % 10;
    if (d === 0) gap = out !== "";
    else {
      out += (gap ? "零" : "") + (unit === 10 && d === 1 && out === "" ? "" : HAN[d]) + name;
      gap = false;
    }
  }
  return out;
}
const ordinalEnd = (n: number) => (n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th"));
const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const NTH: Record<string, string> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
const words = (n: number) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : ""));
const nth = (w: string) => w.replace(/[a-z]+$/, (last) => NTH[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`));
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A number in one of the formats of a list, a page number or a note mark. */
export function formatNumber(n: number, format: string | undefined): string {
  n = Math.trunc(n) || 0;
  if (n <= 0) return format === "none" || format === "bullet" ? "" : String(n);
  switch (format) {
    case "none": case "bullet": return "";
    case "decimalZero": return String(n).padStart(2, "0");
    case "upperRoman": return roman(n).toUpperCase();
    case "lowerRoman": return roman(n);
    case "upperLetter": return letters(n, 65, 26);
    case "lowerLetter": return letters(n, 97, 26);
    case "russianLower": return letters(n, 0x430, 32);
    case "russianUpper": return letters(n, 0x410, 32);
    case "ordinal": return `${n}${ordinalEnd(n)}`;
    case "cardinalText": return n < 100 ? capital(words(n)) : String(n);
    case "ordinalText": return n < 100 ? capital(nth(words(n))) : `${n}${ordinalEnd(n)}`;
    case "numberInDash": return `- ${n} -`;
    case "chicago": return ["*", "†", "‡", "§"][(n - 1) % 4].repeat(Math.min(10, Math.floor((n - 1) / 4) + 1));
    case "decimalEnclosedCircle": case "decimalEnclosedCircleChinese": return n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : String(n);
    case "decimalFullWidth": return String(n).replace(/\d/g, (d) => String.fromCodePoint(0xff10 + Number(d)));
    case "ideographDigital": case "japaneseDigitalTenThousand": case "taiwaneseDigital": return [...String(n)].map((d) => HAN[Number(d)]).join("");
    case "chineseCounting": case "chineseCountingThousand": case "japaneseCounting": case "taiwaneseCounting": case "taiwaneseCountingThousand": case "koreanCounting": return chinese(n);
    case "ganada": return [..."가나다라마바사아자차카타파하"][(n - 1) % 14];
    case "aiueoFullWidth": case "aiueo": return [..."アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン"][(n - 1) % 46];
    default: return String(n);
  }
}

export interface Label {
  text: string;
  run: RunProps;
  /** What separates the label from the text. */
  suffix: "tab" | "space" | "nothing";
  align: string;
}

interface Num {
  abstract: string;
  overrides: Map<number, El>;
}

/** The lists of a document and where each one is. */
export class Numbering {
  private readonly abstracts = new Map<string, El>();
  private readonly nums = new Map<string, Num>();
  private readonly counts = new Map<string, (number | undefined)[]>();
  private readonly begun = new Set<string>();

  constructor(
    root: El | undefined,
    private readonly theme: Theme,
    styleNum: (style: string) => string | undefined,
  ) {
    for (const a of root?.all("abstractNum") ?? []) this.abstracts.set(attr(a, "abstractNumId") ?? "", a);
    const direct = new Map((root?.all("num") ?? []).map((n) => [attr(n, "numId") ?? "", n]));
    for (const [id, n] of direct) {
      let abstract = attr(n.at("abstractNumId")) ?? "";
      // A list may point to the style that holds its description.
      const link = attr(this.abstracts.get(abstract)?.at("numStyleLink"));
      const via = link === undefined ? undefined : direct.get(styleNum(link) ?? "");
      if (via) abstract = attr(via.at("abstractNumId")) ?? abstract;
      this.nums.set(id, { abstract, overrides: new Map(n.all("lvlOverride").map((o) => [Number(attr(o, "ilvl")) || 0, o])) });
    }
  }

  private level(num: Num, n: number): El | undefined {
    const own = num.overrides.get(n)?.at("lvl");
    return own ?? this.abstracts.get(num.abstract)?.all("lvl").find((l) => Number(attr(l, "ilvl")) === n);
  }

  /** The level of the list `numId` tied to a paragraph style. */
  levelOf(numId: string, style: string | undefined): number | undefined {
    const num = this.nums.get(numId);
    if (!num || style === undefined) return undefined;
    for (let n = 0; n < 9; n++) if (attr(this.level(num, n)?.at("pStyle")) === style) return n;
    return undefined;
  }

  indents(numId: string | undefined, level: number): ParaProps | undefined {
    const num = numId === undefined ? undefined : this.nums.get(numId);
    const lvl = num && this.level(num, level);
    return lvl && readPara(lvl.at("pPr"), this.theme);
  }

  /** Counts one more item and gives its label; undefined for a list that does not exist. */
  next(numId: string, level: number): Label | undefined {
    const num = this.nums.get(numId);
    const lvl = num && this.level(num, level);
    if (!num || !lvl) return undefined;
    let counts = this.counts.get(num.abstract);
    if (!counts) this.counts.set(num.abstract, (counts = []));
    const start = (n: number) => {
      const own = attr(num.overrides.get(n)?.at("startOverride"));
      return Number(own ?? attr(this.level(num, n)?.at("start")) ?? 1) || 0;
    };
    if (!this.begun.has(numId)) {
      this.begun.add(numId);
      for (const [n, o] of num.overrides) if (o.at("startOverride")) counts[n] = undefined;
    }
    for (let n = 0; n < level; n++) counts[n] ??= start(n);
    const current = counts[level];
    counts[level] = current === undefined ? start(level) : current + 1;
    for (let n = level + 1; n < 9; n++) {
      // By default a level starts again after any higher one; `lvlRestart` names which, 0 for never.
      const restart = attr(this.level(num, n)?.at("lvlRestart"));
      if (restart === undefined || (Number(restart) > 0 && level < Number(restart))) counts[n] = undefined;
    }
    const legal = flag(lvl.at("isLgl")) ?? false;
    const format = (n: number) => {
      const f = attr(this.level(num, n)?.at("numFmt")) ?? "decimal";
      return formatNumber(counts[n] ?? start(n), legal && n < level ? "decimal" : f);
    };
    const run = readRun(lvl.at("rPr"), this.theme);
    const pattern = attr(lvl.at("lvlText")) ?? "";
    const picture = lvl.at("lvlPicBulletId") !== undefined;
    const text = picture ? "•" : attr(lvl.at("numFmt")) === "bullet" ? pattern : pattern.replace(/%([1-9])/g, (_, d: string) => format(Number(d) - 1));
    const suffix = attr(lvl.at("suff"));
    return { text, run: picture ? { ...run, ascii: "Arial" } : run, suffix: suffix === "space" || suffix === "nothing" ? suffix : "tab", align: attr(lvl.at("lvlJc")) ?? "left" };
  }
}
