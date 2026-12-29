/**
 * A small XML reader for Office files (there is no DOMParser in a worker). Names lose their prefix
 * (`a:off` and a strict file's own prefix both read `off`), attributes keep theirs (`r:id`).
 * `mc:AlternateContent` is resolved while reading: the Fallback when there is one (what programs that
 * do not know the newer feature must draw, usually a picture), else the first Choice. A reader that
 * draws some newer features itself names them in `knows`.
 */
export class El {
  text = "";
  constructor(
    readonly name: string,
    readonly attrs: Readonly<Record<string, string>>,
    readonly kids: El[] = [],
  ) {}

  /** The first child called `name`, or following a path of names. */
  at(...path: string[]): El | undefined {
    let el: El | undefined = this;
    for (const name of path) el = el?.kids.find((k) => k.name === name);
    return el;
  }
  all(name: string): El[] {
    return this.kids.filter((k) => k.name === name);
  }
  /** The first child whose name is one of `names`. */
  any(...names: string[]): El | undefined {
    return this.kids.find((k) => names.includes(k.name));
  }
  /** The first descendant called `name`. */
  find(name: string): El | undefined {
    for (const k of this.kids) {
      const hit = k.name === name ? k : k.find(name);
      if (hit) return hit;
    }
    return undefined;
  }
  str(attr: string): string | undefined {
    return this.attrs[attr];
  }
  num(attr: string): number | undefined {
    const raw = this.attrs[attr];
    if (raw === undefined || raw.trim() === "") return undefined;
    const v = Number(raw);
    return Number.isFinite(v) ? v : undefined;
  }
  /** Thousandths of a percent, or a strict file's "50%", as a fraction. */
  pct(attr: string): number | undefined {
    const raw = this.attrs[attr];
    if (raw?.endsWith("%")) {
      const v = Number(raw.slice(0, -1));
      return Number.isFinite(v) ? v / 100 : undefined;
    }
    const v = this.num(attr);
    return v === undefined ? undefined : v / 100_000;
  }
  bool(attr: string): boolean | undefined {
    const raw = this.attrs[attr];
    return raw === undefined ? undefined : raw === "1" || raw === "true" || raw === "on";
  }
}

const MAX_DEPTH = 400;
const MAX_ELEMENTS = 2_000_000;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, ref: string) => {
    if (ref[0] !== "#") return ENTITIES[ref] ?? whole;
    const cp = ref[1] === "x" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "";
  });
}

const local = (name: string) => name.slice(name.indexOf(":") + 1);
const isSpace = (c: string) => c === " " || c === "\n" || c === "\t" || c === "\r";

/** The attributes in a tag from `at`, in one pass whatever the tag holds. */
function attributes(tag: string, at: number): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  for (;;) {
    const eq = tag.indexOf("=", at);
    if (eq < 0) return out;
    let end = eq;
    while (end > at && isSpace(tag[end - 1])) end--;
    let start = end;
    while (start > at && !isSpace(tag[start - 1])) start--;
    let from = eq + 1;
    while (from < tag.length && isSpace(tag[from])) from++;
    const quote = tag[from];
    if (quote !== '"' && quote !== "'") {
      at = eq + 1;
      continue;
    }
    const to = tag.indexOf(quote, from + 1);
    if (to < 0) return out;
    if (end > start) out[tag.slice(start, end)] = decodeEntities(tag.slice(from + 1, to));
    at = to + 1;
  }
}

export function parseXml(source: string, knows: (requires: string) => boolean = () => false): El {
  const root = new El("", {});
  const stack: El[] = [root];
  let count = 0;
  let i = 0;
  const top = () => stack[stack.length - 1];
  const skipPast = (end: string, from: number) => {
    const at = source.indexOf(end, from);
    if (at < 0) throw new Error("Invalid XML");
    return at + end.length;
  };
  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt < 0) break;
    if (lt > i) top().text += decodeEntities(source.slice(i, lt));
    if (source.startsWith("<!--", lt)) i = skipPast("-->", lt);
    else if (source.startsWith("<![CDATA[", lt)) {
      i = skipPast("]]>", lt);
      top().text += source.slice(lt + 9, i - 3);
    } else if (source[lt + 1] === "?" || source[lt + 1] === "!") i = skipPast(">", lt);
    else if (source[lt + 1] === "/") {
      i = skipPast(">", lt);
      if (stack.length < 2) throw new Error("Invalid XML");
      const done = stack.pop()!;
      if (done.name === "AlternateContent") {
        const fallback = done.at("Fallback");
        const known = done.all("Choice").find((c) => (c.str("Requires") ?? "").split(/\s+/).every((r) => r !== "" && knows(r)));
        const pick = known ?? (fallback && fallback.kids.length > 0 ? fallback : done.at("Choice"));
        top().kids.push(...(pick?.kids ?? []));
      } else top().kids.push(done);
    } else {
      // A ">" may stand inside a quoted value.
      let end = lt + 1;
      let quote = "";
      for (; end < source.length; end++) {
        const c = source[end];
        if (quote) quote = c === quote ? "" : quote;
        else if (c === '"' || c === "'") quote = c;
        else if (c === ">") break;
      }
      if (end >= source.length) throw new Error("Invalid XML");
      const closed = source[end - 1] === "/";
      const tag = source.slice(lt + 1, closed ? end - 1 : end);
      const space = tag.search(/\s/);
      const el = new El(local(space > 0 ? tag.slice(0, space) : tag), attributes(tag, space > 0 ? space : tag.length));
      if (++count > MAX_ELEMENTS || stack.length > MAX_DEPTH) throw new Error("XML too large");
      if (closed) top().kids.push(el);
      else stack.push(el);
      i = end + 1;
    }
  }
  if (stack.length !== 1 || root.kids.length === 0) throw new Error("Invalid XML");
  return root.kids[0];
}
