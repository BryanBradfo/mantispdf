import type { FontManifest } from "../fonts/manifest";
import { Canvas, type Writer } from "../pptx/canvas";
import { hex } from "../pptx/colour";
import { FontBook } from "../pptx/fonts";
import { FontLoadError, OfficePackage, PptxError } from "../pptx/package";
import { Pictures, type Deck, type Decoder } from "../pptx/render";
import { Theme } from "../pptx/theme";
import { El } from "../pptx/xml";
import { Drawings } from "./drawing";
import type { FlowEnv } from "./flow";
import { Formula } from "./math";
import type { Block, Note } from "./model";
import { Numbering } from "./numbering";
import { marginParts, Pager, type HeaderKind, type LaidPage } from "./pager";
import { attr, flag, twips } from "./props";
import { Reader, type Source } from "./reader";
import { readSetup } from "./section";
import type { Place } from "./sink";
import { Styles } from "./styles";

export interface WordTools {
  writer: Writer;
  manifest: FontManifest;
  font: (file: string) => Promise<Uint8Array>;
  decode: Decoder;
  progress?: (done: number, total: number) => void;
}

export interface WordReport {
  pages: number;
  pictures: number;
  shapes: number;
  /** Fonts replaced by one of other widths: lines may break elsewhere. */
  fonts: string[];
  /** Characters no font has. */
  missing: string[];
  /** Tracked changes, shown as if accepted. */
  changes: boolean;
}

/** Newer drawings read here; for the others the file's own older version is drawn. */
const KNOWN = new Set(["wps", "wpg", "wpc", "wp14", "w14", "w15", "a14"]);

export async function docxToPdf(data: Uint8Array, tools: WordTools): Promise<{ pdf: Uint8Array; report: WordReport }> {
  const pkg = new OfficePackage(data, (name) => KNOWN.has(name));
  const main = pkg.relOfType("", "officeDocument") ?? (pkg.has("word/document.xml") ? "word/document.xml" : undefined);
  const root = main ? pkg.part(main) : undefined;
  const body = root?.at("body");
  if (!main || root?.name !== "document" || !body) throw new PptxError("notPptx");

  const part = (type: string): El | undefined => {
    const path = pkg.relOfType(main, type);
    return path ? pkg.part(path) : undefined;
  };
  const settings = part("settings");
  const theme = new Theme(part("theme"));
  const styles = new Styles(part("styles"), theme);
  const losses = { pictures: 0, shapes: 0 };
  const doc: Source = { pkg, theme, styles, numbering: new Numbering(part("numbering"), theme, (id) => styles.own(id).p.numId), settings, main, losses, changes: 0 };

  const notes = new Map<string, Map<string, El>>();
  const noteBlocks = (id: string, end: boolean, mark: string): Block[] => {
    const type = end ? "endnotes" : "footnotes";
    let list = notes.get(type);
    if (!list) notes.set(type, (list = new Map((part(type)?.all(end ? "endnote" : "footnote") ?? []).map((n) => [attr(n, "id") ?? "", n]))));
    return new Reader(doc, pkg.relOfType(main, type) ?? main, mark).read(list.get(id));
  };
  const sections = new Reader(doc, main, "", noteBlocks).sections(body);
  addEndnotes(sections);

  const canvas = new Canvas(tools.writer);
  const fonts = new FontBook(tools.writer, tools.manifest, (file) =>
    tools.font(file).catch((e: unknown) => {
      throw e instanceof FontLoadError ? e : new FontLoadError(String(e));
    }),
  );
  const map = settings?.at("clrSchemeMapping");
  const deck: Deck = { pkg, canvas, fonts, pictures: new Pictures(pkg, canvas, fonts, tools.decode, losses), losses, defaults: undefined, tableStyles: undefined, width: 612, height: 792, pages: new Map() };
  const compat = settings?.at("compat")?.all("compatSetting").find((c) => attr(c, "name") === "compatibilityMode");
  // A file that says nothing comes from another program, which follows the current rules.
  const modern = compat ? Number(attr(compat)) >= 15 : !settings?.at("compat")?.kids.length;
  const env: FlowEnv = {
    canvas, fonts, theme, styles,
    tab: Math.max(1, twips(settings?.at("defaultTabStop")) ?? 36),
    pitch: 0,
    values: { page: 1, pages: 1, sectionPages: 1 },
    places: new Map(),
    asks: { page: false, pages: false },
    fullBreaks: !flag(settings?.at("compat", "doNotExpandShiftReturn")),
    modern,
    gridInTables: flag(settings?.at("compat", "adjustLineHeightInTable")) ?? false,
    shrink: modern ? 0.2 : 0,
    drawing: async (el, p) => drawings.read(el, p),
    math: (el, r, display) => Formula.lay(el, r, env, theme, display),
  };
  const drawings = new Drawings(doc, deck, env, map && mapping(map));

  const setups = sections.map((s) => readSetup(s.props, theme));
  const refs = marginParts(sections.map((s) => s.props));
  const rels = pkg.rels(main);
  const margins = new Map<string, Block[]>();
  const margin = (section: number, foot: boolean, kind: HeaderKind) => {
    const target = rels.get(refs(section, foot, kind) ?? "")?.target;
    if (target === undefined) return undefined;
    let blocks = margins.get(target);
    if (!blocks) margins.set(target, (blocks = new Reader(doc, target).read(pkg.part(target))));
    return { part: target, blocks };
  };
  const showsBackground = flag(settings?.at("displayBackgroundShape")) ?? false;
  const background = showsBackground ? hex(attr(root.at("background"), "color")) : undefined;

  // Page numbers written in the text are only known once it is laid out: then once more with them.
  const start = tools.writer.paragraph_count();
  let pages: LaidPage[] = [];
  let headings: { title: string; level: number; place: Place }[] = [];
  let sectionPages: number[] = [];
  for (let pass = 0; pass < 3; pass++) {
    if (pass > 0) tools.writer.forget_paragraphs(start);
    const pager = new Pager({
      env, margin, background, sectionPages, evenOdd: flag(settings?.at("evenAndOddHeaders")) ?? false, mirror: flag(settings?.at("mirrorMargins")) ?? false,
      sections: sections.map((section, i) => ({ section, setup: setups[i] })),
      progress: (n) => tools.progress?.(n, 0),
    });
    const marks = new Map<string, Place & { label: string }>();
    headings = [];
    const before = { pages: env.values.pages, places: [...env.places].map(([n, p]) => `${n}/${p.label}`).join(), sections: sectionPages.join() };
    pages = await pager.lay(marks, headings);
    env.places = marks;
    env.values = { ...env.values, pages: pages.length };
    sectionPages = pager.sectionPages;
    const after = [...marks].map(([n, p]) => `${n}/${p.label}`).join();
    if (!env.asks.pages || (pass > 0 && before.pages === pages.length && before.places === after && before.sections === sectionPages.join())) break;
  }

  canvas.heights = pages.map((p) => p.height);
  for (const [i, page] of pages.entries()) {
    tools.progress?.(i, pages.length);
    canvas.begin(page.width, page.height, page.label);
    env.values = { ...env.values, page: i + 1 };
    await page.sink.draw(canvas);
  }
  for (const { title, level, place } of headings) tools.writer.add_bookmark(title.slice(0, 200), level, place.page, pages[place.page].height - place.y);
  tools.progress?.(pages.length, pages.length);
  const missing = new Set([...fonts.missing, ...tools.writer.missing()]);
  return { pdf: tools.writer.finish(), report: { pages: pages.length, ...losses, fonts: [...fonts.replaced].sort(), missing: [...missing], changes: doc.changes > 0 } };
}

/** `clrSchemeMapping` with the names drawings use. */
function mapping(el: El): El {
  const names: Record<string, string> = { dark1: "dk1", light1: "lt1", dark2: "dk2", light2: "lt2", accent1: "accent1", accent2: "accent2", accent3: "accent3", accent4: "accent4", accent5: "accent5", accent6: "accent6", hyperlink: "hlink", followedHyperlink: "folHlink" };
  const attrs: Record<string, string> = {};
  for (const [key, v] of Object.entries(el.attrs)) {
    const name = key.replace(/^w:/, "");
    const to = Object.prototype.hasOwnProperty.call(names, v) ? names[v] : undefined;
    if (to) attrs[{ t1: "tx1", t2: "tx2", hyperlink: "hlink", followedHyperlink: "folHlink" }[name] ?? name] = to;
  }
  return new El(el.name, attrs);
}

/** The endnotes follow the text, under a short line. */
function addEndnotes(sections: { blocks: Block[] }[]): void {
  const found: Note[] = [];
  const visit = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.kind === "p") for (const i of b.inlines) if (i.kind === "note" && i.note.end) found.push(i.note);
      if (b.kind === "tbl") for (const r of b.rows) for (const c of r.cells) visit(c.blocks);
    }
  };
  for (const s of sections) visit(s.blocks);
  if (found.length === 0) return;
  const last = sections[sections.length - 1].blocks;
  last.push({ kind: "p", p: { keepNext: true, before: 6, after: 4 }, style: undefined, mark: { size: 6 }, inlines: [{ kind: "drawing", part: "", r: { size: 6 }, el: SEPARATOR }] });
  for (const n of found) last.push(...n.blocks);
}
const SEPARATOR = new El("pict", {}, [new El("rect", { "o:hr": "t", style: "width:144pt;height:.5pt", fillcolor: "black" })]);
