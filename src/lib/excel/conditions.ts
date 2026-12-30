import { mix, type Colour } from "../pptx/colour";
import { El } from "../pptx/xml";
import { compare, ErrorValue, Memory, test, Unsupported, valueOf, type Context, type Value } from "./formula";
import { inside, readRanges, type Range } from "./sheet";
import type { Partial, Styles } from "./styles";

/** What the rules of a cell add to its style. */
export interface Outcome {
  changes: Partial[];
  /** Ground of a colour scale. */
  scale?: Colour;
  /** `zero`: where bars start, to show between negative and positive ones. */
  bar?: { from: number; to: number; zero: number; colour: Colour; graded: boolean; back: boolean; edge?: Colour; axis?: Colour };
  icon?: { set: string; index: number; of: number };
  /** The bar or icon stands alone. */
  bare?: boolean;
}

interface Rule {
  el: El;
  type: string;
  ranges: Range[];
  priority: number;
  /** What newer programs add to a data bar. */
  more?: El;
  change?: Partial;
  /** Worked out once for all the cells of the rule. */
  numbers?: number[];
  counts?: Map<string, number>;
  average?: { mean: number; spread: number };
  /** Its answer for the cells asked about. */
  answers: Map<number, boolean>;
  budget: { left: number };
  dead?: boolean;
}
/** What one rule may read, and all of them: formulas over ranges take time. */
const PER_RULE = 30_000_000;
const PER_SHEET = 200_000_000;

export interface Source {
  cell(row: number, column: number): Value;
  /** Every filled cell of a range. */
  each(range: Range, visit: (value: Value) => void): void;
  used: Range;
}

const EMPTY: Outcome = { changes: [] };
const key = (v: Value) => `${typeof v}/${String(v).toLowerCase()}`;
const flag = (el: El, name: string, fallback: boolean) => el.bool(name) ?? fallback;

/** A newer rule as an older one is written: formulas and thresholds without their `f`. */
function plain(rule: El): El {
  const convert = (el: El): El => {
    const f = el.at("f")?.text;
    if (el.name === "cfvo" && f !== undefined) return new El(el.name, { ...el.attrs, val: f });
    return new El(el.name, el.attrs, el.kids.map(convert));
  };
  const formulas = rule.all("f").map((f) => Object.assign(new El("formula", {}), { text: f.text }));
  return new El(rule.name, rule.attrs, [...formulas, ...rule.kids.filter((k) => k.name !== "f").map(convert)]);
}

/** The conditional formatting of a sheet. */
export class Conditions {
  private readonly rules: Rule[] = [];
  /** Rules that could not be worked out. */
  lost = 0;
  private readonly memory = new Memory();
  private spent = 0;

  constructor(
    root: El,
    private readonly styles: Styles,
    private readonly source: Source,
  ) {
    for (const block of root.all("conditionalFormatting")) {
      const ranges = readRanges(block.str("sqref"));
      if (ranges.length > 0) for (const el of block.all("cfRule")) this.rules.push({ el, type: el.str("type") ?? "", ranges, priority: el.num("priority") ?? 1e9, change: styles.change(el.num("dxfId")), answers: new Map(), budget: { left: PER_RULE } });
    }
    // Newer rules, and what they add to the older ones, stand apart at the end of the sheet.
    for (const ext of root.at("extLst")?.all("ext") ?? [])
      for (const block of ext.at("conditionalFormattings")?.all("conditionalFormatting") ?? []) {
        const ranges = readRanges(block.at("sqref")?.text);
        for (const raw of block.all("cfRule")) {
          const id = raw.str("id");
          const known = id && this.rules.find((r) => r.el.at("extLst")?.all("ext").some((e) => e.at("id")?.text.trim() === id));
          if (known) known.more = raw.at("dataBar");
          else if (ranges.length > 0 && raw.str("type")) {
            const el = plain(raw);
            const change = raw.at("dxf");
            this.rules.push({ el, type: el.str("type") ?? "", ranges, priority: el.num("priority") ?? 1e9, change: change && styles.partial(change), more: raw.at("dataBar"), answers: new Map(), budget: { left: PER_RULE } });
          }
        }
      }
    this.rules.sort((a, b) => a.priority - b.priority);
  }

  get any(): boolean {
    return this.rules.length > 0;
  }
  at(row: number, column: number): Outcome {
    let out: Outcome | undefined;
    for (const rule of this.rules) {
      if (rule.dead || !rule.ranges.some((g) => inside(g, row, column))) continue;
      try {
        const v = this.source.cell(row, column);
        const { type, el } = rule;
        if (type === "colorScale" || type === "dataBar" || type === "iconSet") {
          if (typeof v !== "number") continue;
          out ??= { changes: [] };
          if (type === "colorScale") out.scale ??= this.scale(rule, v, row, column);
          else if (type === "dataBar") {
            out.bar ??= this.bar(rule, v, row, column);
            if (!flag(el.at("dataBar")!, "showValue", true)) out.bare = true;
          } else {
            out.icon ??= this.icon(rule, v, row, column);
            if (!flag(el.at("iconSet")!, "showValue", true)) out.bare = true;
          }
          continue;
        }
        const place = row * 16_384 + column;
        let yes = rule.answers.get(place);
        if (yes === undefined) {
          const { left } = rule.budget;
          yes = this.holds(rule, v, row, column);
          rule.answers.set(place, yes);
          if ((this.spent += left - rule.budget.left) > PER_SHEET) throw new Unsupported("too long");
        }
        if (!yes) continue;
        out ??= { changes: [] };
        if (rule.change) out.changes.push(rule.change);
        if (el.bool("stopIfTrue")) break;
      } catch (e) {
        if (!(e instanceof Unsupported)) throw e;
        rule.dead = true;
        this.lost++;
      }
    }
    return out ?? EMPTY;
  }

  private context(rule: Rule, row: number, column: number): Context {
    const { source, memory } = this;
    return { row, column, baseRow: Math.min(...rule.ranges.map((g) => g.r1)), baseColumn: Math.min(...rule.ranges.map((g) => g.c1)), cell: source.cell, used: source.used, budget: rule.budget, memory };
  }

  private numbers(rule: Rule): number[] {
    if (!rule.numbers) {
      const list: number[] = (rule.numbers = []);
      for (const g of rule.ranges) this.source.each(g, (v) => typeof v === "number" && list.push(v));
      list.sort((a, b) => a - b);
    }
    return rule.numbers;
  }

  private holds(rule: Rule, v: Value, row: number, column: number): boolean {
    const { el, type } = rule;
    const ctx = this.context(rule, row, column);
    const formulas = el.all("formula").map((f) => f.text);
    const wrong = v instanceof ErrorValue;
    const text = v === null || wrong ? "" : String(v).toLowerCase();
    const wanted = (el.str("text") ?? "").toLowerCase();
    switch (type) {
      case "expression": return formulas[0] !== undefined && test(formulas[0], ctx);
      case "cellIs": {
        if (wrong) return false;
        const [a, b] = formulas.map((f) => valueOf(f, ctx));
        if (a === undefined) return false;
        const d = compare(v, a);
        const op = el.str("operator") ?? "equal";
        // An empty cell only equals nothing.
        if (v === null && !/^(equal|notEqual)$/.test(op)) return false;
        switch (op) {
          case "equal": return v === null ? a === "" || a === null : d === 0;
          case "notEqual": return d !== 0;
          case "lessThan": return d < 0;
          case "lessThanOrEqual": return d <= 0;
          case "greaterThan": return d > 0;
          case "greaterThanOrEqual": return d >= 0;
          case "between": case "notBetween": {
            if (b === undefined) return false;
            const [low, high] = compare(a, b) <= 0 ? [a, b] : [b, a];
            return (compare(v, low) >= 0 && compare(v, high) <= 0) === (op === "between");
          }
        }
        throw new Unsupported(op);
      }
      case "containsText": return wanted ? text.includes(wanted) : test(formulas[0] ?? "", ctx);
      case "notContainsText": return wanted ? !text.includes(wanted) : test(formulas[0] ?? "", ctx);
      case "beginsWith": return wanted ? text.startsWith(wanted) : test(formulas[0] ?? "", ctx);
      case "endsWith": return wanted ? text.endsWith(wanted) : test(formulas[0] ?? "", ctx);
      case "containsBlanks": return !wrong && text.trim() === "";
      case "notContainsBlanks": return text.trim() !== "";
      case "containsErrors": return wrong;
      case "notContainsErrors": return !wrong;
      case "duplicateValues": case "uniqueValues": {
        if (v === null) return false;
        if (!rule.counts) {
          const counts = (rule.counts = new Map<string, number>());
          for (const g of rule.ranges) this.source.each(g, (x) => x !== null && counts.set(key(x), (counts.get(key(x)) ?? 0) + 1));
        }
        return (rule.counts.get(key(v)) ?? 0) > 1 === (type === "duplicateValues");
      }
      case "top10": {
        if (typeof v !== "number") return false;
        const list = this.numbers(rule);
        const rank = el.num("rank") ?? 10;
        const n = Math.min(list.length, el.bool("percent") ? Math.max(1, Math.floor((list.length * rank) / 100)) : rank);
        return n > 0 && (el.bool("bottom") ? v <= list[n - 1] : v >= list[list.length - n]);
      }
      case "aboveAverage": {
        if (typeof v !== "number") return false;
        const list = this.numbers(rule);
        if (!rule.average) {
          const mean = list.reduce((s, x) => s + x, 0) / list.length;
          rule.average = { mean, spread: (el.num("stdDev") ?? 0) * Math.sqrt(list.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, list.length - 1)) };
        }
        const { mean, spread } = rule.average;
        const above = flag(el, "aboveAverage", true);
        const edge = above ? mean + spread : mean - spread;
        return (el.bool("equalAverage") ?? false) && v === edge ? true : above ? v > edge : v < edge;
      }
      case "timePeriod": return formulas[0] !== undefined && test(formulas[0], ctx);
    }
    throw new Unsupported(type);
  }

  /** The number a threshold (`cfvo`) stands for. */
  private threshold(rule: Rule, el: El, row: number, column: number): number {
    const list = this.numbers(rule);
    const [least, most] = [list[0], list[list.length - 1]];
    const raw = el.str("val") ?? "0";
    const v = Number.isFinite(Number(raw)) && raw.trim() !== "" ? Number(raw) : Number(valueOf(raw, this.context(rule, row, column)) ?? 0);
    switch (el.str("type")) {
      case "min": case "autoMin": return least;
      case "max": case "autoMax": return most;
      case "percent": return least + ((most - least) * v) / 100;
      case "percentile": {
        const at = (Math.min(100, Math.max(0, v)) / 100) * (list.length - 1);
        const low = Math.floor(at);
        return list[low] + ((list[low + 1] ?? list[low]) - list[low]) * (at - low);
      }
      default: return v;
    }
  }

  private scale(rule: Rule, v: number, row: number, column: number): Colour | undefined {
    const el = rule.el.at("colorScale");
    const colours = el?.all("color").map((c) => this.styles.colour(c)) ?? [];
    const stops = (el?.all("cfvo") ?? []).map((t, i) => ({ at: this.threshold(rule, t, row, column), colour: colours[i] })).filter((s): s is { at: number; colour: Colour } => s.colour !== undefined);
    if (stops.length === 0) return undefined;
    if (v <= stops[0].at) return stops[0].colour;
    for (let i = 1; i < stops.length; i++) {
      const [a, b] = [stops[i - 1], stops[i]];
      if (v <= b.at) return b.at > a.at ? mix(a.colour, b.colour, (v - a.at) / (b.at - a.at)) : b.colour;
    }
    return stops[stops.length - 1].colour;
  }

  private bar(rule: Rule, v: number, row: number, column: number): Outcome["bar"] {
    const el = rule.el.at("dataBar");
    const { more } = rule;
    const back = v < 0;
    const own = this.styles.colour(el?.at("color") ?? more?.at("fillColor"));
    const less = more && more.bool("negativeBarColorSameAsPositive") !== true ? this.styles.colour(more.at("negativeFillColor")) : undefined;
    const colour = back ? (less ?? own) : own;
    const [a, b] = el?.all("cfvo") ?? [];
    if (!colour || !a || !b) return undefined;
    let [low, high] = [this.threshold(rule, a, row, column), this.threshold(rule, b, row, column)];
    // Bars start from zero, on both sides of it when there are negative numbers.
    if (/^(autoM|m)in$/.test(a.str("type") ?? "")) low = Math.min(0, low);
    if (/^(autoM|m)ax$/.test(b.str("type") ?? "")) high = Math.max(0, high);
    if (high <= low) return undefined;
    const at = (x: number) => Math.min(1, Math.max(0, (x - low) / (high - low)));
    const zero = at(0);
    const edge = more?.bool("border") ? this.styles.colour((back && more.at("negativeBorderColor")) || more.at("borderColor")) : undefined;
    const axis = more?.str("axisPosition") !== "none" && low < 0 && high > 0 ? this.styles.colour(more?.at("axisColor")) : undefined;
    return { from: Math.min(zero, at(v)), to: Math.max(zero, at(v)), zero, colour, graded: more?.bool("gradient") ?? true, back, edge, axis };
  }

  private icon(rule: Rule, v: number, row: number, column: number): Outcome["icon"] {
    const el = rule.el.at("iconSet");
    const steps = el?.all("cfvo") ?? [];
    if (!el || steps.length < 2) return undefined;
    let index = 0;
    steps.forEach((t, i) => {
      const edge = this.threshold(rule, t, row, column);
      if (i > 0 && (t.bool("gte") === false ? v > edge : v >= edge)) index = i;
    });
    if (el.bool("reverse")) index = steps.length - 1 - index;
    const own = el.bool("custom") ? el.all("cfIcon")[index] : undefined;
    const set = own?.str("iconSet") ?? el.str("iconSet") ?? "3TrafficLights1";
    return own ? { set, index: own.num("iconId") ?? 0, of: Number(set[0]) || 3 } : { set, index, of: steps.length };
  }
}
