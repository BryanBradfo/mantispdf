import { readRange, type Range } from "./sheet";

/** What a formula works with; null for an empty cell. */
export type Scalar = number | string | boolean | null;
/** A cell that holds an error (`#N/A`). */
export class ErrorValue {
  constructor(readonly code: string) {}
  toString(): string {
    return this.code;
  }
}
export type Value = Scalar | ErrorValue;
/** Cells of a range, in order. The same range is one and the same list for every cell of a rule. */
type Result = Value | Value[];

/** The formula uses something not read here: its rule is left out, and counted. */
export class Unsupported extends Error {}
/** The formula's own error (`#DIV/0!`...): a condition that has one does not hold. */
class Failed extends Error {
  constructor(readonly code = "#VALUE!") {
    super(code);
  }
}

export interface Context {
  /** The cell the formula is worked out for, and the one it was written for. */
  row: number;
  column: number;
  baseRow: number;
  baseColumn: number;
  cell(row: number, column: number): Value;
  /** The rows and columns in use: a reference to whole columns stops there. */
  used: Range;
  /** Steps left before giving up. */
  budget: { left: number };
  /** What was read and worked out over ranges, kept from one cell to the next. */
  memory: Memory;
}
export class Memory {
  readonly ranges = new Map<string, Value[]>();
  readonly results = new Map<string, Scalar>();
  readonly counts = new Map<Value[], Map<string, number>>();
  readonly ids = new Map<Value[], number>();
  /** Cells held in `ranges`. */
  held = 0;
}
const MOST_HELD = 2_000_000;

type Token = { k: "num" | "str" | "op" | "name" | "ref"; s: string };

function tokens(source: string): Token[] {
  const out: Token[] = [];
  const re = /\s*(?:(\d+\.?\d*(?:E[+-]?\d+)?|\.\d+)(?![\d:])|"((?:[^"]|"")*)"|(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+)(?![\w(!.])|([A-Z_][\w.]*)|(<>|<=|>=|[-+*/^&=<>(),%;]))/iy;
  while (re.lastIndex < source.trimEnd().length) {
    const m = re.exec(source);
    if (!m) throw new Unsupported(source);
    if (m[1] !== undefined) out.push({ k: "num", s: m[1] });
    else if (m[2] !== undefined) out.push({ k: "str", s: m[2].replace(/""/g, '"') });
    else if (m[3] !== undefined) out.push({ k: "ref", s: m[3].toUpperCase() });
    else if (m[4] !== undefined) out.push({ k: "name", s: m[4].toUpperCase() });
    else out.push({ k: "op", s: m[5] });
  }
  return out;
}
const parsed = new Map<string, Token[]>();

const number = (v: Scalar): number => {
  if (typeof v === "number") return v;
  if (v === null) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = v.trim() === "" ? NaN : Number(v);
  if (Number.isNaN(n)) throw new Failed();
  return n;
};
const text = (v: Scalar): string => (v === null ? "" : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : String(v));
export const truth = (v: Scalar): boolean => (typeof v === "string" ? v.toUpperCase() === "TRUE" : Boolean(v));

/** -1, 0 or 1, as a spreadsheet orders values: numbers, then text (case left out), then true and false. */
export function compare(a: Scalar, b: Scalar): number {
  if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  const rank = (v: Scalar) => (typeof v === "number" ? 0 : typeof v === "string" ? 1 : 2);
  if (rank(a) !== rank(b)) return Math.sign(rank(a) - rank(b));
  const [x, y] = typeof a === "string" ? [a.toLowerCase(), String(b).toLowerCase()] : [Number(a), Number(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}
const holds = (op: string, d: number) => ({ "=": d === 0, "<>": d !== 0, "<": d < 0, ">": d > 0, "<=": d <= 0, ">=": d >= 0 })[op]!;

/** Whether a text, in small letters, is like a pattern where * and ? stand for others, and ~ takes that from the next sign. */
export function like(text: string, pattern: string): boolean {
  const signs: { c: string; wild: boolean }[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const kept = pattern[i] === "~" && /[*?~]/.test(pattern[i + 1] ?? "");
    if (kept) i++;
    signs.push({ c: pattern[i], wild: !kept && /[*?]/.test(pattern[i]) });
  }
  let [t, p, star, from] = [0, 0, -1, 0];
  while (t < text.length) {
    const s = signs[p];
    if (s?.wild && s.c === "*") [star, from] = [p++, t];
    else if (s && (s.wild || s.c === text[t])) [t, p] = [t + 1, p + 1];
    else if (star >= 0) [p, t] = [star + 1, ++from];
    else return false;
  }
  while (signs[p]?.wild && signs[p].c === "*") p++;
  return p === signs.length;
}
const same = (v: Value) => `${typeof v}/${String(v).toLowerCase()}`;

/** The test a COUNTIF criterion stands for: ">5", "abc*", 12. */
function criterion(c: Scalar): (v: Value) => boolean {
  const m = /^(<>|<=|>=|=|<|>)?([^]*)$/.exec(text(c))!;
  const [op, rest] = [m[1] ?? "=", m[2]];
  if (rest !== "" && !Number.isNaN(Number(rest))) return (v) => (typeof v === "number" ? holds(op, compare(v, Number(rest))) : op === "<>");
  const pattern = rest.toLowerCase();
  const fits = (v: Value) => like((v instanceof ErrorValue ? v.code : text(v)).toLowerCase(), pattern);
  return (v) => (op === "=" ? fits(v) && (rest !== "" || v === null) : op === "<>" ? !fits(v) : typeof v === "string" && holds(op, compare(v, rest)));
}

/** Works a formula out; meant for the conditions of conditional formatting. */
export function evaluate(source: string, ctx: Context): Scalar {
  let list = parsed.get(source);
  if (!list) {
    list = tokens(source.replace(/^=/, ""));
    if (parsed.size > 1000) parsed.clear();
    parsed.set(source, list);
  }
  const all = list;
  let at = 0;
  const peek = (s: string) => all[at]?.k === "op" && all[at].s === s;
  const eat = (s: string) => peek(s) && ++at > 0;
  const need = (s: string) => {
    if (!eat(s)) throw new Unsupported(source);
  };
  const one = (v: Result): Scalar => {
    if (Array.isArray(v)) {
      if (v.length !== 1) throw new Unsupported(source);
      v = v[0];
    }
    if (v instanceof ErrorValue) throw new Failed(v.code);
    return v;
  };
  const shift = (ref: string): Range => {
    const g = readRange(ref);
    if (!g) throw new Unsupported(source);
    const [a, b = a] = ref.split(":");
    const move = (v: number, part: string, by: number, letters: boolean) => {
      const m = /^(\$?)([A-Z]*)(\$?)(\d*)$/.exec(part)!;
      const [held, there] = letters ? [m[1], m[2]] : [m[2] ? m[3] : m[1], m[4]];
      return held || !there ? v : v + by;
    };
    const [dr, dc] = [ctx.row - ctx.baseRow, ctx.column - ctx.baseColumn];
    const out = { r1: move(g.r1, a, dr, false), c1: move(g.c1, a, dc, true), r2: move(g.r2, b, dr, false), c2: move(g.c2, b, dc, true) };
    if (out.r1 < 0 || out.c1 < 0) throw new Failed();
    return out;
  };
  const values = (ref: string): Value[] => {
    const g = shift(ref);
    if (!ref.includes(":")) return [ctx.cell(g.r1, g.c1)];
    const [r2, c2] = [Math.min(g.r2, ctx.used.r2), Math.min(g.c2, ctx.used.c2)];
    const { memory } = ctx;
    const key = `${g.r1}/${g.c1}/${r2}/${c2}`;
    const known = memory.ranges.get(key);
    if (known) return known;
    if ((ctx.budget.left -= Math.max(0, r2 - g.r1 + 1) * Math.max(0, c2 - g.c1 + 1)) < 0) throw new Unsupported("too long");
    const out: Value[] = [];
    for (let r = g.r1; r <= r2; r++) for (let c = g.c1; c <= c2; c++) out.push(ctx.cell(r, c));
    if (memory.held + out.length <= MOST_HELD) {
      memory.held += out.length;
      memory.ranges.set(key, out);
      memory.ids.set(out, memory.ids.size);
    }
    return out;
  };

  const call = (name: string): Result => {
    if (name === "ROW" || name === "COLUMN") {
      const ref = all[at]?.k === "ref" ? shift(all[at++].s) : undefined;
      need(")");
      return name === "ROW" ? (ref?.r1 ?? ctx.row) + 1 : (ref?.c1 ?? ctx.column) + 1;
    }
    const args: Result[] = [];
    const errors: unknown[] = [];
    if (!eat(")")) {
      do {
        // An argument may fail and be asked about: ISERROR, IFERROR.
        const from = at;
        try {
          args.push(peek(",") || peek(")") ? null : expression());
          errors.push(undefined);
        } catch (e) {
          if (!(e instanceof Failed)) throw e;
          at = from;
          for (let depth = 0; at < all.length; at++) {
            if (depth === 0 && (peek(",") || peek(")"))) break;
            if (peek("(")) depth++;
            if (peek(")")) depth--;
          }
          args.push(null);
          errors.push(e);
        }
      } while (eat(","));
      need(")");
    }
    // The error an argument comes to, if any.
    const wrong = (i: number): string | undefined => {
      if (errors[i] instanceof Failed) return (errors[i] as Failed).code;
      const v = args[i];
      const single = Array.isArray(v) && v.length === 1 ? v[0] : v;
      return single instanceof ErrorValue ? single.code : undefined;
    };
    if (name === "ISERROR") return wrong(0) !== undefined;
    if (name === "ISERR") return wrong(0) !== undefined && wrong(0) !== "#N/A";
    if (name === "ISNA") return wrong(0) === "#N/A";
    if (name === "IFERROR" || name === "IFNA") {
      if (wrong(0) === undefined || (name === "IFNA" && wrong(0) !== "#N/A")) {
        if (errors[0]) throw errors[0];
        return args[0];
      }
      if (errors[1]) throw errors[1];
      return args[1];
    }
    if ((name === "ISNUMBER" || name === "ISTEXT" || name === "ISBLANK") && wrong(0) !== undefined) return false;
    const a = (i: number) => {
      if (errors[i]) throw errors[i];
      return one(args[i] ?? null);
    };
    if (name === "IF") return truth(a(0)) ? a(1) : args.length > 2 ? a(2) : false;
    const failed = errors.find((e) => e !== undefined);
    if (failed) throw failed;
    // Over ranges, the same question comes back for every cell of the rule.
    const over = /^(SUM|MAX|MIN|AVERAGE|COUNT|COUNTA|COUNTBLANK|COUNTIF)$/.test(name) && args.some((v) => Array.isArray(v) && v.length > 1);
    if (over) {
      const { memory } = ctx;
      const [cells, c] = args;
      const wanted = name === "COUNTIF" ? one(c ?? null) : null;
      if (Array.isArray(cells) && memory.ids.has(cells) && name === "COUNTIF" && wanted !== null && !(typeof wanted === "string" && (wanted === "" || /[*?~<>=]/.test(wanted) || !Number.isNaN(Number(wanted))))) {
        let counts = memory.counts.get(cells);
        if (!counts) {
          memory.counts.set(cells, (counts = new Map()));
          for (const v of cells) counts.set(same(v), (counts.get(same(v)) ?? 0) + 1);
        }
        return counts.get(same(wanted)) ?? 0;
      }
      const ids = args.map((v) => (Array.isArray(v) ? (v.length === 1 ? same(v[0]) : memory.ids.get(v)) : same(v)));
      if (ids.every((id) => id !== undefined)) {
        const key = `${name}(${ids.join("|")})`;
        let v = memory.results.get(key);
        if (v === undefined) {
          spend(args);
          v = one(work(name));
          if (memory.results.size < 200_000) memory.results.set(key, v);
        }
        return v;
      }
      spend(args);
    }
    return work(name);

    function spend(lists: Result[]): void {
      if ((ctx.budget.left -= lists.reduce((n: number, v) => n + (Array.isArray(v) ? v.length : 1), 0)) < 0) throw new Unsupported("too long");
    }
    function work(name: string): Result {
    const flat = args.flat() as Value[];
    const sound = (): Scalar[] => flat.map((v) => one(v));
    const list = () => args.flatMap((v) => (Array.isArray(v) ? v.filter((x) => (x instanceof ErrorValue ? one(x) : x) !== null && typeof x === "number") as number[] : [number(one(v))]));
    const day = (v: Scalar) => new Date((Math.floor(number(v)) - 25_569) * 86_400_000);
    switch (name) {
      case "AND": return sound().filter((v) => v !== null).every(truth);
      case "OR": return sound().some(truth);
      case "XOR": return sound().filter(truth).length % 2 === 1;
      case "NOT": return !truth(a(0));
      case "TRUE": return true;
      case "FALSE": return false;
      case "MOD": {
        const [n, d] = [number(a(0)), number(a(1))];
        if (d === 0) throw new Failed();
        return n - d * Math.floor(n / d);
      }
      case "ABS": return Math.abs(number(a(0)));
      case "INT": return Math.floor(number(a(0)));
      case "ROUND": return Math.sign(number(a(0))) * Math.round(Math.abs(number(a(0))) * 10 ** number(a(1))) / 10 ** number(a(1));
      case "ISEVEN": return Math.trunc(number(a(0))) % 2 === 0;
      case "ISODD": return Math.trunc(number(a(0))) % 2 !== 0;
      case "ISBLANK": return a(0) === null;
      case "ISNUMBER": return typeof a(0) === "number";
      case "ISTEXT": return typeof a(0) === "string";
      case "LEN": return text(a(0)).length;
      case "TRIM": return text(a(0)).trim().replace(/ +/g, " ");
      case "UPPER": return text(a(0)).toUpperCase();
      case "LOWER": return text(a(0)).toLowerCase();
      case "LEFT": return text(a(0)).slice(0, args.length > 1 ? number(a(1)) : 1);
      case "RIGHT": {
        const n = args.length > 1 ? number(a(1)) : 1;
        return n > 0 ? text(a(0)).slice(-n) : "";
      }
      case "MID": return text(a(0)).slice(number(a(1)) - 1, number(a(1)) - 1 + number(a(2)));
      case "EXACT": return text(a(0)) === text(a(1));
      case "SEARCH": case "FIND": {
        const [what, where] = name === "FIND" ? [text(a(0)), text(a(1))] : [text(a(0)).toLowerCase(), text(a(1)).toLowerCase()];
        const i = where.indexOf(what, args.length > 2 ? number(a(2)) - 1 : 0);
        if (i < 0) throw new Failed();
        return i + 1;
      }
      case "VALUE": return number(a(0));
      case "SUM": return list().reduce((s, v) => s + v, 0);
      case "MAX": return list().reduce((m, v, i) => (i === 0 ? v : Math.max(m, v)), 0);
      case "MIN": return list().reduce((m, v, i) => (i === 0 ? v : Math.min(m, v)), 0);
      case "AVERAGE": {
        const found = list();
        if (found.length === 0) throw new Failed();
        return found.reduce((s, v) => s + v, 0) / found.length;
      }
      case "COUNT": return flat.filter((v) => typeof v === "number").length;
      case "COUNTA": return flat.filter((v) => v !== null).length;
      case "COUNTBLANK": return flat.filter((v) => v === null || v === "").length;
      case "COUNTIF": return [args[0]].flat().filter(criterion(a(1))).length;
      case "TODAY": return Math.floor((Date.now() - new Date().getTimezoneOffset() * 60_000) / 86_400_000) + 25_569;
      case "NOW": return (Date.now() - new Date().getTimezoneOffset() * 60_000) / 86_400_000 + 25_569;
      case "DATE": return Date.UTC(number(a(0)), number(a(1)) - 1, number(a(2))) / 86_400_000 + 25_569;
      case "YEAR": return day(a(0)).getUTCFullYear();
      case "MONTH": return day(a(0)).getUTCMonth() + 1;
      case "DAY": return day(a(0)).getUTCDate();
      case "WEEKDAY": {
        const [d, type] = [day(a(0)).getUTCDay(), args.length > 1 ? number(a(1)) : 1];
        return type === 1 ? d + 1 : type === 2 ? ((d + 6) % 7) + 1 : type === 3 ? (d + 6) % 7 : ((d - (type - 10) + 7) % 7) + 1;
      }
      default: throw new Unsupported(name);
    }
    }
  };

  const primary = (): Result => {
    const t = all[at++];
    if (!t || --ctx.budget.left < 0) throw new Unsupported(source);
    if (t.k === "num") return Number(t.s);
    if (t.k === "str") return t.s;
    if (t.k === "ref") return values(t.s);
    if (t.k === "name") {
      if (eat("(")) return call(t.s);
      if (t.s === "TRUE" || t.s === "FALSE") return t.s === "TRUE";
      throw new Unsupported(t.s);
    }
    if (t.s === "(") {
      const v = expression();
      need(")");
      return v;
    }
    // The sign goes before the power: -2^2 is 4 here.
    if (t.s === "-") return -number(one(postfix(primary())));
    if (t.s === "+") return postfix(primary());
    throw new Unsupported(source);
  };
  const postfix = (v: Result): Result => {
    while (eat("%")) v = number(one(v)) / 100;
    return v;
  };
  const power = (): Result => {
    let v = postfix(primary());
    while (eat("^")) v = number(one(v)) ** number(one(postfix(primary())));
    return v;
  };
  const chain = (next: () => Result, ops: string[], apply: (op: string, a: Scalar, b: Scalar) => Scalar) => (): Result => {
    let v = next();
    for (let op = ops.find(peek); op; op = ops.find(peek)) {
      at++;
      v = apply(op, one(v), one(next()));
    }
    return v;
  };
  const product = chain(power, ["*", "/"], (op, a, b) => {
    if (op === "/" && number(b) === 0) throw new Failed();
    return op === "*" ? number(a) * number(b) : number(a) / number(b);
  });
  const sum = chain(product, ["+", "-"], (op, a, b) => (op === "+" ? number(a) + number(b) : number(a) - number(b)));
  const joined = chain(sum, ["&"], (_, a, b) => text(a) + text(b));
  const expression = chain(joined, ["=", "<>", "<=", ">=", "<", ">"], (op, a, b) => holds(op, compare(a, b)));
  const v = one(expression());
  if (at !== all.length) throw new Unsupported(source);
  return v;
}

/** A condition: false when the formula itself fails. */
export function test(source: string, ctx: Context): boolean {
  try {
    return truth(evaluate(source, ctx));
  } catch (e) {
    if (e instanceof Failed) return false;
    throw e;
  }
}
/** A formula's value, or undefined when it fails. */
export function valueOf(source: string, ctx: Context): Scalar | undefined {
  try {
    return evaluate(source, ctx);
  } catch (e) {
    if (e instanceof Failed) return undefined;
    throw e;
  }
}
