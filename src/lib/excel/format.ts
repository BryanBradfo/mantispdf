/** Spreadsheet number formats, written the way the reader's language writes numbers and dates. */

export interface Shown {
  text: string;
  /** Colour named by the format: `Red`, or `Color12` for one of the palette. */
  colour?: string;
  /** Where the format fills the rest of the cell with a repeated character. */
  fill?: { at: number; char: string };
  /** A date no calendar has: shown as a row of #. */
  invalid?: boolean;
}

/** The codes a file refers to by number only. */
const BUILT_IN: Record<number, string> = {
  0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 5: '"$"#,##0_);("$"#,##0)', 6: '"$"#,##0_);[Red]("$"#,##0)', 7: '"$"#,##0.00_);("$"#,##0.00)', 8: '"$"#,##0.00_);[Red]("$"#,##0.00)',
  9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??", 14: "[$-SHORT]", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "[$-SHORT] h:mm",
  37: "#,##0_);(#,##0)", 38: "#,##0_);[Red](#,##0)", 39: "#,##0.00_);(#,##0.00)", 40: "#,##0.00_);[Red](#,##0.00)",
  41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)', 42: '_("$"* #,##0_);_("$"* (#,##0);_("$"* "-"_);_(@_)', 43: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)', 44: '_("$"* #,##0.00_);_("$"* (#,##0.00);_("$"* "-"??_);_(@_)',
  45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss.0", 48: "##0.0E+0", 49: "@",
};
export const builtInFormat = (id: number): string => BUILT_IN[id] ?? ((id >= 27 && id <= 36) || (id >= 50 && id <= 58) ? "[$-SHORT]" : "General");

const LANGUAGES: Record<number, string> = {
  0x401: "ar", 0x402: "bg", 0x403: "ca", 0x404: "zh-TW", 0x405: "cs", 0x406: "da", 0x407: "de", 0x408: "el", 0x409: "en-US", 0x40a: "es", 0x40b: "fi", 0x40c: "fr", 0x40d: "he", 0x40e: "hu", 0x410: "it", 0x411: "ja",
  0x412: "ko", 0x413: "nl", 0x414: "nb", 0x415: "pl", 0x416: "pt-BR", 0x418: "ro", 0x419: "ru", 0x41b: "sk", 0x41d: "sv", 0x41e: "th", 0x41f: "tr", 0x422: "uk", 0x424: "sl", 0x42a: "vi", 0x804: "zh-CN", 0x807: "de-CH", 0x809: "en-GB",
  0x80a: "es-MX", 0x80c: "fr-BE", 0x810: "it-CH", 0x813: "nl-BE", 0x816: "pt-PT", 0xc07: "de-AT", 0xc09: "en-AU", 0xc0a: "es", 0xc0c: "fr-CA", 0x1009: "en-CA", 0x100c: "fr-CH",
};

/** How a language writes numbers and dates. */
export class Locale {
  readonly decimal: string;
  readonly group: string;
  readonly tag: string;
  private readonly names = new Map<string, string>();

  constructor(tag: string) {
    try {
      this.tag = Intl.getCanonicalLocales(tag)[0] ?? "en-US";
    } catch {
      this.tag = "en-US";
    }
    const parts = new Intl.NumberFormat(this.tag, { numberingSystem: "latn", useGrouping: true }).formatToParts(1234567.8);
    this.decimal = parts.find((p) => p.type === "decimal")?.value ?? ".";
    this.group = (parts.find((p) => p.type === "group")?.value ?? ",").replace(/\s/, "\u00a0");
  }

  name(what: "month" | "weekday", length: "long" | "short", date: Date, tag = this.tag): string {
    const key = `${tag}/${what}/${length}/${what === "month" ? date.getUTCMonth() : date.getUTCDay()}`;
    let name = this.names.get(key);
    if (name === undefined) {
      name = new Intl.DateTimeFormat(tag, { [what]: length, timeZone: "UTC", numberingSystem: "latn", calendar: "gregory" }).format(date).replace(/\.$/, "");
      this.names.set(key, name);
    }
    return name;
  }
  day(date: Date, long = false): string {
    return new Intl.DateTimeFormat(this.tag, { timeZone: "UTC", calendar: "gregory", numberingSystem: "latn", ...(long ? { dateStyle: "full" } : { year: "numeric", month: "numeric", day: "numeric" }) }).format(date);
  }
  /** What a cell shows for true and false. */
  truth(v: boolean): string {
    const words: Record<string, [string, string]> = { fr: ["VRAI", "FAUX"], de: ["WAHR", "FALSCH"], es: ["VERDADERO", "FALSO"], it: ["VERO", "FALSO"], pt: ["VERDADEIRO", "FALSO"], nl: ["WAAR", "ONWAAR"] };
    return (words[this.tag.split("-")[0]] ?? ["TRUE", "FALSE"])[v ? 0 : 1];
  }
}

type Token =
  | { k: "text"; s: string }
  | { k: "fill"; s: string }
  | { k: "digit"; s: "0" | "#" | "?" }
  | { k: "date"; s: string }
  | { k: "elapsed"; s: string }
  | { k: "exp"; s: string }
  | { k: "point" | "comma" | "percent" | "slash" | "at" | "general" | "short" | "long" | "time" };

interface Section {
  tokens: Token[];
  colour?: string;
  test?: { op: string; than: number };
  language?: string;
  kind: "number" | "date" | "general" | "text";
}

const parsed = new Map<string, Section[]>();

function parse(code: string): Section[] {
  const known = parsed.get(code);
  if (known) return known;
  const sections: Section[] = [];
  let section: Section = { tokens: [], kind: "text" };
  const text = (s: string) => {
    const last = section.tokens[section.tokens.length - 1];
    if (last?.k === "text") last.s += s;
    else section.tokens.push({ k: "text", s });
  };
  const close = () => {
    const { tokens } = section;
    section.kind = tokens.some((t) => ["date", "elapsed", "short", "long", "time"].includes(t.k)) ? "date" : tokens.some((t) => t.k === "digit") ? "number" : tokens.some((t) => t.k === "general") ? "general" : "text";
    sections.push(section);
    section = { tokens: [], kind: "text" };
  };
  for (let i = 0; i < code.length; ) {
    const c = code[i];
    const rest = code.slice(i);
    let m: RegExpExecArray | null;
    if (c === ";") {
      close();
      i++;
    } else if (c === '"') {
      const end = code.indexOf('"', i + 1);
      text(code.slice(i + 1, end < 0 ? undefined : end));
      i = end < 0 ? code.length : end + 1;
    } else if (c === "\\") {
      text(code[i + 1] ?? "");
      i += 2;
    } else if (c === "_") {
      text(" ");
      i += 2;
    } else if (c === "*") {
      section.tokens.push({ k: "fill", s: code[i + 1] ?? " " });
      i += 2;
    } else if (c === "[") {
      const end = code.indexOf("]", i);
      const inside = code.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? code.length : end + 1;
      if (/^(h+|m+|s+)$/i.test(inside)) section.tokens.push({ k: "elapsed", s: inside.toLowerCase() });
      else if (inside[0] === "$") {
        const [, sign, id] = /^\$([^-]*)-?(.*)$/.exec(inside)!;
        if (sign) text(sign);
        if (id === "SHORT") section.tokens.push({ k: "short" });
        else if (/^F800$/i.test(id)) section.tokens.push({ k: "long" });
        else if (/^F400$/i.test(id)) section.tokens.push({ k: "time" });
        else section.language = LANGUAGES[parseInt(id, 16) & 0xffff] ?? (/^[a-z]{2,3}(-\w+)*$/i.test(id) ? id : undefined);
        // The code after a system date only stands for programs that do not know it.
        if (/^F[48]00$/i.test(id)) while (i < code.length && code[i] !== ";") i++;
      } else if ((m = /^(<>|<=|>=|=|<|>)\s*(-?[\d.]+(?:E[+-]?\d+)?)$/i.exec(inside))) section.test = { op: m[1], than: Number(m[2]) };
      else if (/^(black|blue|cyan|green|magenta|red|white|yellow|colou?r\s*\d+)$/i.test(inside)) section.colour = inside;
    } else if ((m = /^general/i.exec(rest))) {
      section.tokens.push({ k: "general" });
      i += m[0].length;
    } else if ((m = /^(am\/pm|a\/p)/i.exec(rest))) {
      section.tokens.push({ k: "date", s: m[0] === "a/p" ? m[0] : m[0].toUpperCase() });
      i += m[0].length;
    } else if ((m = /^E[+-](?=[0#?])/i.exec(rest))) {
      section.tokens.push({ k: "exp", s: m[0][1] });
      i += 2;
    } else if ((m = /^(y+|m+|d+|h+|s+|e+)/i.exec(rest))) {
      section.tokens.push({ k: "date", s: m[0].toLowerCase() });
      i += m[0].length;
    } else {
      i++;
      if (c === "0" || c === "#" || c === "?") section.tokens.push({ k: "digit", s: c });
      else if (c === ".") section.tokens.push({ k: "point" });
      else if (c === ",") section.tokens.push({ k: "comma" });
      else if (c === "%") section.tokens.push({ k: "percent" });
      else if (c === "/") section.tokens.push({ k: "slash" });
      else if (c === "@") section.tokens.push({ k: "at" });
      else text(c);
    }
  }
  close();
  if (parsed.size > 2000) parsed.clear();
  parsed.set(code, sections);
  return sections;
}

export const isDateFormat = (code: string): boolean => parse(code)[0].kind === "date";
export const isTextFormat = (code: string): boolean => parse(code)[0].tokens.length === 1 && parse(code)[0].tokens[0].k === "at";

const passes = (v: number, { op, than }: { op: string; than: number }) => ({ "=": v === than, "<>": v !== than, "<": v < than, "<=": v <= than, ">": v > than, ">=": v >= than })[op] ?? false;

/** `v` (0 or more) with a fixed number of decimals, rounded as people do: 1.005 gives 1.01. */
function fixed(v: number, decimals: number): string {
  const by = 10 ** decimals;
  const scaled = Number((v * by).toPrecision(15));
  if (scaled >= 1e15) return v >= 1e21 ? BigInt(Math.round(v)).toString() + (decimals > 0 ? `.${"0".repeat(decimals)}` : "") : v.toFixed(decimals);
  const digits = String(Math.round(scaled)).padStart(decimals + 1, "0");
  return decimals > 0 ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}` : digits;
}

/** A number without a format, with no more than `most` characters; at the usual 11 the sign does not count. */
export function general(v: number, locale: Locale, most = 11): string {
  const a = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  const room = most >= 11 ? 11 : most - sign.length;
  const out = (s: string) => sign + s.replace(".", locale.decimal);
  if (a === 0) return "0";
  const whole = a >= 1 ? Math.floor(Math.log10(a)) + 1 : 1;
  const [digits, exponent] = a.toExponential(14).split("e");
  // "0.", the zeros, then the digits that count.
  const small = a < 1e-4 && 1 - Number(exponent) + digits.replace(/\.?0+$/, "").replace(".", "").length > room;
  if (whole <= Math.min(11, room) && !small) {
    const s = fixed(a, Math.max(0, Math.min(9, room - whole - 1)));
    return out(s.includes(".") ? s.replace(/\.?0+$/, "") : s);
  }
  const [m, e] = a.toExponential(Math.max(0, Math.min(5, room - 6))).split("e");
  return out(`${m.includes(".") ? m.replace(/\.?0+$/, "") : m}E${e[0]}${e.slice(1).padStart(2, "0")}`);
}

/** The closest fraction of `v` (0 to 1) whose denominator is at most `most`. */
function fraction(v: number, most: number): [number, number] {
  let best: [number, number] = [Math.round(v), 1];
  for (let d = 1; d <= most; d++) {
    const n = Math.round(v * d);
    if (Math.abs(n / d - v) < Math.abs(best[0] / best[1] - v) - 1e-12) best = [n, d];
  }
  return best;
}

/** Text built from tokens, remembering where the fill goes. */
class Out {
  text = "";
  fill?: { at: number; char: string };
  add(t: Token): void {
    if (t.k === "text") this.text += t.s;
    else if (t.k === "fill") this.fill = { at: this.text.length, char: t.s };
    else if (t.k === "percent") this.text += "%";
    else if (t.k === "slash") this.text += "/";
  }
}

function number(v: number, { tokens }: Section, locale: Locale, out: Out): void {
  const slash = tokens.findIndex((t, i) => t.k === "slash" && tokens.slice(0, i).some((q) => q.k === "digit"));
  if (slash > 0) return asFraction(v, tokens, slash, out);
  const point = tokens.findIndex((t) => t.k === "point");
  const exp = tokens.findIndex((t) => t.k === "exp");
  const end = exp < 0 ? tokens.length : exp;
  const cut = point < 0 || point > end ? end : point;
  const digits = (from: number, to: number) => tokens.slice(from, to).filter((t) => t.k === "digit").length;
  const decimals = Math.min(20, digits(cut, end));
  const lastWhole = tokens.map((t, i) => t.k === "digit" && i < cut).lastIndexOf(true);
  const lastDigit = tokens.map((t, i) => t.k === "digit" && i < end).lastIndexOf(true);
  // A comma between digits groups by thousands; after the last one it divides by a thousand.
  let grouped = false;
  let power = 0;
  tokens.forEach((t, i) => {
    if (t.k === "percent") v *= 100;
    if (t.k !== "comma" || i > end) return;
    if (i > lastWhole && (i < cut || i > lastDigit)) v /= 1000;
    else grouped = true;
  });
  if (exp >= 0) {
    const width = Math.max(1, digits(0, cut));
    power = v === 0 ? 0 : Math.floor(Math.log10(v) + 1e-12);
    if (width > 1) power = Math.floor(power / width) * width;
    if (Number(fixed(v / 10 ** power, decimals)) >= 10 ** width) power += width;
    v /= 10 ** power;
  }
  const [whole, after = ""] = fixed(v, decimals).split(".");
  // The whole part is dealt out from the right; the first place takes all that is left.
  let left = whole === "0" ? "" : whole;
  const first = tokens.findIndex((t) => t.k === "digit");
  const parts: string[] = [];
  let count = 0;
  let fillAt = -1;
  for (let i = cut - 1; i >= 0; i--) {
    const t = tokens[i];
    if (t.k === "digit") {
      const take = i === first ? left.split("").reverse() : left ? [left[left.length - 1]] : [];
      if (take.length === 0 && t.s !== "#") take.push(t.s === "0" ? "0" : "\u2007");
      left = i === first ? "" : left.slice(0, -1);
      for (const d of take) {
        if (grouped && count > 0 && count % 3 === 0) parts.push(d === "\u2007" ? "\u2007" : locale.group);
        parts.push(d);
        count++;
      }
    } else if (t.k === "text") parts.push(t.s);
    else if (t.k === "percent") parts.push("%");
    else if (t.k === "fill") {
      fillAt = parts.length;
      out.fill = { at: 0, char: t.s };
    }
  }
  if (first >= cut && whole !== "0") parts.push(whole);
  if (out.fill && fillAt >= 0) out.fill.at = parts.slice(fillAt).reduce((n, p) => n + p.length, 0);
  out.text += parts.reverse().join("");
  let at = 0;
  let trail = after.length;
  const places = tokens.slice(cut, end).filter((t) => t.k === "digit");
  while (trail > 0 && after[trail - 1] === "0" && places[trail - 1]?.k === "digit" && (places[trail - 1] as { s: string }).s !== "0") trail--;
  for (let i = cut; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.k === "point" && i === cut) out.text += locale.decimal;
    else if (t.k === "digit" && i < end) {
      if (at < trail) out.text += after[at];
      else if (t.s === "?") out.text += "\u2007";
      at++;
    } else if (t.k === "exp") {
      const width = digits(i, tokens.length);
      out.text += `E${power < 0 ? "-" : t.s === "+" ? "+" : ""}${String(Math.abs(power)).padStart(width, "0")}`;
    } else if (t.k !== "digit") out.add(t);
  }
}

function asFraction(v: number, tokens: Token[], slash: number, out: Out): void {
  const digit = (t: Token | undefined) => t?.k === "digit" || (t?.k === "text" && /^\d+$/.test(t.s));
  let from = slash;
  while (from > 0 && digit(tokens[from - 1])) from--;
  let to = slash + 1;
  while (to < tokens.length && digit(tokens[to])) to++;
  const has = tokens.slice(0, from).some((t) => t.k === "digit");
  const under = tokens.slice(slash + 1, to).map((t) => ("s" in t ? t.s : "")).join("");
  const given = Number(under.replace(/[#?]/g, ""));
  const whole = has ? Math.floor(v + 1e-12) : 0;
  let [n, d] = given > 0 ? [Math.round((v - whole) * given), given] : has ? fraction(v - whole, 10 ** Math.min(4, under.length) - 1) : fractionOver(v, 10 ** Math.min(4, under.length) - 1);
  let ones = whole;
  if (has && n === d) [ones, n, d] = [whole + 1, 0, d];
  let done = false;
  tokens.slice(0, from).forEach((t) => {
    if (t.k !== "digit") return out.add(t);
    if (!done && (ones > 0 || n === 0 || t.s === "0")) out.text += String(ones);
    done = true;
  });
  const [w1, w2] = [slash - from, to - slash - 1];
  out.text += has && n === 0 ? "\u2007".repeat(w1 + w2 + 1) : `${String(n).padStart(w1, "\u2007")}/${String(d).padEnd(w2, "\u2007")}`;
  tokens.slice(to).forEach((t) => out.add(t));
}
function fractionOver(v: number, most: number): [number, number] {
  const whole = Math.floor(v);
  const [n, d] = fraction(v - whole, most);
  return [whole * d + n, d];
}

const two = (n: number) => String(n).padStart(2, "0");

function date(v: number, section: Section, locale: Locale, epoch1904: boolean, out: Out): boolean {
  const { tokens, language } = section;
  if (v < 0 || v > 2_958_466) return false;
  // Decimals of a second stand after a point: "ss.00".
  const decimals = tokens.reduce((n, t, i) => (t.k === "point" && (tokens[i - 1]?.k === "date" || tokens[i - 1]?.k === "elapsed") ? tokens.slice(i + 1).findIndex((q) => q.k !== "digit") : n), 0);
  const digits = decimals < 0 ? tokens.length - tokens.findIndex((t) => t.k === "point") - 1 : decimals;
  const unit = 10 ** Math.min(3, digits);
  const seconds = Math.round(v * 86_400 * unit) / unit;
  const days = Math.floor(seconds / 86_400);
  // The calendar of 1900 has a 29 February that never was: the days before it are one off.
  const start = epoch1904 ? 24_107 : days < 60 ? 25_568 : 25_569;
  const d = new Date((days - start) * 86_400_000);
  // Day 0 is "0 January", and day 60 that 29 February; names of days follow the same count.
  const odd = !epoch1904 && days === 0 ? { month: 0, day: 0 } : !epoch1904 && days === 60 ? { month: 1, day: 29 } : undefined;
  const [year, month, day] = odd ? [1900, odd.month, odd.day] : [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
  const named = odd ? new Date(Date.UTC(1900, odd.month, 1)) : d;
  const week = epoch1904 ? d : new Date((days - 25_569) * 86_400_000);
  const time = seconds - days * 86_400;
  const [h, min, s] = [Math.floor(time / 3600), Math.floor(time / 60) % 60, Math.floor(time % 60)];
  const half = tokens.some((t) => t.k === "date" && t.s.includes("/"));
  const units = tokens.map((t, i) => ({ t, i })).filter(({ t }) => t.k === "date" || t.k === "elapsed") as { t: { k: string; s: string }; i: number }[];
  const minutes = new Set(units.filter(({ t }, n) => t.k === "date" && /^mm?$/.test(t.s) && (/^h/.test(units[n - 1]?.t.s ?? "") || /^s/.test(units[n + 1]?.t.s ?? "") || /^s/.test(units[n - 1]?.t.s ?? ""))).map(({ i }) => i));
  let past = false;
  for (const [i, t] of tokens.entries()) {
    if (t.k === "short") out.text += odd ? locale.day(new Date(Date.UTC(1900, odd.month, 22))).replace("22", String(odd.day)) : locale.day(d);
    else if (t.k === "long") out.text += locale.day(d, true);
    else if (t.k === "time") out.text += `${h}:${two(min)}:${two(s)}`;
    else if (t.k === "elapsed") out.text += String(Math.floor(seconds / { h: 3600, m: 60, s: 1 }[t.s[0] as "h" | "m" | "s"])).padStart(t.s.length, "0");
    else if (t.k === "point" && digits > 0 && tokens[i + 1]?.k === "digit") {
      out.text += locale.decimal + (time % 1).toFixed(digits).slice(2);
      past = true;
    } else if (t.k === "point") out.text += ".";
    else if (t.k === "comma") out.text += ",";
    else if (t.k === "digit") {
      if (!past) out.text += t.s === "0" ? "0" : "";
    } else if (t.k !== "date") out.add(t);
    else if (minutes.has(i)) out.text += t.s.length > 1 ? two(min) : String(min);
    else if (t.s === "AM/PM") out.text += h < 12 ? "AM" : "PM";
    else if (t.s === "A/P") out.text += h < 12 ? "A" : "P";
    else if (t.s === "a/p") out.text += h < 12 ? "a" : "p";
    else {
      const n = t.s.length;
      switch (t.s[0]) {
        case "y": out.text += n > 2 ? String(year) : two(year % 100); break;
        case "e": out.text += String(year); break;
        case "m": out.text += n === 1 ? String(month + 1) : n === 2 ? two(month + 1) : n === 5 ? locale.name("month", "long", named, language)[0].toUpperCase() : locale.name("month", n === 3 ? "short" : "long", named, language); break;
        case "d": out.text += n === 1 ? String(day) : n === 2 ? two(day) : locale.name("weekday", n === 3 ? "short" : "long", week, language); break;
        case "h": {
          const shown = half ? h % 12 || 12 : h;
          out.text += n > 1 ? two(shown) : String(shown);
          break;
        }
        case "s": out.text += n > 1 ? two(s) : String(s); break;
      }
    }
  }
  return true;
}

/** `v` as a cell with the format `code` shows it; `most` characters for a number without a format. */
export function formatValue(v: number | string, code: string, locale: Locale, epoch1904 = false, most = 11): Shown {
  const sections = parse(code);
  if (typeof v === "string") {
    const own = sections.length > 3 ? sections[3] : sections.find((s) => s.tokens.some((t) => t.k === "at"));
    if (!own) return { text: v };
    const out = new Out();
    for (const t of own.tokens) {
      if (t.k === "at" || t.k === "general") out.text += v;
      else out.add(t);
    }
    return { text: out.text, colour: own.colour, fill: out.fill };
  }
  const usable = sections.length > 3 ? sections.slice(0, 3) : sections.filter((s, i) => i === 0 || !s.tokens.some((t) => t.k === "at"));
  let index: number;
  let bare = false;
  if (usable.some((s) => s.test)) {
    index = usable.findIndex((s, i) => (s.test ? passes(v, s.test) : i > 0 && (i === usable.length - 1 || v < 0)));
    if (index < 0) return { text: "", invalid: true };
    const test = usable[index].test;
    bare = v < 0 && test !== undefined && (test.op === "<" || test.op === "<=") && test.than <= 0;
  } else {
    index = v < 0 && usable.length > 1 ? 1 : v === 0 && usable.length > 2 ? 2 : 0;
    bare = index === 1;
  }
  const section = usable[index];
  const out = new Out();
  if (section.kind === "date") return date(v, section, locale, epoch1904, out) ? { text: out.text, colour: section.colour, fill: out.fill } : { text: "", invalid: true };
  if (section.kind === "number") number(Math.abs(v), section, locale, out);
  else
    for (const t of section.tokens) {
      if (t.k === "general") out.text += general(Math.abs(v), locale, v < 0 && !bare && most < 11 ? most - 1 : most);
      else if (t.k === "at") out.text += general(Math.abs(v), locale);
      else out.add(t);
    }
  // A negative number rounded to nothing has no sign.
  const signed = v < 0 && !bare && (section.kind !== "text" || section.tokens.some((t) => t.k === "at")) && /[1-9]/.test(out.text);
  if (signed && out.fill) out.fill.at++;
  return { text: signed ? `-${out.text}` : out.text, colour: section.colour, fill: out.fill };
}
