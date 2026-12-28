import type { Theme } from "../pptx/theme";
import type { El } from "../pptx/xml";
import { attr, overPara, readPara, readRun, type ParaProps, type RunProps } from "./props";

export interface Props {
  p: ParaProps;
  r: RunProps;
}

/** One table style and those it is based on, the most basic first. */
export interface TableStyle {
  layers: El[];
}

/** Properties that a paragraph style and a character style turn on together cancel out. */
const TOGGLES = ["bold", "italic", "caps", "smallCaps", "strike", "hidden"] as const;

export class Styles {
  private readonly byId = new Map<string, El>();
  private readonly defaults: Props;
  private readonly cache = new Map<string, Props>();
  readonly defaultPara: string | undefined;
  private readonly defaultTable: string | undefined;

  constructor(
    root: El | undefined,
    private readonly theme: Theme,
  ) {
    for (const s of root?.all("style") ?? []) {
      const id = attr(s, "styleId");
      if (id !== undefined && !this.byId.has(id)) this.byId.set(id, s);
    }
    const first = (type: string) => [...this.byId].find(([, s]) => attr(s, "type") === type && /^(1|true|on)$/.test(attr(s, "default") ?? ""))?.[0];
    this.defaultPara = first("paragraph");
    this.defaultTable = first("table");
    const d = root?.at("docDefaults");
    this.defaults = { p: readPara(d?.at("pPrDefault", "pPr"), theme), r: { size: 10, ...(root ? {} : { ascii: "Calibri", size: 11 }), ...readRun(d?.at("rPrDefault", "rPr"), theme) } };
  }

  /** The style and its ancestors, the most basic first. */
  private chain(id: string | undefined): El[] {
    const out: El[] = [];
    for (let el = id === undefined ? undefined : this.byId.get(id); el && !out.includes(el) && out.length < 50; el = this.byId.get(attr(el.at("basedOn")) ?? "")) out.unshift(el);
    return out;
  }

  name(id: string | undefined): string {
    return attr((id === undefined ? undefined : this.byId.get(id))?.at("name")) ?? "";
  }

  /** What the style itself says, ancestors included. */
  own(id: string | undefined): Props {
    const key = id ?? "";
    let out = this.cache.get(key);
    if (!out) {
      out = { p: {}, r: {} };
      for (const s of this.chain(id)) out = { p: overPara(out.p, readPara(s.at("pPr"), this.theme)), r: { ...out.r, ...readRun(s.at("rPr"), this.theme) } };
      this.cache.set(key, out);
    }
    return out;
  }

  para(id: string | undefined): string | undefined {
    return id !== undefined && this.byId.has(id) ? id : this.defaultPara;
  }

  /** Paragraph properties under the paragraph's own: defaults, table style, numbering, paragraph style. */
  paragraph(id: string | undefined, table: Props | undefined, numbering: ParaProps | undefined): ParaProps {
    // The list comes in where the style names it: over what that style is based on, under what it says itself.
    const chain = this.chain(id).map((s) => readPara(s.at("pPr"), this.theme));
    const at = numbering ? Math.max(0, chain.map((p) => p.numId !== undefined).lastIndexOf(true)) : 0;
    const layers = numbering ? [...chain.slice(0, at), numbering, ...chain.slice(at)] : [this.own(id).p];
    return [...(table ? [table.p] : []), ...layers].reduce(overPara, this.defaults.p);
  }

  run(paraId: string | undefined, charId: string | undefined, table: Props | undefined, direct: RunProps): RunProps {
    const [para, char] = [this.own(paraId).r, charId === undefined ? {} : this.own(charId).r];
    const base: RunProps = { ...this.defaults.r, ...table?.r, ...para, ...char };
    for (const t of TOGGLES) if (char[t] && (para[t] ?? table?.r[t])) base[t] = false;
    return { ...base, ...direct };
  }

  table(id: string | undefined): TableStyle {
    return { layers: this.chain(id !== undefined && this.byId.has(id) ? id : this.defaultTable) };
  }
}
