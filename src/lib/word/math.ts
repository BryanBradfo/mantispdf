import { BLACK } from "../pptx/colour";
import { chain, scale, translate } from "../pptx/matrix";
import { Path } from "../pptx/path";
import type { Theme } from "../pptx/theme";
import { El } from "../pptx/xml";
import { readRun, type RunProps } from "./props";
import { phrase, type Box, type TextEnv } from "./text";

const FONT = "STIX Two Math";
/** Height of the fraction bar over the baseline, in em. */
const AXIS = 0.258;
const RULE = 0.066;

interface Style {
  /** Size of the letters. */
  size: number;
  /** 0 on the line, then 1 and 2 in scripts. */
  depth: number;
  /** A formula on its own line: large operators and full fractions. */
  display: boolean;
  r: RunProps;
}
const smaller = (s: Style): Style => ({ ...s, depth: Math.min(2, s.depth + 1), size: s.size * (s.depth === 0 ? 0.71 : s.depth === 1 ? 0.78 : 1), display: false });
const flat = (s: Style): Style => ({ ...s, display: false });

const EMPTY: Box = { width: 0, ascent: 0, descent: 0, paint: () => undefined };
const space = (width: number): Box => ({ ...EMPTY, width });

/** Boxes placed on one another: each at its own place, the baseline at 0 and y going down. */
function over(parts: { box: Box; x: number; y: number }[], width: number): Box {
  return {
    width,
    ascent: Math.max(0, ...parts.map((p) => p.box.ascent - p.y)),
    descent: Math.max(0, ...parts.map((p) => p.box.descent + p.y)),
    async paint(canvas, m) {
      for (const { box, x, y } of parts) await box.paint(canvas, chain(m, translate(x, y)));
    },
  };
}
function row(boxes: Box[]): Box {
  let x = 0;
  const parts = boxes.map((box) => {
    const part = { box, x, y: 0 };
    x += box.width;
    return part;
  });
  return over(parts, x);
}
function drawn(width: number, ascent: number, descent: number, s: Style, path: Path, stroke?: number): Box {
  const colour = s.r.colour ?? BLACK;
  return {
    width, ascent, descent,
    paint: (canvas, m) =>
      stroke === undefined
        ? canvas.fill(path.segments, m, { kind: "solid", colour }, { x: 0, y: -ascent, w: width, h: ascent + descent }, true)
        : canvas.stroke(path.segments, m, { paint: { kind: "solid", colour }, width: stroke, cap: 0, join: 0 }),
  };
}

/** Letters of formulas are slanted, by characters of their own. */
function slanted(text: string, bold: boolean, italic: boolean): string {
  return Array.from(text, (ch) => {
    const c = ch.codePointAt(0)!;
    const pick = (first: number, plain: number, it: number, bd: number, both: number) => String.fromCodePoint((italic ? (bold ? both : it) : bold ? bd : plain) + c - first);
    if (ch === "h" && italic && !bold) return "ℎ";
    if (c >= 0x41 && c <= 0x5a) return pick(0x41, 0x41, 0x1d434, 0x1d400, 0x1d468);
    if (c >= 0x61 && c <= 0x7a) return pick(0x61, 0x61, 0x1d44e, 0x1d41a, 0x1d482);
    if (c >= 0x391 && c <= 0x3a9) return pick(0x391, 0x391, 0x1d6e2, 0x1d6a8, 0x1d71c);
    if (c >= 0x3b1 && c <= 0x3c9) return pick(0x3b1, 0x3b1, 0x1d6fc, 0x1d6c2, 0x1d736);
    if (c >= 0x30 && c <= 0x39 && bold) return String.fromCodePoint(0x1d7ce + c - 0x30);
    if (ch === "-") return "−";
    if (ch === "*") return "∗";
    return ch;
  }).join("");
}

const RELATION = /^[=<>≤≥≠≈≡∼≃≅∝∈∉∋⊂⊃⊆⊇→←↔⇒⇐⇔↦≪≫≜≝⊢⊨∣∥⊥:]$/u;
const BINARY = /^[+−±∓×÷∗·⋅∘⊕⊗∩∪∧∨∖]$/u;
const LETTER = /^[\p{L}\p{M}]$/u;

export class Formula {
  private constructor(
    private readonly env: TextEnv,
    private readonly theme: Theme,
  ) {}

  static async lay(el: El, r: RunProps, env: TextEnv, theme: Theme, display: boolean): Promise<Box | undefined> {
    const first = readRun(el.find("r")?.at("rPr"), theme);
    const size = first.size ?? r.size ?? 11;
    const box = await new Formula(env, theme).list(el, { size, depth: 0, display, r: { ...r, ...first, size } });
    return box.width > 0 ? box : undefined;
  }

  private glyphs(text: string, s: Style, face = FONT): Promise<Box> {
    return phrase(this.env, text, { ...s.r, ascii: face, eastAsia: s.r.eastAsia, size: s.size, bold: face === FONT ? false : s.r.bold, italic: face === FONT ? false : s.r.italic, vertical: undefined, spacing: 0, underline: undefined, highlight: undefined, shade: undefined }).then((b) => this.tight(b, text, s));
  }

  /** The room letters really take, which is less than that of a line. */
  private tight(b: Box, text: string, s: Style): Box {
    const tall = /[^acegmnopqrsuvwxyzαγεηικμνοπρστυφχψω𝑎𝑐𝑒𝑔𝑚𝑛𝑜𝑝𝑞𝑟𝑠𝑢𝑣𝑤𝑥𝑦𝑧,.…\s]/u.test(text);
    const deep = /[gjpqyQβγζημξρφχψ𝑓𝑔𝑗𝑝𝑞𝑦𝑄𝛽𝛾𝜁𝜂𝜇𝜉𝜌𝜑𝜒𝜓,;()[\]{}|∫∑∏]/u.test(text);
    return { ...b, ascent: s.size * (tall ? 0.72 : 0.48), descent: s.size * (deep ? 0.22 : 0.02) };
  }

  /** What an element holds, side by side. */
  private async list(el: El | undefined, s: Style): Promise<Box> {
    const boxes: Box[] = [];
    let before: "none" | "operator" | "other" = "none";
    for (const k of el?.kids ?? []) {
      if (k.name === "r") {
        const run = await this.run(k, s, before);
        boxes.push(...run.boxes);
        before = run.last ?? before;
        continue;
      }
      const box = await this.one(k, s);
      if (!box) continue;
      boxes.push(box);
      before = "other";
    }
    return row(boxes);
  }

  private async run(el: El, s: Style, before: "none" | "operator" | "other"): Promise<{ boxes: Box[]; last?: "operator" | "other" }> {
    // Two `rPr` stand in a run: the formula's own (style) and the text's.
    const all = el.all("rPr");
    const style = all.map((p) => p.at("sty")?.str("m:val")).find((v) => v !== undefined) ?? "i";
    const normal = all.some((p) => p.at("nor") !== undefined);
    const props = all.reduce<RunProps>((a, p) => ({ ...a, ...readRun(p, this.theme) }), {});
    const own: Style = { ...s, r: { ...s.r, ...props, size: s.r.size } };
    const text = el.kids.map((k) => (k.name === "t" ? k.text : k.name === "tab" ? " " : k.name === "sym" ? String.fromCharCode(parseInt(k.str("w:char") ?? "20", 16)) : "")).join("");
    if (text === "") return { boxes: [] };
    if (normal) return { boxes: [await this.glyphs(text, own, props.ascii ?? "Cambria")], last: "other" };
    const boxes: Box[] = [];
    let last = before;
    const shown = slanted(text, style === "b" || style === "bi", style === "i" || style === "bi");
    // Letters stay together, operators get room around them.
    for (const piece of shown.match(/[\p{L}\p{M}\p{N}.,!'′″ ]+|./gsu) ?? []) {
      const [relation, binary] = [RELATION.test(piece), BINARY.test(piece)];
      const room = (relation ? 0.28 : 0.22) * own.size;
      const spaced = (relation || (binary && last === "other")) && s.depth === 0;
      const box = await this.glyphs(piece, own);
      if (spaced) boxes.push(space(last === "none" ? 0 : room), box, space(room));
      else boxes.push(box);
      last = relation || binary || /^[([{]$/.test(piece) ? "operator" : "other";
      if (LETTER.test(piece)) last = "other";
    }
    return { boxes, last: last === "none" ? undefined : last };
  }

  private async one(el: El, s: Style): Promise<Box | undefined> {
    const pr = el.at(`${el.name}Pr`);
    const val = (name: string) => pr?.at(name)?.str("m:val");
    const on = (name: string) => pr?.at(name) !== undefined && !/^(0|off|false)$/.test(val(name) ?? "1");
    const part = (name: string, style: Style) => this.list(el.at(name), style);
    switch (el.name) {
      case "f": return this.fraction(await part("num", val("type") === "lin" ? s : s.display ? flat(s) : smaller(s)), await part("den", val("type") === "lin" ? s : s.display ? flat(s) : smaller(s)), val("type") ?? "bar", s);
      case "sSup": return this.scripts(await part("e", s), await part("sup", smaller(s)), undefined, s);
      case "sSub": return this.scripts(await part("e", s), undefined, await part("sub", smaller(s)), s);
      case "sSubSup": return this.scripts(await part("e", s), await part("sup", smaller(s)), await part("sub", smaller(s)), s);
      case "sPre": {
        const [sup, sub] = [await part("sup", smaller(s)), await part("sub", smaller(s))];
        const w = Math.max(sup.width, sub.width);
        const marks = this.scripts(EMPTY, { ...over([{ box: sup, x: w - sup.width, y: 0 }], w) }, { ...over([{ box: sub, x: w - sub.width, y: 0 }], w) }, s);
        return row([marks, await part("e", s)]);
      }
      case "rad": return this.root(await part("e", s), on("degHide") ? EMPTY : await part("deg", smaller(smaller(s))), s);
      case "nary": return this.operator(el, s, val, on);
      case "d": {
        const inner = await Promise.all(el.all("e").map((e) => this.list(e, s)));
        const [open, close, sep] = [val("begChr") ?? "(", val("endChr") ?? ")", val("sepChr") ?? "|"];
        const [up, down] = [Math.max(0.6 * s.size, ...inner.map((b) => b.ascent)), Math.max(0.15 * s.size, ...inner.map((b) => b.descent))];
        const out: Box[] = [await this.fence(open, up, down, s, true)];
        for (const [i, b] of inner.entries()) out.push(...(i > 0 ? [await this.fence(sep, up, down, s, true)] : []), b);
        return row([...out, await this.fence(close, up, down, s, false)]);
      }
      case "m": {
        const rows = await Promise.all(el.all("mr").map((r) => Promise.all(r.all("e").map((e) => this.list(e, flat(s))))));
        const aligns = (pr?.at("mcs")?.all("mc") ?? []).flatMap((c) => new Array<string>(Math.min(64, Math.max(1, Number(c.at("mcPr", "count")?.str("m:val")) || 1))).fill(c.at("mcPr", "mcJc")?.str("m:val") ?? "center"));
        return this.grid(rows, s, (c) => aligns[c] ?? "center", s.size);
      }
      case "eqArr": return this.array(el, s);
      case "func": {
        const [name, arg] = [await part("fName", s), await part("e", s)];
        return row([name, space(s.size * 0.17), arg]);
      }
      case "limLow": case "limUpp": {
        const [base, lim] = [await part("e", s), await part("lim", smaller(s))];
        return this.limits(base, el.name === "limUpp" ? lim : undefined, el.name === "limLow" ? lim : undefined, s);
      }
      case "acc": return this.accent(await part("e", s), val("chr") ?? "\u0302", s);
      case "bar": {
        const base = await part("e", s);
        const t = RULE * s.size;
        const y = val("pos") === "top" ? -base.ascent - 2 * t : base.descent + 2 * t;
        return over([{ box: base, x: 0, y: 0 }, { box: drawn(base.width, t, t, s, new Path().move(0, 0).line(base.width, 0), t), x: 0, y }], base.width);
      }
      case "groupChr": {
        const base = await part("e", s);
        const top = val("pos") === "top";
        const h = 0.22 * s.size;
        const w = base.width;
        const chr = val("chr") ?? "⏟";
        const path = new Path();
        const [a, b] = top ? [h, 0] : [0, h];
        if (/[⏞⏟{}︷︸]/u.test(chr)) path.move(0, a).curve(0, (a + b) / 2, 0, (a + b) / 2, h, (a + b) / 2).line(w / 2 - h, (a + b) / 2).curve(w / 2, (a + b) / 2, w / 2, (a + b) / 2, w / 2, b).curve(w / 2, (a + b) / 2, w / 2, (a + b) / 2, w / 2 + h, (a + b) / 2).line(w - h, (a + b) / 2).curve(w, (a + b) / 2, w, (a + b) / 2, w, a);
        else {
          path.move(0, h / 2).line(w, h / 2);
          if (/[→⟶⇒]/u.test(chr)) path.move(w - h / 2, 0).line(w, h / 2, w - h / 2, h);
          if (/[←⟵⇐]/u.test(chr)) path.move(h / 2, 0).line(0, h / 2, h / 2, h);
        }
        const mark = drawn(w, 0, h, s, path, RULE * s.size * 0.8);
        const gap = 0.08 * s.size;
        return over([{ box: base, x: 0, y: 0 }, { box: mark, x: 0, y: top ? -base.ascent - gap - h : base.descent + gap }], w);
      }
      case "borderBox": {
        const base = await part("e", s);
        const pad = 0.15 * s.size;
        const [w, up, down] = [base.width + 2 * pad, base.ascent + pad, base.descent + pad];
        const path = new Path();
        if (!on("hideTop")) path.move(0, -up).line(w, -up);
        if (!on("hideBot")) path.move(0, down).line(w, down);
        if (!on("hideLeft")) path.move(0, -up).line(0, down);
        if (!on("hideRight")) path.move(w, -up).line(w, down);
        return over([{ box: base, x: pad, y: 0 }, { box: drawn(w, up, down, s, path, RULE * s.size), x: 0, y: 0 }], w);
      }
      case "phant": {
        const base = await part("e", s);
        const shown = pr?.at("show") === undefined || on("show");
        return { ...base, ...(shown ? {} : { paint: () => undefined }), ...(on("zeroWid") ? { width: 0 } : {}), ...(on("zeroAsc") ? { ascent: 0 } : {}), ...(on("zeroDesc") ? { descent: 0 } : {}) };
      }
      case "box": return part("e", s);
      case "oMath": case "ins": case "moveTo": case "hyperlink": case "smartTag": return this.list(el, s);
      case "sdt": return this.list(el.at("sdtContent"), s);
      default: return undefined;
    }
  }

  private fraction(num: Box, den: Box, type: string, s: Style): Promise<Box> | Box {
    const t = RULE * s.size;
    if (type === "lin" || type === "skw") {
      const up = type === "skw" ? 0.35 * s.size : 0;
      const h = Math.max(num.ascent + up, den.ascent) + 0.1 * s.size;
      const w = h * 0.45;
      const slash = drawn(w, h, 0.15 * s.size, s, new Path().move(0, 0.15 * s.size).line(w, -h), t);
      return over([{ box: num, x: 0, y: -up }, { box: slash, x: num.width, y: 0 }, { box: den, x: num.width + w, y: up * 0.4 }], num.width + w + den.width);
    }
    const w = Math.max(num.width, den.width) + 0.16 * s.size;
    const axis = -AXIS * s.size;
    const gap = (s.display ? 0.2 : 0.12) * s.size;
    const side = 0.06 * s.size;
    const parts = [
      { box: num, x: side + (w - num.width) / 2, y: axis - t / 2 - gap - num.descent },
      { box: den, x: side + (w - den.width) / 2, y: axis + t / 2 + gap + den.ascent },
    ];
    if (type !== "noBar") parts.push({ box: drawn(w, 0, 0, s, new Path().move(0, 0).line(w, 0), t), x: side, y: axis });
    return over(parts, w + 2 * side);
  }

  private scripts(base: Box, sup: Box | undefined, sub: Box | undefined, s: Style): Box {
    const parts = [{ box: base, x: 0, y: 0 }];
    const x = base.width + 0.04 * s.size;
    let up = sup ? Math.max(0.36 * s.size, base.ascent - 0.35 * s.size, sup.descent + 0.2 * s.size) : 0;
    let down = sub ? Math.max(0.17 * s.size, base.descent + 0.05 * s.size) : 0;
    if (sup && sub) {
      // Both keep clear of each other.
      const lack = 0.16 * s.size - (up - sup.descent - (sub.ascent - down));
      if (lack > 0) [up, down] = [up + lack / 2, down + lack / 2];
    }
    if (sup) parts.push({ box: sup, x, y: -up });
    if (sub) parts.push({ box: sub, x, y: down });
    return over(parts, x + Math.max(sup?.width ?? 0, sub?.width ?? 0) + 0.04 * s.size);
  }

  private limits(base: Box, top: Box | undefined, bottom: Box | undefined, s: Style): Box {
    const w = Math.max(base.width, top?.width ?? 0, bottom?.width ?? 0);
    const gap = 0.12 * s.size;
    const at = (b: Box) => (w - b.width) / 2;
    return over(
      [{ box: base, x: at(base), y: 0 }, ...(top ? [{ box: top, x: at(top), y: -base.ascent - gap - top.descent }] : []), ...(bottom ? [{ box: bottom, x: at(bottom), y: base.descent + gap + bottom.ascent }] : [])],
      w,
    );
  }

  private root(e: Box, deg: Box, s: Style): Box {
    const t = RULE * s.size;
    const gap = 0.12 * s.size;
    const [up, down] = [Math.max(e.ascent, 0.5 * s.size) + gap + t, e.descent + 0.05 * s.size];
    const h = up + down;
    const lead = Math.max(0, deg.width - 0.25 * s.size);
    const w = 0.55 * s.size;
    const path = new Path().move(lead, down - h * 0.42).line(lead + w * 0.25, down - h * 0.5, lead + w * 0.6, down - t, lead + w, -up + t / 2, lead + w + e.width + 0.06 * s.size, -up + t / 2);
    const width = lead + w + e.width + 0.1 * s.size;
    return over([{ box: drawn(width, up, down, s, path, t), x: 0, y: 0 }, { box: e, x: lead + w, y: 0 }, { box: deg, x: 0, y: down - h * 0.55 - deg.descent }], width);
  }

  /** A sum, a product, an integral, with its limits over and under it or beside it. */
  private async operator(el: El, s: Style, val: (n: string) => string | undefined, on: (n: string) => boolean): Promise<Box> {
    const chr = val("chr") ?? "∫";
    const integral = /[∫∬∭∮∯∰]/u.test(chr);
    const grow = s.display ? (integral ? 1.9 : 1.45) : integral ? 1.25 : 1.05;
    const raw = await this.glyphs(chr, { ...s, size: s.size * grow });
    // Large signs stand on the axis.
    const [ga, gd] = integral ? [0.78, 0.24] : [0.72, 0.13];
    const middle = ((ga - gd) / 2) * s.size * grow;
    const shift = middle - AXIS * s.size;
    const sign = over([{ box: { ...raw, ascent: ga * s.size * grow, descent: gd * s.size * grow }, x: 0, y: shift }], raw.width);
    const sup = on("supHide") ? undefined : await this.list(el.at("sup"), smaller(s));
    const sub = on("subHide") ? undefined : await this.list(el.at("sub"), smaller(s));
    const beside = (val("limLoc") ?? (integral ? "subSup" : "undOvr")) === "subSup" || !s.display;
    const [a, b] = [sup && sup.width > 0 ? sup : undefined, sub && sub.width > 0 ? sub : undefined];
    const marked = beside ? this.scripts(sign, a, b, s) : this.limits(sign, a, b, s);
    return row([marked, space(0.14 * s.size), await this.list(el.at("e"), s)]);
  }

  /** A bracket as tall as what it holds. */
  private async fence(chr: string, up: number, down: number, s: Style, opens: boolean): Promise<Box> {
    if (chr === "" || chr === " ") return EMPTY;
    const axis = AXIS * s.size;
    // Same reach over and under the axis.
    const half = Math.max(up - axis, down + axis) + 0.06 * s.size;
    const [ascent, descent, h] = [half + axis, half - axis, 2 * half];
    if (h <= 1.05 * s.size) return this.glyphs(chr, s);
    const t = RULE * s.size;
    const side = 0.07 * s.size;
    const make = (w: number, path: Path, stroke?: number) => drawn(w, ascent, descent, s, path, stroke);
    const top = -ascent;
    const w = Math.min(0.55, 0.3 + 0.05 * (h / s.size)) * s.size;
    // Drawn as the opening one, and turned over for the other.
    const face = (x: number) => (mirrored ? w - x : x);
    const mirrored = /[)\]}⌉⌋⟩〉]/u.test(chr) || (!opens && !/[([{⌈⌊⟨〈|‖]/u.test(chr));
    switch (chr) {
      case "|": case "∣": return make(2 * side + t, new Path().move(side + t / 2, top).line(side + t / 2, descent), t);
      case "‖": case "∥": return make(2 * side + 4 * t, new Path().move(side + t / 2, top).line(side + t / 2, descent).move(side + 3.5 * t, top).line(side + 3.5 * t, descent), t);
      case "[": case "]": case "⌈": case "⌉": case "⌊": case "⌋": {
        const path = new Path();
        const [a, b] = [face(side + t / 2), face(w)];
        const [head, foot] = [!/[⌊⌋]/u.test(chr), !/[⌈⌉]/u.test(chr)];
        path.move(head ? b : a, top + t / 2);
        if (head) path.line(a, top + t / 2);
        path.line(a, descent - t / 2);
        if (foot) path.line(b, descent - t / 2);
        return make(w, path, t);
      }
      case "⟨": case "⟩": case "〈": case "〉": return make(w, new Path().move(face(w - side), top).line(face(side), top + h / 2, face(w - side), descent), t);
      case "(": case ")": {
        const thick = Math.min(0.12, 0.075 + 0.012 * (h / s.size)) * s.size;
        const [tip, belly] = [face(w - side), face(side - w * 0.12)];
        const inner = face(side - w * 0.12 + thick * 1.33);
        return make(w, new Path().move(tip, top).curve(belly, top + h * 0.25, belly, top + h * 0.75, tip, descent).curve(inner, top + h * 0.75, inner, top + h * 0.25, tip, top).close());
      }
      case "{": case "}": {
        const [a, mid, b] = [face(side), face(w / 2), face(w - side)];
        const k = Math.min(h * 0.2, 0.45 * s.size);
        const c = top + h / 2;
        return make(w, new Path().move(b, top).curve(mid, top, mid, top + k * 0.4, mid, top + k).line(mid, c - k).curve(mid, c - k * 0.4, mid, c, a, c).curve(mid, c, mid, c + k * 0.4, mid, c + k).line(mid, descent - k).curve(mid, descent - k * 0.4, mid, descent, b, descent), t * 1.3);
      }
      default: {
        const g = await this.glyphs(chr, s);
        const k = h / (0.95 * s.size);
        return { width: g.width, ascent, descent, paint: (canvas, m) => g.paint(canvas, chain(m, translate(0, descent - 0.2 * s.size * k), scale(1, k))) };
      }
    }
  }

  private async accent(base: Box, chr: string, s: Style): Promise<Box> {
    const t = RULE * s.size;
    const [w, mid] = [Math.min(base.width, 2.4 * s.size), base.width / 2];
    const y = -base.ascent - 0.1 * s.size;
    const [h, half] = [0.13 * s.size, Math.max(0.17 * s.size, Math.min(w * 0.42, 0.7 * s.size))];
    const path = new Path();
    let filled = false;
    switch (chr) {
      case "\u0302": case "^": path.move(mid - half, y).line(mid, y - h, mid + half, y); break;
      case "\u030c": path.move(mid - half, y - h).line(mid, y, mid + half, y - h); break;
      case "\u0303": case "~": path.move(mid - half, y).curve(mid - half * 0.4, y - 2 * h, mid + half * 0.3, y + h, mid + half, y - h); break;
      case "\u0304": case "\u0305": case "\u00af": path.move(0, y).line(base.width, y); break;
      case "\u0306": path.move(mid - half, y - h).curve(mid - half * 0.6, y + h * 0.4, mid + half * 0.6, y + h * 0.4, mid + half, y - h); break;
      case "\u20d7": case "\u20d1": path.move(mid - w / 2, y).line(mid + w / 2, y).move(mid + w / 2 - h, y - h * 0.7).line(mid + w / 2, y, mid + w / 2 - h, y + h * 0.7); break;
      case "\u0301": path.move(mid - h * 0.4, y).line(mid + h * 0.8, y - h * 1.3); break;
      case "\u0300": path.move(mid + h * 0.4, y).line(mid - h * 0.8, y - h * 1.3); break;
      case "\u0307": case "\u0308": case "\u20db": {
        filled = true;
        const dots = chr === "\u0307" ? [0] : chr === "\u0308" ? [-1, 1] : [-2, 0, 2];
        for (const d of dots) path.ellipse(mid + d * 0.12 * s.size, y - h * 0.3, 0.055 * s.size, 0.055 * s.size);
        break;
      }
      default: return base;
    }
    return over([{ box: base, x: 0, y: 0 }, { box: drawn(base.width, -y + h * 1.4, 0, s, path, filled ? undefined : t * 0.9), x: 0, y: 0 }], base.width);
  }

  private grid(rows: Box[][], s: Style, align: (c: number) => string, gap: number): Box {
    const count = Math.max(0, ...rows.map((r) => r.length));
    if (count === 0) return EMPTY;
    const widths = Array.from({ length: count }, (_, c) => Math.max(0, ...rows.map((r) => r[c]?.width ?? 0)));
    const lines = rows.map((r) => ({ up: Math.max(0.6 * s.size, ...r.map((b) => b.ascent)), down: Math.max(0.2 * s.size, ...r.map((b) => b.descent)) }));
    const lead = 0.25 * s.size;
    const tall = lines.reduce((h, l) => h + l.up + l.down, lead * (rows.length - 1));
    // The whole stands on the axis.
    let y = -tall / 2 - AXIS * s.size;
    const parts: { box: Box; x: number; y: number }[] = [];
    for (const [i, r] of rows.entries()) {
      y += lines[i].up;
      let x = 0;
      for (const [c, box] of r.entries()) {
        const slack = widths[c] - box.width;
        parts.push({ box, x: x + (align(c) === "left" ? 0 : align(c) === "right" ? slack : slack / 2), y });
        x += widths[c] + gap;
      }
      y += lines[i].down + lead;
    }
    return over(parts, widths.reduce((a, b) => a + b, gap * (count - 1)));
  }

  /** Equations one under the other, lined up at their "&" marks. */
  private async array(el: El, s: Style): Promise<Box> {
    const rows: Box[][] = [];
    for (const e of el.all("e")) {
      const parts: El[][] = [[]];
      for (const k of e.kids) {
        const t = k.name === "r" ? k.at("t") : undefined;
        if (!t?.text.includes("&")) {
          parts[parts.length - 1].push(k);
          continue;
        }
        for (const [i, text] of t.text.split("&").entries()) {
          if (i > 0) parts.push([]);
          if (text === "") continue;
          const copy = new El("t", {});
          copy.text = text;
          parts[parts.length - 1].push(new El("r", k.attrs, k.kids.map((c) => (c === t ? copy : c))));
        }
      }
      const cells: Box[] = [];
      for (const kids of parts) cells.push(await this.list(new El("e", {}, kids), s));
      rows.push(cells);
    }
    const marked = rows.some((r) => r.length > 1);
    return this.grid(rows, s, (c) => (!marked ? "left" : c % 2 === 0 ? "right" : "left"), 0);
  }
}
