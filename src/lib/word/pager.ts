import { BLACK, type Colour } from "../pptx/colour";
import { translate } from "../pptx/matrix";
import { Path } from "../pptx/path";
import { OfficeError } from "../pptx/package";
import type { El } from "../pptx/xml";
import { anchorAt, bottomPad, filled, floating, floatOf, frame, gapBetween, joined, layTable, linePieces, placeStack, stack, topPad, type Extra, type FlowEnv, type Geometry, type Item, type LaidTable, type Piece, type Stack } from "./flow";
import type { Block, Note, Paragraph, Section, Table } from "./model";
import { formatNumber } from "./numbering";
import { attr, type Side } from "./props";
import type { Setup } from "./section";
import { borderSize, Sink, type Place } from "./sink";
import { fit, prepare, type Anchor, type Float, type Line, type Prepared } from "./text";

export type HeaderKind = "first" | "even" | "default";

export interface PagerInput {
  env: FlowEnv;
  sections: { section: Section; setup: Setup }[];
  /** Blocks of a section's header or footer. */
  margin(section: number, foot: boolean, kind: HeaderKind): { part: string; blocks: Block[] } | undefined;
  /** Even pages have headers of their own. */
  evenOdd: boolean;
  /** Left and right margins change places on even pages. */
  mirror: boolean;
  background?: Colour;
  /** Pages of the section each page belongs to, from the pass before. */
  sectionPages: number[];
  progress(pages: number): void;
}

interface Placed extends Item {
  x: number;
}

interface Page {
  setup: Setup;
  section: number;
  /** Number shown, and what goes with it. */
  number: number;
  first: boolean;
  blank: boolean;
  left: number;
  /** Limits of the text. */
  top: number;
  bottom: number;
  items: Placed[];
  floats: Float[];
  notes: Placed[];
  rules: { x: number; y: number; h: number }[];
  /** Short lines over the notes. */
  seps: { x: number; y: number; w: number }[];
  head?: { stack: Stack; y: number };
  foot?: { stack: Stack; y: number };
  /** Line numbers, made once the layout is settled. */
  numbers: (() => Promise<Placed>)[];
  sectionPage: number;
}

/** Everything that changes while blocks are placed: a copy of it is a place to come back to. */
interface State {
  section: number;
  block: number;
  /** Where the block goes on: part and lines of a paragraph, row of a table. */
  part: number;
  done: Line[];
  row: number;
  rest?: Piece;
  pages: number;
  page: Page;
  column: number;
  /** Top of the columns, lower than the page's under another section. */
  region: number;
  y: number;
  low: number;
  /** Nothing stands in the column yet: it starts by itself, or by a break asked for. */
  fresh?: "natural" | "forced";
  pending?: "page" | "column";
  prev?: Block;
  waiting: Anchor[];
  notes: Item[];
  notesHeight: number;
  carry: Piece[];
  /** Room of the notes of the sections above on the page. */
  reserved: number;
  chain?: State;
  /** Where the section starts. */
  start?: State;
  lines: number;
}

const SEPARATOR = 12;
const MAX_PAGES = 5000;
/** Each object that pushes text already placed starts its page again. */
const MAX_PINS = 1000;

const copy = (s: State): State => ({ ...s, done: [...s.done], waiting: [...s.waiting], notes: [...s.notes], carry: [...s.carry], page: { ...s.page, items: [...s.page.items], floats: [...s.page.floats], notes: [...s.page.notes], rules: [...s.page.rules], numbers: [...s.page.numbers], seps: [...s.page.seps] } });

/** Lines side by side around a picture count as one. */
function rowsOf(lines: Line[]): Line[][] {
  const out: Line[][] = [];
  let open: Line[] = [];
  for (const l of lines) {
    open.push(l);
    if (l.height > 0) {
      out.push(open);
      open = [];
    }
  }
  if (open.length > 0) out.push(open);
  return out;
}

const FILLER: Paragraph = { kind: "p", p: {}, style: undefined, inlines: [], mark: { size: 1 } };

export interface LaidPage {
  width: number;
  height: number;
  label: string;
  sink: Sink;
}

export class Pager {
  private s!: State;
  private readonly finished: Page[] = [];
  private pageStart!: State;
  /** Lowest place of the columns while they are being balanced. */
  private limit = Infinity;
  private readonly prepared = new Map<Block, { prep: Prepared; page: number; width: number }>();
  private readonly tables = new Map<Block, { laid: LaidTable; width: number; place?: Anchor }>();
  private readonly frames = new Map<Block, { anchor: Anchor; next: number }>();
  private readonly noteCache = new Map<Note, { items: Item[]; height: number; width: number }>();
  private readonly margins = new Map<string, Stack>();
  /** Objects whose room is kept from the top of their page on. */
  private readonly pinned = new Map<Anchor, { page: number; x: number; y: number; float: Float }>();
  private readonly rewound = new Set<Block>();

  constructor(private readonly input: PagerInput) {}

  private get env(): FlowEnv {
    return this.input.env;
  }
  private get blocks(): Block[] {
    return this.input.sections[this.s.section].section.blocks;
  }
  private get setup(): Setup {
    return this.input.sections[this.s.section].setup;
  }
  private get width(): number {
    return this.setup.columns[this.s.column].w;
  }
  private get x(): number {
    return this.s.page.left + this.setup.columns[this.s.column].x;
  }
  private get bottom(): number {
    return Math.min(this.s.page.bottom, this.limit) - this.s.reserved - this.s.notesHeight;
  }

  async run(): Promise<Page[]> {
    const { sections } = this.input;
    await this.open(0);
    for (;;) {
      await this.fill();
      // Making room for an object may have gone back to a section above on the page.
      const next = this.s.section + 1;
      if (next >= sections.length) break;
      if (this.setup.columns.length > 1 && this.goesOn(next)) await this.balance();
      await this.open(next);
    }
    while (this.s.carry.length > 0) await this.newPage("forced");
    if (this.s.pending === "page") await this.newPage("forced");
    this.closePage();
    return this.finished;
  }

  /** The section starts under the last one, on the same page. */
  private goesOn(i: number): boolean {
    const { setup } = this.input.sections[i];
    const before = this.input.sections[i - 1].setup;
    return setup.start === "continuous" && setup.width === before.width && setup.height === before.height;
  }

  private async open(i: number): Promise<void> {
    const { setup } = this.input.sections[i];
    if (i === 0) {
      const page = await this.makePage(0, setup.number.start ?? 1, true, 0);
      this.s = { section: 0, block: 0, part: 0, done: [], row: 0, pages: 0, page, column: 0, region: page.top, y: page.top, low: page.top, fresh: "forced", waiting: [], notes: [], notesHeight: 0, carry: [], reserved: 0, lines: 0 };
      this.pageStart = copy(this.s);
    } else if (this.goesOn(i)) {
      const s = this.s;
      if (s.pending === "page") await this.newPage("forced");
      this.closeColumn();
      this.finishRules();
      const top = Math.max(this.s.low, this.s.y);
      this.s.reserved = Math.max(this.s.reserved, this.s.page.bottom - Math.min(this.s.page.bottom, ...this.s.page.seps.map((q) => q.y)));
      Object.assign(this.s, { section: i, block: 0, part: 0, done: [], row: 0, rest: undefined, column: 0, region: top, y: top, low: top, pending: undefined, chain: undefined });
      this.s.page.left = this.leftOf(setup, this.s.page.number);
      if (this.bottom - top < 12) await this.newPage("natural");
    } else {
      const number = setup.number.start ?? this.s.page.number + 1;
      this.closePage();
      const parity = setup.start === "evenPage" ? 0 : setup.start === "oddPage" ? 1 : undefined;
      let count = number;
      if (parity !== undefined && number % 2 !== parity && setup.number.start === undefined) {
        this.finished.push({ ...this.s.page, items: [], floats: [], notes: [], rules: [], seps: [], numbers: [], head: undefined, foot: undefined, blank: true, number });
        this.s.pages++;
        count++;
      }
      const { carry } = this.s;
      this.s.section = i;
      const page = await this.makePage(i, count, true, 0);
      Object.assign(this.s, { pages: this.s.pages + 1, block: 0, part: 0, done: [], row: 0, rest: undefined, page, column: 0, region: page.top, y: page.top, low: page.top, fresh: "forced", pending: undefined, prev: undefined, notes: [], notesHeight: 0, reserved: 0, chain: undefined, carry: [], lines: setup.lines?.restart === "continuous" ? this.s.lines : 0 });
      this.s.carry = carry;
      this.startPage();
      this.takeCarry();
    }
    this.s.start = { ...copy(this.s), start: undefined };
  }

  private async fill(): Promise<void> {
    while (this.s.block < this.blocks.length || this.s.waiting.length > 0) {
      const block = this.blocks[this.s.block] ?? FILLER;
      if (block.kind === "tbl") await this.table(block);
      else if (block.p.frame) await this.framed(block);
      else await this.paragraph(block);
    }
  }

  /** Gives the columns above a continuous break the same height. */
  private async balance(): Promise<void> {
    const end = copy(this.s);
    const from = this.s.start?.pages === end.pages ? this.s.start : this.pageStart;
    if (from.pages !== end.pages || end.pending) return;
    const kept = this.finished.length;
    let [low, high] = [from.region, end.page.bottom - end.reserved];
    const attempt = async (limit: number): Promise<boolean> => {
      this.limit = limit;
      this.s = copy(from);
      this.rewound.clear();
      try {
        await this.fill();
      } finally {
        this.limit = Infinity;
      }
      const ok = this.finished.length === kept && this.s.pages === end.pages;
      this.finished.length = Math.min(this.finished.length, kept);
      return ok;
    };
    let best: State | undefined;
    for (let i = 0; i < 9 && high - low > 2; i++) {
      const middle = (low + high) / 2;
      if (await attempt(middle)) {
        high = middle;
        best = this.s;
      } else low = middle;
    }
    this.s = best ?? end;
  }

  private leftOf(setup: Setup, number: number): number {
    return this.input.mirror && number % 2 === 0 ? setup.right : setup.left;
  }

  private async makePage(section: number, number: number, first: boolean, sectionPage: number): Promise<Page> {
    const { setup } = this.input.sections[section];
    if (this.finished.length >= MAX_PAGES) throw new OfficeError("tooBig");
    const left = this.leftOf(setup, number);
    const page: Page = { setup, section, number, first, blank: false, left, top: setup.top, bottom: setup.height - setup.bottom, items: [], floats: [], notes: [], rules: [], seps: [], numbers: [], sectionPage };
    this.env.values = { ...this.env.values, page: number, format: setup.number.format, sectionPages: this.input.sectionPages[this.finished.length] ?? 1 };
    this.env.pitch = 0;
    this.input.progress(this.finished.length);
    const kind: HeaderKind = first && setup.title ? "first" : this.input.evenOdd && number % 2 === 0 ? "even" : "default";
    const width = setup.width - setup.left - setup.right;
    for (const foot of [false, true]) {
      const found = this.input.margin(section, foot, kind);
      if (!found) continue;
      const lay = async (y: number): Promise<Stack> => {
        const key = `${section}/${found.part}/${left}/${Math.round(y)}`;
        const known = this.margins.get(key);
        if (known) return known;
        const { asks } = this.env;
        const before = { ...asks };
        asks.page = false;
        const geometry: Geometry = { page: { x: -left, y: -y, w: setup.width, h: setup.height }, margin: { x: 0, y: setup.top - y, w: width, h: setup.height - setup.top - setup.bottom }, width };
        const out = await stack(found.blocks, width, this.env, { geometry });
        // One that shows its page number is laid out again on each.
        if (!asks.page) this.margins.set(key, out);
        asks.page = before.page || asks.page;
        return out;
      };
      if (!foot) {
        const s = await lay(setup.header);
        page.head = { stack: s, y: setup.header };
        if (!setup.fixedTop && found.blocks.length > 0) page.top = Math.min(setup.height * 0.7, Math.max(page.top, setup.header + s.height));
      } else {
        const draft = await lay(setup.height - setup.footer);
        const y = setup.height - setup.footer - draft.height;
        page.foot = { stack: await lay(y), y };
        if (!setup.fixedBottom) page.bottom = Math.max(page.top + 40, Math.min(page.bottom, y));
      }
    }
    this.env.pitch = setup.pitch;
    return page;
  }

  private startPage(): void {
    for (const p of this.pinned.values()) if (p.page === this.s.pages) this.s.page.floats.push(p.float);
    this.pageStart = copy(this.s);
    this.pageStart.chain = undefined;
    // Those of the pages before will not be asked for again.
    if (this.prepared.size > 4000) this.prepared.clear();
  }

  /** Puts the column's notes at its foot. */
  private closeColumn(): void {
    const { s } = this;
    s.low = Math.max(s.low, s.y);
    if (s.notes.length > 0) {
      let y = s.page.bottom - s.reserved - s.notesHeight;
      s.page.seps.push({ x: this.x, y, w: Math.min(144, this.width) });
      y += SEPARATOR;
      for (const n of s.notes) s.page.notes.push({ x: this.x, y: y + n.y, piece: n.piece });
    }
    s.notes = [];
    s.notesHeight = 0;
  }

  private closePage(): void {
    this.closeColumn();
    const { s } = this;
    this.finishRules();
    const { align } = s.page.setup;
    if ((align === "center" || align === "bottom") && s.page.items.length > 0) {
      const low = Math.max(...s.page.items.map((i) => i.y + i.piece.height));
      const by = Math.max(0, s.page.bottom - low) * (align === "center" ? 0.5 : 1);
      s.page.items = s.page.items.map((i) => ({ ...i, y: i.y + by }));
    }
    this.finished.push(s.page);
  }

  /** Lines between the columns of the section that ends or leaves the page. */
  private finishRules(): void {
    const { s } = this;
    const { setup } = this;
    if (!setup.rule || s.column === 0) return;
    const h = Math.max(s.low, s.y) - s.region;
    for (let i = 1; i <= s.column; i++) s.page.rules.push({ x: s.page.left + (setup.columns[i - 1].x + setup.columns[i - 1].w + setup.columns[i].x) / 2, y: s.region, h });
  }

  private async newPage(kind: "natural" | "forced"): Promise<void> {
    const { number, sectionPage, section } = this.s.page;
    this.closePage();
    const page = await this.makePage(this.s.section, number + 1, false, section === this.s.section ? sectionPage + 1 : 0);
    Object.assign(this.s, { pages: this.s.pages + 1, page, column: 0, region: page.top, y: page.top, low: page.top, fresh: kind, pending: undefined, reserved: 0, chain: undefined });
    if (this.setup.lines?.restart === "newPage") this.s.lines = 0;
    this.startPage();
    this.takeCarry();
  }

  private async nextColumn(kind: "natural" | "forced"): Promise<void> {
    const { s } = this;
    if (s.column + 1 >= this.setup.columns.length) return this.newPage(kind);
    this.closeColumn();
    Object.assign(s, { column: s.column + 1, y: s.region, fresh: kind, pending: undefined, chain: undefined });
    this.takeCarry();
  }

  /** The rest of a long note opens the notes of the next column. */
  private takeCarry(): void {
    const { s } = this;
    const pieces = s.carry;
    s.carry = [];
    this.addNotes(pieces, this.bottom - s.y - 40, true);
  }

  /** Adds what fits in `room` to the column's notes, and keeps the rest for the next. */
  private addNotes(pieces: Piece[], room: number, force: boolean): void {
    const { s } = this;
    for (const [i, piece] of pieces.entries()) {
      const need = piece.gap + piece.height + (s.notes.length === 0 ? SEPARATOR : 0);
      if (need > room && !(force && i === 0) ) {
        s.carry.push(...pieces.slice(i));
        return;
      }
      if (s.notes.length === 0) s.notesHeight = SEPARATOR;
      s.notes.push({ y: s.notesHeight - SEPARATOR + piece.gap, piece });
      s.notesHeight += piece.gap + piece.height;
      room -= need;
    }
  }

  private async notePieces(notes: Note[]): Promise<Piece[]> {
    const out: Piece[] = [];
    for (const n of notes) {
      if (n.end) continue;
      let known = this.noteCache.get(n);
      if (!known || known.width !== this.width) {
        const { pitch } = this.env;
        this.env.pitch = 0;
        known = { ...(await stack(n.blocks, this.width, this.env)), width: this.width };
        this.env.pitch = pitch;
        this.noteCache.set(n, known);
      }
      let y = 0;
      for (const { y: at, piece } of known.items) {
        out.push({ ...piece, gap: Math.max(0, at - y), notes: [] });
        y = at + piece.height;
      }
    }
    return out;
  }

  private put(piece: Piece, y: number, x = this.x): void {
    this.s.page.items.push({ x, y, piece });
  }

  private async flush(): Promise<void> {
    if (this.s.pending === "page") await this.newPage("forced");
    else if (this.s.pending === "column") await this.nextColumn("forced");
  }

  private async prep(block: Paragraph): Promise<Prepared> {
    const known = this.prepared.get(block);
    const { number } = this.s.page;
    if (known && (known.page === number || !block.inlines.some((i) => i.kind === "field" && i.field === "PAGE"))) return known.prep;
    const prep = await prepare(block, this.env);
    if (known) prep.parts.forEach((q, i) => (q.anchors = known.prep.parts[i]?.anchors ?? q.anchors));
    this.prepared.set(block, { prep, page: number, width: this.width });
    return prep;
  }

  private geometry(): Geometry {
    const { page } = this.s;
    const { setup } = page;
    return {
      page: { x: -this.x, y: 0, w: setup.width, h: setup.height },
      margin: { x: page.left - this.x, y: setup.top, w: setup.width - setup.left - setup.right, h: setup.height - setup.top - setup.bottom },
      width: this.width,
    };
  }

  /** Objects anchored to text that starts at `y`; undefined when the page was started again to make room for one. */
  private anchors(list: Anchor[], y: number): { extras: Extra[]; floats: Float[] } | undefined {
    const { s } = this;
    const [extras, floats]: [Extra[], Float[]] = [[], []];
    for (const a of list) {
      const pin = this.pinned.get(a);
      if (pin?.page === s.pages) {
        extras.push({ anchor: a, x: pin.x - this.x, y: pin.y - y });
        continue;
      }
      const at = anchorAt(a, this.geometry(), y);
      // An object held by the text stays on the page.
      if (a.v.from === "text" || a.v.from === "paragraph" || a.v.from === "line") at.y = Math.max(Math.min(at.y, s.page.setup.height - a.height), Math.min(0, at.y));
      const f = floatOf(a, at.x + this.x, at.y);
      if (f) {
        const over = s.page.items.some((i) => i.y < f.y + f.h - 3 && i.y + i.piece.height > f.y + 3 && i.x < f.x + f.w && i.x + this.width > f.x);
        if (over && !pin && this.limit === Infinity && this.pinned.size < MAX_PINS) {
          this.pinned.set(a, { page: s.pages, x: at.x + this.x, y: at.y, float: f });
          this.restore(this.pageStart);
          this.rewound.clear();
          this.s.page.floats.push(f);
          this.pageStart = copy(this.s);
          if (this.s.start?.pages === this.s.pages) this.s.start = { ...copy(this.s), start: undefined };
          return undefined;
        }
        floats.push(f);
      }
      extras.push({ anchor: a, x: at.x, y: at.y - y });
    }
    return { extras, floats };
  }

  private restore(to: State): void {
    this.s = copy(to);
    this.finished.length = Math.min(this.finished.length, to.pages);
    const { page } = this.s;
    this.env.values = { ...this.env.values, page: page.number, format: page.setup.number.format };
    this.env.pitch = page.setup.pitch;
  }

  /** Goes to the next column, taking along the paragraphs that must stay with this one. */
  private async overflow(): Promise<"again" | "moved"> {
    const { chain } = this.s;
    if (chain && !chain.fresh) {
      const first = this.input.sections[chain.section].section.blocks[chain.block];
      if (!this.rewound.has(first)) {
        this.rewound.add(first);
        this.restore(chain);
        this.s.chain = undefined;
        await this.nextColumn("natural");
        return "again";
      }
    }
    await this.nextColumn("natural");
    return "moved";
  }

  private hold(block: Paragraph): void {
    if (block.p.keepNext) {
      if (!this.s.chain) {
        const here = copy(this.s);
        here.chain = undefined;
        this.s.chain = here;
      }
    }
  }

  /** The section after this one goes on under it. */
  private endsLow(): boolean {
    return this.s.section + 1 < this.input.sections.length && this.goesOn(this.s.section + 1);
  }

  private advance(block: Block): void {
    Object.assign(this.s, { block: this.s.block + 1, part: 0, done: [], row: 0, rest: undefined, prev: block });
    if (block.kind !== "p" || !block.p.keepNext) this.s.chain = undefined;
  }

  private async framed(block: Paragraph): Promise<void> {
    let f = this.frames.get(block);
    if (!f) this.frames.set(block, (f = await frame(this.blocks, this.s.block, this.env, this.width)));
    this.s.waiting.push(f.anchor);
    this.s.block = f.next;
  }

  private async paragraph(block: Paragraph): Promise<void> {
    const next = this.blocks[this.s.block + 1];
    const opening = this.s.part === 0 && this.s.done.length === 0;
    if (opening) {
      // The end of a section needs no page of its own.
      if (block.closes && this.s.pending === "page" && !this.endsLow()) return this.advance(block);
      if (block.p.pageBreakBefore && !(this.s.fresh && this.s.page.items.length === 0) && this.s.pending !== "page") this.s.pending = "page";
      await this.flush();
      this.hold(block);
    }
    const { p } = block;
    for (;;) {
      let prep = await this.prep(block);
      const { part: index, done } = this.s;
      const isLast = index === prep.parts.length - 1;
      if (index >= prep.parts.length) break;
      // Nothing follows the break: the next paragraph opens the page.
      if (index > 0 && isLast && prep.parts[index].empty && prep.parts[index].anchors.length === 0 && done.length === 0) break;
      if (this.s.pending) {
        await this.flush();
        prep = await this.prep(block);
      }
      const { s } = this;
      const { parts } = prep;
      const part = parts[index];
      const opens = s.part === 0 && s.done.length === 0;
      const above = opens && !s.fresh && joined(s.prev, block);
      const below = joined(block, next);
      const gap = !opens ? 0 : s.fresh === "natural" ? 0 : gapBetween(s.fresh ? undefined : s.prev, block);
      const pad = opens ? topPad(p, above) : 0;
      const y0 = s.y + gap + pad;
      const objects = s.done.length === 0 ? this.anchors(opens ? [...s.waiting, ...part.anchors] : part.anchors, y0) : { extras: [], floats: [] };
      if (!objects) return;
      const floats = [...s.page.floats, ...objects.floats].map((f) => ({ ...f, x: f.x - this.x }));
      const lines = fit(prep, part, this.env, { width: this.width, floats }, y0, { pitch: this.setup.pitch, opens: s.part === 0, done: s.done, until: this.s.page.bottom });
      const rows = rowsOf(lines);
      const trailing = isLast || (s.part === parts.length - 2 && parts[parts.length - 1].empty && parts[parts.length - 1].anchors.length === 0);

      // How many rows stand here with their notes.
      const held = objects.extras.flatMap((e) => e.anchor.notes ?? []);
      const notesOf = (i: number) => this.notePieces([...(i === 0 ? held : []), ...rows[i].flatMap((q) => q.notes)]);
      const notes: Piece[][] = [];
      let count = 0;
      let taken = 0;
      for (const [i, row] of rows.entries()) {
        const l = row[row.length - 1];
        const end = y0 + l.y + l.height + (trailing && i === rows.length - 1 ? bottomPad(p, below) : 0);
        if (end > this.bottom - taken + 0.05) break;
        const own = await notesOf(i);
        notes.push(own);
        if (own.length > 0) {
          const first = s.notes.length === 0 && taken === 0 ? SEPARATOR : 0;
          const all = own.reduce((h, q) => h + q.gap + q.height, first);
          const room = this.bottom - taken - end;
          if (all > room + 0.05) {
            // A long note may go on in the next column, if it starts under its mark.
            if (room >= first + own[0].gap + own[0].height) count = i + 1;
            else notes.pop();
            break;
          }
          taken += all;
        }
        count = i + 1;
      }
      const total = rows.length;
      const start = s.done.length === 0;
      if (count < total) {
        if (p.keepLines && start) count = 0;
        else if (p.widow !== false && total > 1) {
          if (total - count === 1 && count > 0) count--;
          if (count === 1 && start && (total > 2 || count < total)) count = 0;
        }
      }
      const bare = s.fresh !== undefined && s.y <= s.region + 0.01;
      if (count === 0) {
        if (!bare && block.closes && !this.endsLow()) break;
        if (!bare) {
          if ((await this.overflow()) === "again") return;
          continue;
        }
        // Nothing better comes: as many lines as there is room for, one at least.
        count = 1;
        while (count < total && y0 + rows[count][0].y + rows[count][rows[count].length - 1].height <= this.bottom) count++;
        while (notes.length < count) notes.push(await notesOf(notes.length));
      }

      const shown = rows.slice(0, count).flat();
      s.page.floats.push(...objects.floats);
      const pieces = linePieces(prep, shown, this.width, this.env, { first: opens, last: trailing && count === total, above, below, gap: opens && !s.fresh ? filled(s.prev, block, gap) : 0 }, objects.extras);
      let y = s.y + gap;
      for (const piece of pieces) {
        y += piece.gap;
        this.put(piece, y);
        this.number(y + (piece === pieces[0] ? pad : 0), shown[0]);
        y += piece.height;
      }
      s.y = y;
      s.fresh = undefined;
      if (opens) s.waiting = [];
      for (const own of notes.slice(0, count)) this.addNotes(own, this.bottom - s.y, false);
      if (count < total) {
        s.done = [...s.done, ...shown];
        await this.nextColumn("natural");
        continue;
      }
      s.done = [];
      s.part++;
      if (part.end) s.pending = part.end;
    }
    if (block === FILLER) this.s.waiting = [];
    else this.advance(block);
  }

  /** The number of a line, in documents that show them. */
  private number(y: number, line: Line): void {
    const { lines } = this.setup;
    if (!lines) return;
    const n = ++this.s.lines + lines.start;
    if (n % lines.every !== 0) return;
    const text: Paragraph = { ...FILLER, p: { align: "right" }, inlines: [{ kind: "text", text: String(n), r: { size: 8, ascii: "Arial" } }] };
    const { env, x } = this;
    this.s.page.numbers.push(async () => {
      const prep = await prepare(text, env);
      return { x: x - lines.distance - 40, y: y + line.base - 8, piece: linePieces(prep, fit(prep, prep.parts[0], env, { width: 40, floats: [] }, 0, { pitch: 0, opens: true }), 40, env, { first: false, last: false, above: false, below: false })[0] };
    });
  }

  private async table(block: Table): Promise<void> {
    if (this.s.row === 0 && !this.s.rest) await this.flush();
    let known = this.tables.get(block);
    if (!known || (known.width !== this.width && this.s.row === 0 && !this.s.rest)) {
      const laid = await layTable(block, this.width, this.env);
      known = { laid, width: this.width, place: floating(block, laid) };
      this.tables.set(block, known);
    }
    const { laid } = known;
    if (known.place) {
      this.s.waiting.push(known.place);
      this.s.block++;
      return;
    }
    if (this.s.row === 0 && !this.s.rest) {
      const { s } = this;
      s.y += s.fresh === "natural" ? 0 : gapBetween(s.fresh ? undefined : s.prev, block);
      // A table does not run beside objects it has no room for: it goes under them.
      for (let i = 0; i < 20; i++) {
        const hit = s.page.floats.find((f) => f.y < s.y + 12 && f.y + f.h > s.y + 0.01 && f.x < this.x + laid.x + laid.width && f.x + f.w > this.x + laid.x);
        if (!hit) break;
        s.y = hit.y + hit.h;
      }
    }
    while (this.s.row < laid.rows.length) {
      const { s } = this;
      const row = s.row;
      const piece = s.rest ?? laid.rows[row];
      const bare = s.fresh !== undefined && s.y <= s.region + 0.01;
      if (s.fresh === "natural" && laid.heads > 0 && (row >= laid.heads) && s.y <= s.region + 0.01) {
        const tall = laid.rows.slice(0, laid.heads).reduce((h, r) => h + r.height, 0);
        if (tall < (this.bottom - s.y) * 0.6)
          for (const head of laid.rows.slice(0, laid.heads)) {
            this.put({ ...head, notes: [] }, s.y);
            s.y += head.height;
          }
      }
      const room = this.bottom - s.y;
      if (!bare && !s.rest && (row === 0 || !laid.tied[row - 1])) {
        // Rows kept together, the header rows with the first one after them.
        let [end, tall] = [row, 0];
        for (; end < laid.rows.length; end++) {
          tall += laid.rows[end].height;
          if (!laid.tied[end] && !(end < laid.heads)) break;
        }
        if (end > row && tall > room && tall <= s.page.bottom - s.page.top) {
          if ((await this.overflow()) === "again") return;
          continue;
        }
      }
      const own = await this.notePieces(piece.notes);
      const first = s.notes.length === 0 && own.length > 0 ? SEPARATOR : 0;
      const need = own.reduce((h, q) => h + q.gap + q.height, first);
      const least = own.length > 0 ? first + own[0].gap + own[0].height : 0;
      if (piece.height + Math.min(need, least) <= room + 0.05) {
        this.put(piece, s.y);
        s.y += piece.height;
        this.addNotes(own, this.bottom - s.y, false);
        s.row++;
        s.rest = undefined;
        s.fresh = undefined;
        continue;
      }
      const cut = !laid.whole[row] || bare ? piece.split?.(room, bare) : undefined;
      if (cut) {
        this.put(cut[0], s.y);
        s.y += cut[0].height;
        this.addNotes(await this.notePieces(cut[0].notes), this.bottom - s.y, false);
        s.rest = cut[1];
        s.fresh = undefined;
        await this.nextColumn("natural");
        continue;
      }
      if (bare) {
        // Taller than a page and in one piece: it runs off the foot.
        this.put(piece, s.y);
        s.y = this.bottom;
        s.row++;
        s.rest = undefined;
        s.fresh = undefined;
        continue;
      }
      if (row === 0 && !s.rest) {
        if ((await this.overflow()) === "again") return;
      } else await this.nextColumn("natural");
    }
    this.advance(block);
  }

  /** The pages with everything on them, ready to draw; `marks` gets the bookmarks on the way. */
  async lay(marks: Map<string, Place & { label: string }>, headings: { title: string; level: number; place: Place }[]): Promise<LaidPage[]> {
    const pages = await this.run();
    for (const page of pages) for (const make of page.numbers) page.items.push(await make());
    const counts = new Map<number, number>();
    for (const p of pages) counts.set(p.section, (counts.get(p.section) ?? 0) + 1);
    this.sectionPages = pages.map((p) => counts.get(p.section) ?? 1);
    return pages.map((p, i): LaidPage => {
      const label = formatNumber(p.number, p.setup.number.format);
      const sink = new Sink(i, (name, place) => marks.has(name) || marks.set(name, { ...place, label }), (title, level, place) => headings.push({ title, level, place }));
      const { width, height } = p.setup;
      const { background } = this.input;
      if (background) sink.float(true, -Infinity, (c) => c.fill(new Path().rect(0, 0, width, height).segments, [1, 0, 0, 1, 0, 0], { kind: "solid", colour: background }, { x: 0, y: 0, w: width, h: height }));
      if (p.head) placeStack(p.head.stack, sink, translate(p.left, p.head.y));
      if (p.foot) placeStack(p.foot.stack, sink, translate(p.left, p.foot.y));
      if (!p.blank) this.border(sink, p);
      for (const it of [...p.items, ...p.notes]) it.piece.place(sink, translate(it.x, it.y));
      const thin = { style: "single", width: 0.5, space: 0, colour: BLACK };
      for (const r of p.rules) sink.line([1, 0, 0, 1, 0, 0], r.x, r.y, r.x, r.y + r.h, thin);
      for (const q of p.seps) sink.line([1, 0, 0, 1, 0, 0], q.x, q.y + 7, q.x + q.w, q.y + 7, thin);
      return { width, height, label, sink };
    });
  }
  sectionPages: number[] = [];

  private border(sink: Sink, p: Page): void {
    const b = p.setup.borders;
    if (!b || (b.pages === "firstPage" && !p.first) || (b.pages === "notFirstPage" && p.first)) return;
    const { sides } = b;
    const { width, height, right, top, bottom } = p.setup;
    const off = (s: Side | undefined, margin: number) => (s ? (b.fromText ? margin - s.space - borderSize(s) / 2 : s.space + borderSize(s) / 2) : b.fromText ? margin : 0);
    const [x0, x1] = [off(sides.left, p.left), width - off(sides.right, this.input.mirror && p.number % 2 === 0 ? p.setup.left : right)];
    const [y0, y1] = [off(sides.top, top), height - off(sides.bottom, bottom)];
    const m = [1, 0, 0, 1, 0, 0] as const;
    if (sides.top) sink.line(m, x0, y0, x1, y0, sides.top);
    if (sides.bottom) sink.line(m, x0, y1, x1, y1, sides.bottom);
    if (sides.left) sink.line(m, x0, y0, x0, y1, sides.left);
    if (sides.right) sink.line(m, x1, y0, x1, y1, sides.right);
  }
}

/** Header and footer parts by section: one without its own takes that of the section before. */
export function marginParts(sections: (El | undefined)[]): (section: number, foot: boolean, kind: HeaderKind) => string | undefined {
  return (section, foot, kind) => {
    for (let i = section; i >= 0; i--) {
      const ref = sections[i]?.all(foot ? "footerReference" : "headerReference").find((r) => (attr(r, "type") ?? "default") === kind);
      const id = ref?.str("r:id");
      if (id) return id;
    }
    return undefined;
  };
}
