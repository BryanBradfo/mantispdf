/**
 * PDF to Excel: what a cell's text is worth in a spreadsheet. Numbers ("1,234.56", "1 234,56",
 * "(25.00)", "12,50 €", "5.5 %") and dates ("03/01/2026", "2026-01-15", "12 janv. 2026") become real
 * values with a matching number format; everything else stays text. The decimal mark and the order of
 * day and month are decided for a whole column, never from one cell when the column says otherwise.
 */

export type DecimalMark = "." | ",";
export type DateOrder = "dmy" | "mdy";

export type CellValue =
  | { kind: "text"; text: string }
  /** `format`: a SpreadsheetML number format code (always "," for thousands and "." for decimals). */
  | { kind: "number"; value: number; format: string; csv: string }
  /** `serial`: days since 1899-12-30 (the 1900 date system); `iso`: yyyy-mm-dd. */
  | { kind: "date"; serial: number; format: string; iso: string };

/** Trimmed, inner whitespace (no-break spaces included) collapsed to one space. */
export function cleanText(s: string): string {
  return s.replace(/[\s\u00a0\u202f\u2007\u2009]+/g, " ").trim();
}

/** Two lines of one cell joined: a word cut by a hyphen at the line end is put back together. */
export function joinCellLines(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return /\p{L}-$/u.test(a) && /^\p{Ll}/u.test(b) ? a.slice(0, -1) + b : `${a} ${b}`;
}

/* --------------------------------------------------------------------------------------------- */
/* Numbers                                                                                        */

const CURRENCY_HEAD = /^([$€£¥]|(?:CHF|EUR|USD|GBP|JPY)(?=[\s\d(+\-\u2212]))\s*/;
const CURRENCY_TAIL = /\s*([$€£¥]|(?<![A-Za-z])(?:CHF|EUR|USD|GBP|JPY))$/;
/** Digits a spreadsheet keeps exactly (IEEE double): longer runs (IBAN, card numbers) stay text. */
const MAX_DIGITS = 15;

/** The parts of a number-shaped text, before the decimal mark is known. */
export interface NumberShape {
  negative: boolean;
  /** Written in parentheses (accounting negative). */
  parens: boolean;
  percent: boolean;
  currency?: { symbol: string; before: boolean; space: boolean };
  /** Digits and separators only, spaces normalised to " ". */
  core: string;
}

/** Strips sign, parentheses, currency and percent around a number; null when what is left is not digits and separators. */
export function numberShape(text: string): NumberShape | null {
  let s = cleanText(text);
  if (!s || s.length > 40 || !/\d/.test(s)) return null;
  let negative = false;
  let parens = false;
  let percent = false;
  let currency: NumberShape["currency"];
  const takeCurrency = (symbol: string, before: boolean, space: boolean) => {
    if (currency) return false;
    currency = { symbol, before, space };
    return true;
  };
  // Peel the decorations off both ends, in any order ("($25.00)", "$(25.00)", "-12,50 €", "12,50-").
  for (let guard = 0; guard < 6; guard++) {
    const before = s;
    if (/^\(.*\)$/.test(s) && !parens && !negative) {
      parens = negative = true;
      s = s.slice(1, -1).trim();
    }
    let m = /^([-\u2212\u2013+])\s*/.exec(s);
    if (m && !negative) {
      negative = m[1] !== "+";
      s = s.slice(m[0].length);
    }
    m = /\s*[-\u2212]$/.exec(s);
    if (m && !negative && /\d\s*[-\u2212]$/.test(s)) {
      negative = true;
      s = s.slice(0, -m[0].length);
    }
    m = CURRENCY_HEAD.exec(s);
    if (m && takeCurrency(m[1], true, /\s$/.test(m[0]))) s = s.slice(m[0].length);
    m = CURRENCY_TAIL.exec(s);
    if (m && takeCurrency(m[1], false, /^\s/.test(m[0]))) s = s.slice(0, -m[0].length);
    m = /\s*%$/.exec(s);
    if (m && !percent) {
      percent = true;
      s = s.slice(0, -m[0].length);
    }
    s = s.trim();
    if (s === before) break;
  }
  if (!/^\d[\d.,' ]*$/.test(s) || !/\d$/.test(s) || (percent && currency)) return null;
  return { negative, parens, percent, currency, core: s };
}

interface CoreValue {
  /** Plain number text ("-" excluded): digits, then "." and the decimals when there are some. */
  plain: string;
  decimals: number;
  grouped: boolean;
}

/** The core read with the given decimal mark, or null when it does not fit (bad grouping, two marks). */
export function readCore(core: string, mark: DecimalMark): CoreValue | null {
  const other = mark === "." ? "," : ".";
  const at = core.lastIndexOf(mark);
  const int = at >= 0 ? core.slice(0, at) : core;
  const frac = at >= 0 ? core.slice(at + 1) : "";
  if (at >= 0 && !/^\d+$/.test(frac)) return null;
  if (core.indexOf(mark) !== at) return null;
  let digits: string;
  let grouped = false;
  if (/^\d+$/.test(int)) digits = int;
  else {
    // Thousands: one separator (the other mark, a space or an apostrophe), groups of three.
    const sep = int.replace(/\d/g, "")[0];
    if (sep !== other && sep !== " " && sep !== "'") return null;
    const groups = int.split(sep);
    if (!/^\d{1,3}$/.test(groups[0]) || groups.slice(1).some((g) => !/^\d{3}$/.test(g))) return null;
    digits = groups.join("");
    grouped = true;
  }
  if (!digits) return null;
  // Leading zeros mark a code ("00123"), not a quantity; more than 15 digits do not survive a double.
  if (digits.length > 1 && digits.startsWith("0")) return null;
  if (digits.length + frac.length > MAX_DIGITS) return null;
  return { plain: frac ? `${digits}.${frac}` : digits, decimals: frac.length, grouped };
}

/**
 * What one cell says about the decimal mark: "." or "," when only that reading fits (or when the
 * readings agree but one is far more usual), null when it fits both or neither ("1,234", "1 234").
 */
export function markEvidence(text: string): DecimalMark | null {
  const shape = numberShape(text);
  if (!shape) return null;
  const dot = readCore(shape.core, ".");
  const comma = readCore(shape.core, ",");
  if (dot && !comma) return ".";
  if (comma && !dot) return ",";
  return null;
}

/** The decimal mark a set of cells agrees on (majority of the cells that decide), or null. */
export function decideMark(texts: Iterable<string>): DecimalMark | null {
  let dot = 0;
  let comma = 0;
  for (const t of texts) {
    const e = markEvidence(t);
    if (e === ".") dot++;
    else if (e === ",") comma++;
  }
  return dot > comma ? "." : comma > dot ? "," : null;
}

/** Excel format code literal: in double quotes. */
const quoted = (s: string) => `"${s.replace(/"/g, "")}"`;

/** How a column lets its cells read as numbers (see `columnRule`). */
export interface NumberOptions {
  /** Some cell of the column groups its thousands: every number of the column gets the separator. */
  group?: boolean;
  /** A number in parentheses is a negative (accounting); off, it stays text. */
  parens?: boolean;
  /** A percentage in parentheses is a negative too (a money column); off, "(80.56%)" stays text. */
  parensPercent?: boolean;
}

/**
 * The number in a cell with the column's decimal mark, or null (text). With no mark (nothing in the
 * document decides it), only a number that reads the same both ways is one ("1 234", "42"; not "1,234").
 */
export function parseNumber(
  text: string,
  mark: DecimalMark | null,
  { group: groupColumn = false, parens = true, parensPercent = false }: NumberOptions = {},
): Extract<CellValue, { kind: "number" }> | null {
  const shape = numberShape(text);
  if (!shape) return null;
  if (shape.parens && (!parens || (shape.percent && !parensPercent))) return null;
  let v = readCore(shape.core, mark ?? ".");
  if (!mark) {
    const other = readCore(shape.core, ",");
    if (!v || !other || v.plain !== other.plain) return null;
  }
  if (!v) return null;
  const sign = shape.negative ? "-" : "";
  // Percent: the value is a share (5.5 % is 0.055); scaled through the exponent to stay exact.
  const value = shape.percent ? Number(`${sign}${v.plain}e-2`) : Number(`${sign}${v.plain}`);
  if (!Number.isFinite(value)) return null;
  const decimals = v.decimals ? `.${"0".repeat(v.decimals)}` : "";
  // The column's thousands separator does not go to a percentage (a rate among amounts).
  let body = `${v.grouped || (groupColumn && !shape.percent) ? "#,##0" : "0"}${decimals}`;
  if (shape.percent) body += "%";
  if (shape.currency) {
    const sym = quoted(shape.currency.symbol);
    const gap = shape.currency.space ? "\\ " : "";
    body = shape.currency.before ? `${sym}${gap}${body}` : `${body}${gap}${sym}`;
  }
  const format = shape.parens ? `${body};(${body})` : body;
  const csv = shape.percent ? `${sign}${v.plain}%` : `${sign}${v.plain}`;
  return { kind: "number", value: value === 0 ? 0 : value, format, csv };
}

/* --------------------------------------------------------------------------------------------- */
/* Dates                                                                                          */

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, janv: 1, janvier: 1,
  feb: 2, february: 2, fev: 2, fevr: 2, fevrier: 2,
  mar: 3, march: 3, mars: 3,
  apr: 4, april: 4, avr: 4, avril: 4,
  may: 5, mai: 5,
  jun: 6, june: 6, juin: 6,
  jul: 7, july: 7, juil: 7, juillet: 7,
  aug: 8, august: 8, aou: 8, aout: 8,
  sep: 9, sept: 9, september: 9, septembre: 9,
  oct: 10, october: 10, octobre: 10,
  nov: 11, november: 11, novembre: 11,
  dec: 12, december: 12, decembre: 12,
};

const monthOf = (word: string): number | undefined =>
  MONTHS[word.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\.$/, "")];

/** A date-shaped text, before the column decides the order of day and month. */
export type DateShape =
  /** "03/01/2026", "3.1.26", "03-01-2026": a and b are day and month in some order. */
  | { kind: "numeric"; a: number; b: number; year: number }
  /** "2026-01-15", "12 Jan 2026", "Jan 12, 2026", "12 janv. 2026": no doubt about the order. */
  | { kind: "fixed"; day: number; month: number; year: number; iso: boolean };

const fullYear = (y: string) => (y.length === 4 ? Number(y) : Number(y) + (Number(y) < 70 ? 2000 : 1900));

export function dateShape(text: string): DateShape | null {
  const s = cleanText(text);
  // With dots, a 4-digit year only: "1.2.10" is a version or section number, not a date.
  let m = /^(\d{1,2})([/\-])(\d{1,2})\2(\d{4}|\d{2})$/.exec(s) ?? /^(\d{1,2})(\.)(\d{1,2})\.(\d{4})$/.exec(s);
  if (m) return { kind: "numeric", a: Number(m[1]), b: Number(m[3]), year: fullYear(m[4]) };
  m = /^(\d{4})([/\-.])(\d{1,2})\2(\d{1,2})$/.exec(s);
  if (m) return valid(Number(m[4]), Number(m[3]), Number(m[1])) ? { kind: "fixed", day: Number(m[4]), month: Number(m[3]), year: Number(m[1]), iso: true } : null;
  m = /^(\d{1,2})(?:er)?\.? ([\p{L}]{3,9}\.?),? (\d{4})$/u.exec(s);
  if (m) {
    const month = monthOf(m[2]);
    return month && valid(Number(m[1]), month, Number(m[3])) ? { kind: "fixed", day: Number(m[1]), month, year: Number(m[3]), iso: false } : null;
  }
  m = /^([\p{L}]{3,9}\.?) (\d{1,2}),? (\d{4})$/u.exec(s);
  if (m) {
    const month = monthOf(m[1]);
    return month && valid(Number(m[2]), month, Number(m[3])) ? { kind: "fixed", day: Number(m[2]), month, year: Number(m[3]), iso: false } : null;
  }
  return null;
}

function valid(day: number, month: number, year: number): boolean {
  if (month < 1 || month > 12 || day < 1 || year < 1900 || year > 9999) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Which orders a numeric date allows. */
function orders(d: Extract<DateShape, { kind: "numeric" }>): { dmy: boolean; mdy: boolean } {
  return { dmy: valid(d.a, d.b, d.year), mdy: valid(d.b, d.a, d.year) };
}

/** The order of day and month a set of cells settles ("13/01/2026" can only be day first), or null. */
export function decideDateOrder(texts: Iterable<string>): DateOrder | null {
  let dmy = 0;
  let mdy = 0;
  for (const t of texts) {
    const d = dateShape(t);
    if (d?.kind !== "numeric") continue;
    const o = orders(d);
    if (o.dmy && !o.mdy) dmy++;
    else if (o.mdy && !o.dmy) mdy++;
  }
  return dmy > mdy ? "dmy" : mdy > dmy ? "mdy" : null;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const EPOCH = Date.UTC(1899, 11, 30);

export function parseDate(text: string, order: DateOrder): Extract<CellValue, { kind: "date" }> | null {
  const d = dateShape(text);
  if (!d) return null;
  let day: number;
  let month: number;
  let format: string;
  if (d.kind === "numeric") {
    [day, month] = order === "dmy" ? [d.a, d.b] : [d.b, d.a];
    if (!valid(day, month, d.year)) return null;
    format = order === "dmy" ? "dd/mm/yyyy" : "mm/dd/yyyy";
  } else {
    ({ day, month } = d);
    format = d.iso ? "yyyy-mm-dd" : "d mmm yyyy";
  }
  const year = d.year;
  let serial = Math.round((Date.UTC(year, month - 1, day) - EPOCH) / 86_400_000);
  // The 1900 system counts a 29 February 1900 that never was: days before March 1900 are one less.
  if (serial < 61) serial -= 1;
  return {
    kind: "date",
    serial,
    format,
    iso: `${pad(year, 4)}-${pad(month)}-${pad(day)}`,
  };
}

/* --------------------------------------------------------------------------------------------- */
/* Cells and columns                                                                              */

/** A number in parentheses with no decimals and at most three digits: an equation or note number. */
const EQUATION_NUMBER = /^\(\d{1,3}[a-z]?\)$/;

/** Shaped like a number or a date (detection: a table needs such a column). Equation numbers do not count. */
export function looksNumeric(text: string): boolean {
  const s = cleanText(text);
  if (!s || EQUATION_NUMBER.test(s)) return false;
  if (dateShape(s)) return true;
  const shape = numberShape(s);
  return !!shape && !!(readCore(shape.core, ".") || readCore(shape.core, ","));
}

/** How a column reads its cells. */
export interface ColumnRule extends Required<NumberOptions> {
  /** Null: nothing in the document decides it; numbers that read two ways stay text. */
  mark: DecimalMark | null;
  order: DateOrder;
}

/**
 * The rule of a column from its cells, falling back on what the document (or, last, the language of
 * the page) says when the column alone does not decide.
 */
export function columnRule(texts: string[], fallback: { mark: DecimalMark | null; order: DateOrder }): ColumnRule {
  const mark = decideMark(texts) ?? fallback.mark;
  const order = decideDateOrder(texts) ?? fallback.order;
  const shapes = texts.map(numberShape).filter((x): x is NumberShape => !!x);
  const group = shapes.some((sh) => !!readCore(sh.core, mark ?? ".")?.grouped && (!!mark || !!readCore(sh.core, ",")));
  // Parentheses mean "negative" only where the column writes no minus sign of its own (a column with
  // "-0.210" and "(0.045)" holds standard errors); a parenthesised percentage only among money.
  const parens = !shapes.some((sh) => sh.negative && !sh.parens);
  const parensPercent = parens && (group || shapes.some((sh) => !!sh.currency));
  return { mark, order, group, parens, parensPercent };
}

/** A cell's value: a date, a number, or text (always text with `numbers` off). */
export function cellValue(text: string, rule: ColumnRule | null): CellValue {
  const t = cleanText(text);
  if (rule && t && !EQUATION_NUMBER.test(t)) {
    const date = parseDate(t, rule.order);
    if (date) return date;
    const n = parseNumber(t, rule.mark, rule);
    if (n) return n;
  }
  return { kind: "text", text: t };
}

/** Starts like a formula in a spreadsheet that reads CSV ("=", "+", "-", "@", tab, carriage return). */
export const FORMULA_START = /^[=+\-@\t\r]/;
