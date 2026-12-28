import type { OfficePackage } from "../pptx/package";
import type { Theme } from "../pptx/theme";
import type { El } from "../pptx/xml";
import type { Block, Cell, Inline, Link, Note, PageField, Paragraph, Row, Section, Table } from "./model";
import { formatNumber, type Numbering } from "./numbering";
import { attr, flag, overPara, readPara, readRun, readShade, readSides, twips, type RunProps, type Side, type Sides } from "./props";
import type { Props, Styles } from "./styles";

/** What every part of a document shares. */
export interface Source {
  pkg: OfficePackage;
  theme: Theme;
  styles: Styles;
  numbering: Numbering;
  settings: El | undefined;
  main: string;
  losses: { pictures: number; shapes: number };
  /** Insertions, deletions and moves read as if they were accepted. */
  changes: number;
}

const MAX_TABLE_DEPTH = 40;
const PAGE_FIELDS: readonly string[] = ["PAGE", "NUMPAGES", "SECTIONPAGES", "PAGEREF"];

interface Field {
  code: string;
  state: "code" | "result";
  link?: Link;
  /** A page number of ours, its saved text being thrown away. */
  page?: Extract<Inline, { kind: "field" }>;
}

/** The words of a field code; quoted ones may hold spaces. */
const fieldWords = (code: string) => [...code.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2]));

const NUMBER_SWITCH: Record<string, string> = { arabic: "decimal", roman: "lowerRoman", ROMAN: "upperRoman", alphabetic: "lowerLetter", ALPHABETIC: "upperLetter", Ordinal: "ordinal", CardText: "cardinalText", OrdText: "ordinalText", ArabicDash: "numberInDash" };

const safeUrl = (url: string): Link | undefined => (/^(https?:\/\/|mailto:)/i.test(url.trim()) ? { url: url.trim() } : undefined);

/** Text and tables of one part (the body, a header, the notes), with every style worked out. */
export class Reader {
  private readonly fields: Field[] = [];
  private depth = 0;
  /** Inlines of a paragraph whose mark was deleted: they open the next one. */
  private carried: Inline[] = [];
  /** That paragraph, for when none follows. */
  private last?: Paragraph;
  /** Starts of fields without an end: they would hide all that follows. */
  private endless?: Set<El>;
  private counts = { note: 0, end: 0 };

  constructor(
    private readonly doc: Source,
    readonly part: string,
    /** Mark of the note being read. */
    private readonly mark = "",
    private readonly notes?: (id: string, end: boolean, mark: string) => Block[],
  ) {}

  /** Text whose paragraph mark was deleted stays a paragraph where nothing takes it. */
  private flush(add: (block: Block) => void): void {
    if (!this.last || !this.carried.some((i) => i.kind !== "bookmark")) return;
    add({ ...this.last, inlines: this.carried });
    this.carried = [];
  }

  private findEndless(holder: El): void {
    if (this.endless) return;
    const open: El[] = [];
    const visit = (e: El) => {
      for (const k of e.kids) {
        if (k.name === "fldChar") {
          const type = attr(k, "fldCharType");
          if (type === "begin") open.push(k);
          else if (type === "end") open.pop();
        } else if (!/^(del|moveFrom|drawing|pict|object)$/.test(k.name)) visit(k);
      }
    };
    visit(holder);
    this.endless = new Set(open);
  }

  sections(body: El): Section[] {
    this.findEndless(body);
    const out: Section[] = [];
    let blocks: Block[] = [];
    this.blocks(body, undefined, (b, sect) => {
      if (b) blocks.push(b);
      if (sect) {
        out.push({ props: sect, blocks });
        blocks = [];
      }
    });
    this.flush((b) => blocks.push(b));
    const last = body.at("sectPr");
    if (blocks.length > 0 || out.length === 0 || last) out.push({ props: last ?? out[out.length - 1]?.props, blocks });
    return out;
  }

  read(holder: El | undefined, table?: Props): Block[] {
    const out: Block[] = [];
    if (holder) {
      this.findEndless(holder);
      this.blocks(holder, table, (b) => b && out.push(b));
      this.flush((b) => out.push(b));
    }
    return out;
  }

  private blocks(holder: El, table: Props | undefined, add: (block: Block | undefined, sect?: El) => void): void {
    for (const el of holder.kids) {
      switch (el.name) {
        case "p": {
          const p = this.paragraph(el, table);
          const sect = el.at("pPr", "sectPr");
          if (p && sect && !p.label && p.inlines.every((i) => i.kind === "bookmark")) p.closes = true;
          add(p, sect);
          break;
        }
        case "tbl":
          this.flush(add);
          if (this.depth < MAX_TABLE_DEPTH) {
            this.depth++;
            const t = this.table(el);
            this.depth--;
            if (t) add(t);
          } else this.doc.losses.shapes++;
          break;
        case "sdt": {
          const content = el.at("sdtContent");
          if (content) this.blocks(content, table, add);
          break;
        }
        case "customXml": case "smartTag": case "ins": case "moveTo":
          this.blocks(el, table, add);
          break;
        case "oMathPara": case "oMath": {
          // A formula straight in the body, as some programs write it.
          const style = this.doc.styles.para(undefined);
          add({ kind: "p", p: this.doc.styles.paragraph(style, table, undefined), style, mark: this.doc.styles.run(style, undefined, table, {}), inlines: this.maths(el, {}) });
          break;
        }
        case "altChunk":
          this.doc.losses.shapes++;
          break;
      }
    }
  }

  private paragraph(el: El, table: Props | undefined): Paragraph | undefined {
    const { styles, numbering, theme } = this.doc;
    const pPr = el.at("pPr");
    const style = styles.para(attr(pPr?.at("pStyle")));
    const direct = readPara(pPr, theme);
    const styled = styles.own(style).p;
    const numId = direct.numId ?? styled.numId ?? table?.p.numId;
    const listed = numId !== undefined && numId !== "0";
    const level = direct.level ?? (listed ? numbering.levelOf(numId, style) : undefined) ?? styled.level ?? 0;
    const indents = listed ? numbering.indents(numId, level) : undefined;
    // A list named by the style gives way to the style's own indents; one named by the paragraph does not.
    const base = direct.numId === undefined ? styles.paragraph(style, table, indents) : overPara(styles.paragraph(style, table, undefined), indents ?? {});
    // Leaving a list leaves its indents too, unless the style has its own.
    const p = overPara(base, direct);
    const markPr = pPr?.at("rPr");
    const mark = styles.run(style, attr(markPr?.at("rStyle")), table, readRun(markPr, theme));

    const inlines = this.carried;
    this.carried = [];
    this.inlines(el, { style, table, out: inlines });
    this.last = { kind: "p", p, style, inlines, mark };
    if (markPr?.at("del") || markPr?.at("moveFrom")) {
      this.doc.changes++;
      this.carried = inlines;
      return undefined;
    }
    if (mark.hidden && !inlines.some((i) => i.kind !== "bookmark")) {
      this.carried = inlines;
      return undefined;
    }
    const label = listed && !mark.hidden ? numbering.next(numId, level) : undefined;
    if (label) label.run = { ...mark, underline: undefined, highlight: undefined, border: undefined, shade: undefined, ...label.run };
    return { kind: "p", p, style, inlines, mark, ...(label ? { label } : {}) };
  }

  private inlines(holder: El, at: { style: string | undefined; table: Props | undefined; out: Inline[]; link?: Link }): void {
    const { doc } = this;
    for (const el of holder.kids) {
      switch (el.name) {
        case "r":
          this.run(el, at);
          break;
        case "hyperlink": {
          const rel = doc.pkg.rels(this.part).get(el.str("r:id") ?? "");
          const anchor = attr(el, "anchor");
          const link = rel?.external ? safeUrl(rel.target) : anchor ? { anchor } : undefined;
          this.inlines(el, { ...at, link: link ?? at.link });
          break;
        }
        case "fldSimple": {
          const field = this.open(attr(el, "instr") ?? "", at.link);
          this.fields.push(field);
          if (!field.page) this.inlines(el, { ...at, link: field.link ?? at.link });
          else {
            const saved = el.find("t")?.text ?? "";
            const r = el.at("r");
            at.out.push({ ...field.page, r: this.style(r, at), saved });
          }
          this.fields.pop();
          break;
        }
        case "sdt": {
          const content = el.at("sdtContent");
          if (content) this.inlines(content, at);
          break;
        }
        case "ins": case "moveTo":
          doc.changes++;
          this.inlines(el, at);
          break;
        case "del": case "moveFrom":
          doc.changes++;
          break;
        case "smartTag": case "customXml": case "dir": case "bdo":
          this.inlines(el, at);
          break;
        case "oMath": case "oMathPara":
          at.out.push(...this.maths(el, this.style(undefined, at)));
          break;
        case "bookmarkStart": {
          const name = attr(el, "name");
          if (name) at.out.push({ kind: "bookmark", name, r: {} });
          break;
        }
      }
    }
  }

  private maths(el: El, r: RunProps): Inline[] {
    if (el.name === "oMath") return [{ kind: "math", el, r }];
    const align = el.at("oMathParaPr", "jc")?.str("m:val") ?? "centerGroup";
    return el.all("oMath").flatMap((m, i): Inline[] => [...(i > 0 ? [{ kind: "break", what: "line", r } as const] : []), { kind: "math", el: m, r, block: align }]);
  }

  private style(run: El | undefined, at: { style: string | undefined; table: Props | undefined }): RunProps {
    const rPr = run?.at("rPr");
    return this.doc.styles.run(at.style, attr(rPr?.at("rStyle")), at.table, readRun(rPr, this.doc.theme));
  }

  /** A field from its code: links and page numbers are ours, the others keep the text saved with them. */
  private open(code: string, link: Link | undefined): Field {
    const words = fieldWords(code);
    const name = (words[0] ?? "").toUpperCase();
    const out: Field = { code, state: "code" };
    if (name === "HYPERLINK") {
      const local = words.findIndex((w) => w === "\\l");
      const target = words[1] && !words[1].startsWith("\\") ? safeUrl(words[1]) : undefined;
      out.link = target ?? (local > 0 && words[local + 1] ? { anchor: words[local + 1] } : undefined);
    } else if (PAGE_FIELDS.includes(name)) {
      const format = words[words.indexOf("\\*") + 1];
      const known = words.includes("\\*") && Object.prototype.hasOwnProperty.call(NUMBER_SWITCH, format) ? NUMBER_SWITCH[format] : undefined;
      const target = name === "PAGEREF" ? (words[1] ?? "") : "";
      out.page = { kind: "field", field: name as PageField, target, format: known, saved: "", r: {}, link: link ?? (words.includes("\\h") && target ? { anchor: target } : undefined) };
    } else if ((name === "REF" || name === "NOTEREF") && words.includes("\\h") && words[1]) out.link = { anchor: words[1] };
    return out;
  }

  private run(el: El, at: { style: string | undefined; table: Props | undefined; out: Inline[]; link?: Link }): void {
    const { doc, fields } = this;
    const r = this.style(el, at);
    const muted = () => fields.some((f) => f.state === "code" || f.page !== undefined);
    const link = () => at.link ?? [...fields].reverse().find((f) => f.link)?.link;
    const add = (inline: Inline) => {
      const l = link();
      if (!muted() && (!r.hidden || inline.kind === "bookmark")) at.out.push(l && !inline.link ? { ...inline, link: l } : inline);
    };
    const text = (t: string, props = r) => {
      if (t) add({ kind: "text", text: t, r: props });
    };
    for (const k of el.kids) {
      switch (k.name) {
        case "t": {
          const t = k.str("xml:space") === "preserve" ? k.text : k.text.trim();
          const page = fields.find((f) => f.page !== undefined && f.state === "result")?.page;
          if (page) page.saved += t;
          text(t.replace(/[\r\n]+/g, " "));
          break;
        }
        case "tab": add({ kind: "tab", r }); break;
        case "ptab": add({ kind: "place", align: attr(k, "alignment") ?? "left", r }); break;
        case "cr": add({ kind: "break", what: "line", r }); break;
        case "br": {
          const type = attr(k, "type");
          add({ kind: "break", what: type === "page" || type === "column" ? type : "line", r });
          break;
        }
        case "noBreakHyphen": text("\u2011"); break;
        case "softHyphen": text("\u00ad"); break;
        case "sym": {
          const code = parseInt(attr(k, "char") ?? "", 16);
          if (code > 0 && code < 0xffff) text(String.fromCharCode(code), { ...r, ascii: attr(k, "font") ?? r.ascii });
          break;
        }
        case "pgNum": add({ kind: "field", field: "PAGE", target: "", saved: "", r }); break;
        case "footnoteRef": case "endnoteRef": text(this.mark); break;
        case "footnoteReference": case "endnoteReference": {
          const end = k.name === "endnoteReference";
          if (muted() || !this.notes) break;
          const custom = /^(1|true|on)$/.test(attr(k, "customMarkFollows") ?? "");
          const n = custom ? 0 : ++this.counts[end ? "end" : "note"];
          const pr = doc.settings?.at(end ? "endnotePr" : "footnotePr");
          const start = Number(attr(pr?.at("numStart")) ?? 1) || 1;
          const mark = custom ? "" : formatNumber(n + start - 1, attr(pr?.at("numFmt")) ?? (end ? "lowerRoman" : "decimal"));
          const note: Note = { end, blocks: this.notes(attr(k, "id") ?? "", end, mark) };
          add({ kind: "note", note, text: mark, r });
          break;
        }
        case "ruby":
          // The words themselves; the small reading over them is left out.
          for (const base of k.at("rubyBase")?.all("r") ?? []) this.run(base, at);
          doc.losses.shapes++;
          break;
        case "drawing": case "pict": case "object": add({ kind: "drawing", el: k, part: this.part, r }); break;
        case "instrText": {
          const f = fields[fields.length - 1];
          if (f?.state === "code") f.code += k.text;
          break;
        }
        case "fldChar": {
          const type = attr(k, "fldCharType");
          if (type === "begin") {
            const box = k.at("ffData", "checkBox");
            // A form's tick box has no text of its own.
            if (box) text((flag(box.at("checked")) ?? flag(box.at("default"))) ? "☒" : "☐");
            if (!this.endless?.has(k)) fields.push({ code: "", state: "code" });
          } else if (type === "separate" && fields.length > 0) {
            const f = fields[fields.length - 1];
            fields[fields.length - 1] = { ...this.open(f.code, link()), state: "result" };
            const page = fields[fields.length - 1].page;
            if (page) page.r = r;
          } else if (type === "end") {
            const f = fields.pop();
            if (!f) break;
            // A page number may have no saved text at all.
            const page = f.state === "code" ? this.open(f.code, link()).page : f.page;
            if (page) add({ ...page, r: page.r.size === undefined ? r : page.r });
          }
          break;
        }
      }
    }
  }

  private table(tbl: El): Table | undefined {
    const { styles, theme } = this.doc;
    const tblPr = tbl.at("tblPr");
    const styleId = attr(tblPr?.at("tblStyle"));
    const { layers } = styles.table(styleId);
    const holders = [...layers.map((l) => l.at("tblPr")), tblPr];
    const last = <T>(get: (el: El) => T | undefined): T | undefined => holders.reduce<T | undefined>((v, h) => (h && get(h)) ?? v, undefined);
    const size = (el: El | undefined, name = "w"): { value: number; pct: boolean } | undefined => {
      const type = attr(el, "type");
      const raw = attr(el, name);
      if (!el || raw === undefined || type === "auto" || type === "nil") return undefined;
      if (type === "pct" || raw.endsWith("%")) {
        const v = raw.endsWith("%") ? Number(raw.slice(0, -1)) / 100 : Number(raw) / 5000;
        return v > 0 ? { value: v, pct: true } : undefined;
      }
      const v = twips(el, name);
      return v !== undefined && v > 0 ? { value: v, pct: false } : undefined;
    };

    const look = tblPr?.at("tblLook");
    const bits = parseInt(attr(look) ?? "", 16);
    const wants = (name: string, bit: number, fallback: boolean) => {
      const own = attr(look, name);
      return own !== undefined ? /^(1|true|on)$/.test(own) : Number.isNaN(bits) ? fallback : (bits & bit) !== 0;
    };
    const on = { firstRow: wants("firstRow", 0x20, true), lastRow: wants("lastRow", 0x40, false), firstCol: wants("firstColumn", 0x80, true), lastCol: wants("lastColumn", 0x100, false), bandH: !wants("noHBand", 0x200, false), bandV: !wants("noVBand", 0x400, true) };
    const band = (name: string) => Math.max(1, last((h) => Number(attr(h.at(name))) || undefined) ?? 1);
    const [rowBand, colBand] = [band("tblStyleRowBandSize"), band("tblStyleColBandSize")];

    const trs: { tr: El; tcs: El[] }[] = [];
    const cellsOf = (holder: El): El[] => holder.kids.flatMap((k) => (k.name === "tc" ? [k] : k.name === "sdt" ? cellsOf(k.at("sdtContent") ?? k) : k.name === "customXml" || k.name === "ins" ? cellsOf(k) : []));
    const rowsOf = (holder: El): void => {
      for (const k of holder.kids) {
        if (k.name === "tr") {
          const trPr = k.at("trPr");
          if (trPr?.at("del")) this.doc.changes++;
          else if (!flag(trPr?.at("hidden"))) trs.push({ tr: k, tcs: cellsOf(k) });
        } else if (k.name === "sdt") rowsOf(k.at("sdtContent") ?? k);
        else if (k.name === "customXml") rowsOf(k);
      }
    };
    rowsOf(tbl);
    if (trs.length === 0) return undefined;

    const span = (tc: El) => Math.min(200, Math.max(1, Number(attr(tc.at("tcPr", "gridSpan"))) || 1));
    const before = (tr: El) => Math.min(200, Math.max(0, Number(attr(tr.at("trPr", "gridBefore"))) || 0));
    const grid = (tbl.at("tblGrid")?.all("gridCol") ?? []).map((c) => twips(c, "w") ?? 0);
    const columns = Math.min(1000, Math.max(...trs.map(({ tr, tcs }) => tcs.reduce((n, tc) => n + span(tc), before(tr)))));
    if (columns < 1) return undefined;

    const outer: Sides = holders.reduce<Sides>((a, h) => ({ ...a, ...readSides(h?.at("tblBorders"), theme) }), {});
    const margin = (holder: El | undefined, names: string[]): number | undefined => {
      const el = holder?.any(...names);
      return el && attr(el, "type") !== "pct" ? twips(el, "w") : undefined;
    };
    const SIDES = [["top"], ["right", "end"], ["bottom"], ["left", "start"]];
    const margins = SIDES.map((names, i) => last((h) => margin(h.at("tblCellMar"), names)) ?? (i % 2 ? 5.4 : 0));

    const conditional = layers.map((l) => new Map(l.all("tblStylePr").map((c) => [attr(c, "type") ?? "", c])));
    const rows: Row[] = [];
    /** Last cell that starts a vertical merge, by column. */
    const open: (Cell | undefined)[] = [];
    for (const [r, { tr, tcs }] of trs.entries()) {
      const trPr = tr.at("trPr");
      const row: Row = { cells: [], height: twips(trPr?.at("trHeight")) ?? 0, exact: attr(trPr?.at("trHeight"), "hRule") === "exact", header: flag(trPr?.at("tblHeader")) ?? false, whole: flag(trPr?.at("cantSplit")) ?? false };
      let col = before(tr);
      for (const tc of tcs) {
        const tcPr = tc.at("tcPr");
        const cols = Math.min(span(tc), columns - col);
        if (cols < 1) break;
        const at = { top: r === 0, bottom: r === trs.length - 1, left: col === 0, right: col + cols === columns };
        const [head, foot] = [on.firstRow && at.top, on.lastRow && at.bottom];
        const [lead, tail] = [on.firstCol && at.left, on.lastCol && at.right];
        const names = [
          "wholeTable",
          ...(on.bandV && !lead && !tail ? [`band${(Math.floor((col - (on.firstCol ? 1 : 0)) / colBand) % 2) + 1}Vert`] : []),
          ...(on.bandH && !head && !foot ? [`band${(Math.floor((r - (on.firstRow ? 1 : 0)) / rowBand) % 2) + 1}Horz`] : []),
          ...(lead ? ["firstCol"] : []), ...(tail ? ["lastCol"] : []), ...(head ? ["firstRow"] : []), ...(foot ? ["lastRow"] : []),
          ...(head && lead ? ["nwCell"] : []), ...(head && tail ? ["neCell"] : []), ...(foot && lead ? ["swCell"] : []), ...(foot && tail ? ["seCell"] : []),
        ];
        // Each style of the chain in full, the most basic first; in it the whole table, then its special parts.
        const parts = names.flatMap((n) => layers.flatMap((l, i) => (n === "wholeTable" ? [l] : []).concat(conditional[i].get(n) ?? []).map((el) => ({ n, el }))));
        const props = parts.reduce<Props>((a, { el }) => ({ p: overPara(a.p, readPara(el.at("pPr"), theme)), r: { ...a.r, ...readRun(el.at("rPr"), theme) } }), { p: {}, r: {} });

        // The four borders: the table's, then those of the parts of its style (seen from inside the part), then the cell's.
        const borders: Cell["borders"] = { top: at.top ? outer.top : outer.insideH, bottom: at.bottom ? outer.bottom : outer.insideH, left: at.left ? outer.left : outer.insideV, right: at.right ? outer.right : outer.insideV };
        const put = (side: keyof Cell["borders"], value: Side | undefined) => {
          if (value !== undefined) borders[side] = value;
        };
        for (const { n, el } of parts) {
          const s = readSides(el.at("tcPr", "tcBorders"), theme);
          if (!s) continue;
          const [wide, tall] = [/Row$|Horz$|^wholeTable$/.test(n), /Col$|Vert$|^wholeTable$/.test(n)];
          put("top", tall && !at.top ? s.insideH : s.top);
          put("bottom", tall && !at.bottom ? s.insideH : s.bottom);
          put("left", wide && !at.left ? s.insideV : s.left);
          put("right", wide && !at.right ? s.insideV : s.right);
        }
        const own = readSides(tcPr?.at("tcBorders"), theme) ?? {};
        for (const side of ["top", "right", "bottom", "left"] as const) put(side, own[side]);

        const shade = [...parts.map(({ el }) => el.at("tcPr", "shd")), tcPr?.at("shd")].reduce<Cell["shade"]>((v, s) => readShade(s, theme) ?? (s ? null : v), last((h) => readShade(h.at("shd"), theme)) ?? null);
        const merge = tcPr?.at("vMerge");
        const goesOn = merge !== undefined && attr(merge) !== "restart";
        const above = open[col];
        const cell: Cell = {
          col, cols, rows: 1, blocks: [], shade, borders, diagonals: [own.tl2br, own.tr2bl],
          margins: SIDES.map((s, i) => margin(tcPr?.at("tcMar"), s) ?? parts.reduce<number | undefined>((v, { el }) => margin(el.at("tcPr", "tcMar"), s) ?? v, undefined) ?? margins[i]) as Cell["margins"],
          align: attr(tcPr?.at("vAlign")) ?? parts.reduce<string | undefined>((v, { el }) => attr(el.at("tcPr", "vAlign")) ?? v, undefined) ?? "top",
          turn: { btLr: -90, tbRl: 90, tbRlV: 90, lrTbV: 0 }[attr(tcPr?.at("textDirection")) ?? ""] as Cell["turn"] ?? 0,
          width: size(tcPr?.at("tcW")),
        };
        const content = this.read(tc, props);
        if (goesOn && above && above.cols === cols) {
          above.rows++;
          cell.rows = 0;
        } else {
          cell.blocks = content;
          open[col] = merge ? cell : undefined;
        }
        for (let c = col + 1; c < col + cols; c++) open[c] = undefined;
        row.cells.push(cell);
        col += cols;
      }
      for (; col < columns; col++) open[col] = undefined;
      rows.push(row);
    }
    const spacing = last((h) => twips(h.at("tblCellSpacing"), "w"));
    return {
      kind: "tbl", rows, columns, grid: grid.length >= columns && grid.every((w) => w >= 0) && grid.some((w) => w > 0) ? grid.slice(0, columns) : [],
      fixed: last((h) => attr(h.at("tblLayout"), "type")) === "fixed", width: last((h) => size(h.at("tblW"))), align: last((h) => attr(h.at("jc"))) ?? "left",
      indent: last((h) => (attr(h.at("tblInd"), "type") === "pct" ? undefined : twips(h.at("tblInd"), "w"))) ?? 0, rtl: last((h) => flag(h.at("bidiVisual"))) ?? false, gap: 2 * (spacing ?? 0), place: tblPr?.at("tblpPr"), style: styleId,
    };
  }
}

