import { strToU8, zip, type AsyncZippable } from "fflate";

/**
 * A small WordprocessingML writer: the document model the converter builds, written as the minimum set
 * of parts Word and LibreOffice open without repair (content types, relationships, document, styles,
 * numbering, settings, an optional header and footer, media). Lengths in the model are in points.
 */

export interface DocRun {
  text: string;
  font?: string;
  bold?: boolean;
  italic?: boolean;
  /** Points. */
  size?: number;
  /** `rrggbb`. */
  color?: string;
  script?: "super" | "sub";
  /** A break before the text: "page", "column" or a line break. */
  breakBefore?: "page" | "column" | "line";
  /** Web address: consecutive runs with the same one form one hyperlink. */
  link?: string;
}

export interface DocImage {
  /** Index into `DocModel.media`. */
  media: number;
  width: number;
  height: number;
}

export interface DocParagraph {
  kind: "p";
  style?: "Heading1" | "Heading2" | "Heading3" | "ListParagraph" | "Caption";
  runs: DocRun[];
  image?: DocImage;
  align?: "left" | "center" | "right" | "both";
  indentLeft?: number;
  indentRight?: number;
  /** Positive: first-line indent; negative: hanging indent. */
  indentFirst?: number;
  spaceBefore?: number;
  /** Line spacing as a multiple of single (auto rule). */
  lineMultiple?: number;
  /** Exact line height in points (wins over `lineMultiple`): the PDF's own baseline distance. */
  lineExact?: number;
  pageBreakBefore?: boolean;
  keepNext?: boolean;
  num?: { id: number; level: number };
}

export interface DocCell {
  span: number;
  fill?: string;
  paragraphs: DocParagraph[];
}

export interface DocTable {
  kind: "tbl";
  /** Column widths (points). */
  widths: number[];
  rows: DocCell[][];
  borders: "all" | "horizontal";
  /** Rows whose bottom edge has a rule (horizontal-only tables). */
  ruledRows?: Set<number>;
  indentLeft?: number;
}

export interface SectionProps {
  width: number;
  height: number;
  margins: { top: number; right: number; bottom: number; left: number; header: number; footer: number };
  columns?: { count: number; space: number };
  /** The section starts on the same page (continuous) rather than a new one. */
  continuous?: boolean;
}

export interface Section {
  props: SectionProps;
  content: (DocParagraph | DocTable)[];
}

export type NumberFormat = "bullet" | "decimal" | "lowerLetter" | "upperLetter" | "lowerRoman" | "upperRoman";

export interface ListDef {
  format: NumberFormat;
  /** Text around the number: "%1." / "(%1)" / "%1)". */
  pattern: string;
  start: number;
}

export interface DocModel {
  sections: Section[];
  media: { bytes: Uint8Array; ext: "png" | "jpeg" }[];
  /** List instances; a paragraph's `num.id` is its index + 1. */
  lists: ListDef[];
  defaults: { font: string; size: number };
  /** Heading run defaults (size in points) for levels 1 to 3. */
  headings: { size: number; bold: boolean }[];
  header?: string;
  footer?: { pageNumber: boolean; text?: string; align: "left" | "center" | "right" };
  title?: string;
}

const NS =
  'xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

/** XML text: escaped, and without the characters XML 1.0 forbids (controls, lone surrogates, U+FFFE/F). */
export function esc(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const tw = (pt: number) => Math.round(pt * 20);
const emu = (pt: number) => Math.round(pt * 12700);
const halfPt = (pt: number) => Math.max(2, Math.round(pt * 2));

/** What the writer of one document numbers as it goes: drawings and hyperlink relationships. */
interface Ctx {
  d: DocModel;
  drawings: number;
  /** Web address to relationship id. */
  links: Map<string, string>;
}

function runXml(r: DocRun, d: DocModel): string {
  const props: string[] = [];
  // Schema order: rStyle, rFonts, b, i, color, sz, vertAlign (Word rejects other orders).
  if (r.link) props.push('<w:rStyle w:val="Hyperlink"/>');
  if (r.font && r.font !== d.defaults.font) props.push(`<w:rFonts w:ascii="${esc(r.font)}" w:hAnsi="${esc(r.font)}" w:cs="${esc(r.font)}"/>`);
  if (r.bold) props.push("<w:b/><w:bCs/>");
  if (r.italic) props.push("<w:i/><w:iCs/>");
  if (r.color) props.push(`<w:color w:val="${r.color.toUpperCase()}"/>`);
  if (r.size && Math.abs(r.size - d.defaults.size) > 0.25) props.push(`<w:sz w:val="${halfPt(r.size)}"/><w:szCs w:val="${halfPt(r.size)}"/>`);
  if (r.script) props.push(`<w:vertAlign w:val="${r.script === "super" ? "superscript" : "subscript"}"/>`);
  const rPr = props.length ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  const br = r.breakBefore ? `<w:br${r.breakBefore === "line" ? "" : ` w:type="${r.breakBefore}"`}/>` : "";
  return `<w:r>${rPr}${br}<w:t xml:space="preserve">${esc(r.text)}</w:t></w:r>`;
}

function imageXml(img: DocImage, ctx: Ctx): string {
  const id = ++ctx.drawings;
  const cx = emu(img.width);
  const cy = emu(img.height);
  return (
    `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Picture ${id}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="image${img.media + 1}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="rIdImg${img.media + 1}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  );
}

/** Runs, with consecutive runs of the same web address wrapped in one hyperlink. */
function runsXml(runs: DocRun[], ctx: Ctx): string {
  let out = "";
  for (let i = 0; i < runs.length; ) {
    const url = runs[i].link;
    if (!url) {
      out += runXml(runs[i++], ctx.d);
      continue;
    }
    let id = ctx.links.get(url);
    if (!id) {
      id = `rIdLink${ctx.links.size + 1}`;
      ctx.links.set(url, id);
    }
    let inner = "";
    while (i < runs.length && runs[i].link === url) inner += runXml(runs[i++], ctx.d);
    out += `<w:hyperlink r:id="${id}" w:history="1">${inner}</w:hyperlink>`;
  }
  return out;
}

function paragraphXml(p: DocParagraph, ctx: Ctx, sectPr = ""): string {
  const props: string[] = [];
  if (p.style) props.push(`<w:pStyle w:val="${p.style}"/>`);
  if (p.keepNext) props.push("<w:keepNext/>");
  if (p.pageBreakBefore) props.push("<w:pageBreakBefore/>");
  if (p.num) props.push(`<w:numPr><w:ilvl w:val="${p.num.level}"/><w:numId w:val="${p.num.id}"/></w:numPr>`);
  const spacing: string[] = [];
  if (p.spaceBefore && p.spaceBefore > 0.5) spacing.push(`w:before="${tw(p.spaceBefore)}"`);
  if (p.lineExact) spacing.push(`w:line="${tw(p.lineExact)}" w:lineRule="exact"`);
  else if (p.lineMultiple && Math.abs(p.lineMultiple - 1) > 0.03) spacing.push(`w:line="${Math.round(240 * p.lineMultiple)}" w:lineRule="auto"`);
  if (spacing.length) props.push(`<w:spacing ${spacing.join(" ")}/>`);
  const ind: string[] = [];
  if (p.indentLeft && Math.abs(p.indentLeft) > 0.5) ind.push(`w:left="${tw(p.indentLeft)}"`);
  if (p.indentRight && p.indentRight > 0.5) ind.push(`w:right="${tw(p.indentRight)}"`);
  if (p.indentFirst && p.indentFirst > 0.5) ind.push(`w:firstLine="${tw(p.indentFirst)}"`);
  if (p.indentFirst && p.indentFirst < -0.5) ind.push(`w:hanging="${tw(-p.indentFirst)}"`);
  if (ind.length) props.push(`<w:ind ${ind.join(" ")}/>`);
  if (p.align && p.align !== "left") props.push(`<w:jc w:val="${p.align}"/>`);
  const pPr = props.length || sectPr ? `<w:pPr>${props.join("")}${sectPr}</w:pPr>` : "";
  if (!p.image) return `<w:p>${pPr}${runsXml(p.runs, ctx)}</w:p>`;
  // A column or page break carried by a picture paragraph goes before the picture.
  const lead = p.runs.filter((r) => !r.text && r.breakBefore);
  const rest = p.runs.filter((r) => !lead.includes(r));
  return `<w:p>${pPr}${runsXml(lead, ctx)}${imageXml(p.image, ctx)}${runsXml(rest, ctx)}</w:p>`;
}

function tableXml(t: DocTable, ctx: Ctx): string {
  const total = t.widths.reduce((a, b) => a + b, 0);
  const line = (side: string, on: boolean) => `<w:${side} w:val="${on ? "single" : "nil"}" w:sz="4" w:space="0" w:color="000000"/>`;
  const all = t.borders === "all";
  const borders = `<w:tblBorders>${line("top", true)}${line("left", all)}${line("bottom", true)}${line("right", all)}${line("insideH", all)}${line("insideV", all)}</w:tblBorders>`;
  const ind = t.indentLeft ? `<w:tblInd w:w="${tw(t.indentLeft)}" w:type="dxa"/>` : "";
  const tblPr = `<w:tblPr><w:tblW w:w="${tw(total)}" w:type="dxa"/>${ind}${borders}<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="72" w:type="dxa"/><w:right w:w="72" w:type="dxa"/></w:tblCellMar></w:tblPr>`;
  const grid = `<w:tblGrid>${t.widths.map((w) => `<w:gridCol w:w="${tw(w)}"/>`).join("")}</w:tblGrid>`;
  const rows = t.rows
    .map((cells, r) => {
      let col = 0;
      const tcs = cells
        .map((c) => {
          const w = t.widths.slice(col, col + c.span).reduce((a, b) => a + b, 0);
          col += c.span;
          const props = [`<w:tcW w:w="${tw(w)}" w:type="dxa"/>`];
          if (c.span > 1) props.push(`<w:gridSpan w:val="${c.span}"/>`);
          if (!all && t.ruledRows?.has(r)) props.push(`<w:tcBorders><w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/></w:tcBorders>`);
          if (c.fill) props.push(`<w:shd w:val="clear" w:color="auto" w:fill="${c.fill.toUpperCase()}"/>`);
          const paras = c.paragraphs.length ? c.paragraphs : [{ kind: "p" as const, runs: [] }];
          return `<w:tc><w:tcPr>${props.join("")}</w:tcPr>${paras.map((p) => paragraphXml(p, ctx)).join("")}</w:tc>`;
        })
        .join("");
      return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${tcs}</w:tr>`;
    })
    .join("");
  return `<w:tbl>${tblPr}${grid}${rows}</w:tbl>`;
}

function sectPrXml(s: SectionProps, refs: string): string {
  const m = s.margins;
  const cols = s.columns && s.columns.count > 1 ? `<w:cols w:num="${s.columns.count}" w:space="${tw(s.columns.space)}"/>` : `<w:cols w:space="708"/>`;
  return (
    `<w:sectPr>${refs}${s.continuous ? '<w:type w:val="continuous"/>' : ""}<w:pgSz w:w="${tw(s.width)}" w:h="${tw(s.height)}"${s.width > s.height ? ' w:orient="landscape"' : ""}/>` +
    `<w:pgMar w:top="${tw(m.top)}" w:right="${tw(m.right)}" w:bottom="${tw(m.bottom)}" w:left="${tw(m.left)}" w:header="${tw(m.header)}" w:footer="${tw(m.footer)}" w:gutter="0"/>${cols}</w:sectPr>`
  );
}

function documentXml(ctx: Ctx): string {
  const d = ctx.d;
  const refs =
    (d.header ? '<w:headerReference w:type="default" r:id="rIdHeader"/>' : "") + (d.footer ? '<w:footerReference w:type="default" r:id="rIdFooter"/>' : "");
  const body: string[] = [];
  d.sections.forEach((s, i) => {
    const last = i === d.sections.length - 1;
    // A section ends with the paragraph that carries its sectPr (the last section's closes the body);
    // a sectPr's type says how its own section starts (continuous: on the same page).
    const content = s.content.length ? s.content : [{ kind: "p" as const, runs: [] }];
    content.forEach((c, k) => {
      if (!last && k === content.length - 1) {
        const sect = sectPrXml(s.props, refs);
        body.push(c.kind === "p" ? paragraphXml(c, ctx, sect) : `${tableXml(c, ctx)}${paragraphXml({ kind: "p", runs: [] }, ctx, sect)}`);
      } else body.push(c.kind === "p" ? paragraphXml(c, ctx) : tableXml(c, ctx));
    });
  });
  const lastProps = d.sections[d.sections.length - 1].props;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}><w:body>${body.join("")}${sectPrXml(lastProps, refs)}</w:body></w:document>`;
}

function stylesXml(d: DocModel): string {
  const f = esc(d.defaults.font);
  const heading = (n: number) => {
    const h = d.headings[n - 1] ?? { size: d.defaults.size, bold: true };
    return (
      `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>` +
      `<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="0" w:after="0"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr>${h.bold ? "<w:b/><w:bCs/>" : ""}<w:sz w:val="${halfPt(h.size)}"/><w:szCs w:val="${halfPt(h.size)}"/></w:rPr></w:style>`
    );
  };
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="${f}" w:cs="${f}"/><w:sz w:val="${halfPt(d.defaults.size)}"/><w:szCs w:val="${halfPt(d.defaults.size)}"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    `<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>` +
    `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>` +
    `<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>` +
    `<w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:semiHidden/></w:style>` +
    heading(1) +
    heading(2) +
    heading(3) +
    `<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/></w:style>` +
    `</w:styles>`
  );
}

const BULLETS = ["•", "◦", "▪"];

function numberingXml(d: DocModel): string {
  // One abstract definition per list (levels 0-2 indented 18 pt each), one num per list.
  const abstracts = d.lists
    .map((l, i) => {
      const lvls = [0, 1, 2]
        .map((k) => {
          const left = 18 * (k + 1);
          const fmt = l.format === "bullet" ? `<w:numFmt w:val="bullet"/><w:lvlText w:val="${BULLETS[k]}"/>` : `<w:numFmt w:val="${l.format}"/><w:lvlText w:val="${esc(l.pattern.replace("%1", `%${k + 1}`))}"/>`;
          return `<w:lvl w:ilvl="${k}"><w:start w:val="${k === 0 ? l.start : 1}"/>${fmt}<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${tw(left)}" w:hanging="${tw(18)}"/></w:pPr>${l.format === "bullet" ? '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/></w:rPr>' : ""}</w:lvl>`;
        })
        .join("");
      return `<w:abstractNum w:abstractNumId="${i}"><w:multiLevelType w:val="hybridMultilevel"/>${lvls}</w:abstractNum>`;
    })
    .join("");
  const nums = d.lists.map((_, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${i}"/></w:num>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${abstracts}${nums}</w:numbering>`;
}

function headerFooterXml(tag: "hdr" | "ftr", d: DocModel): string {
  let inner: string;
  if (tag === "hdr") inner = `<w:p><w:pPr><w:pStyle w:val="Header"/><w:jc w:val="right"/></w:pPr>${runXml({ text: d.header ?? "", size: 0.8 * d.defaults.size }, d)}</w:p>`;
  else {
    const f = d.footer!;
    const field = f.pageNumber
      ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`
      : "";
    inner = `<w:p><w:pPr><w:pStyle w:val="Footer"/><w:jc w:val="${f.align}"/></w:pPr>${f.text ? runXml({ text: f.text }, d) : ""}${field}</w:p>`;
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:${tag} ${NS}>${inner}</w:${tag}>`;
}

/** The .docx file for a document model (zipped off the main thread where the platform allows it). */
export function writeDocx(d: DocModel): Promise<Uint8Array> {
  const ctx: Ctx = { d, drawings: 0, links: new Map() };
  // The body first: it names the hyperlink relationships.
  const documentPart = documentXml(ctx);
  const linkRels = [...ctx.links]
    .map(([url, id]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${esc(url)}" TargetMode="External"/>`)
    .join("");
  const media: Record<string, Uint8Array> = {};
  const mediaRels = d.media
    .map((m, i) => {
      const name = `image${i + 1}.${m.ext === "jpeg" ? "jpg" : "png"}`;
      media[name] = m.bytes;
      return `<Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${name}"/>`;
    })
    .join("");
  const rels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>` +
    `<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>` +
    (d.header ? `<Relationship Id="rIdHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>` : "") +
    (d.footer ? `<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>` : "") +
    mediaRels +
    linkRels +
    `</Relationships>`;
  const types =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
    `<Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>` +
    `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>` +
    (d.header ? `<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>` : "") +
    (d.footer ? `<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>` : "") +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `</Types>`;
  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `</Relationships>`;
  const core =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${esc(d.title ?? "")}</dc:title><dc:creator>MantisPDF</dc:creator></cp:coreProperties>`;
  const settings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="720"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;

  const files: AsyncZippable = {
    "[Content_Types].xml": strToU8(types),
    "_rels/.rels": strToU8(rootRels),
    "docProps/core.xml": strToU8(core),
    "word/document.xml": strToU8(documentPart),
    "word/styles.xml": strToU8(stylesXml(d)),
    "word/numbering.xml": strToU8(numberingXml(d)),
    "word/settings.xml": strToU8(settings),
    "word/_rels/document.xml.rels": strToU8(rels),
  };
  if (d.header) files["word/header1.xml"] = strToU8(headerFooterXml("hdr", d));
  if (d.footer) files["word/footer1.xml"] = strToU8(headerFooterXml("ftr", d));
  for (const [name, bytes] of Object.entries(media)) files[`word/media/${name}`] = [bytes, { level: 0 }];
  return new Promise((resolve, reject) => zip(files, { level: 6 }, (err, out) => (err ? reject(err) : resolve(out))));
}
