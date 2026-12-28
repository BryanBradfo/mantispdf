import type { Canvas, Stop } from "./canvas";
import type { FontBook } from "./fonts";
import { chain, multiply, rotate, scale, translate, type Matrix } from "./matrix";
import type { MetaImage, MetaItem, Metafile, MetaText } from "./metafile";
import type { Segment } from "./path";
import type { Decoder } from "./render";
import { TextBody, type Flow, type TextContext } from "./text";
import { Theme } from "./theme";
import { El } from "./xml";

type Ready = (Exclude<MetaItem, { kind: "text" | "image" }> | (Extract<MetaItem, { kind: "text" }> & { body: TextBody; flow: Flow }) | (Extract<MetaItem, { kind: "image" }> & { index: number }));

const el = (name: string, attrs: Record<string, string>, ...kids: El[]): El => {
  const out = new El(name, attrs);
  out.kids.push(...kids);
  return out;
};
const byte = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0");

/** The outline's own rectangle. */
function extent(path: readonly Segment[]) {
  let [l, t, r, b] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of path) for (let i = 1; i + 1 < s.length; i += 2) {
    const [x, y] = [s[i] as number, s[i + 1] as number];
    [l, t, r, b] = [Math.min(l, x), Math.min(t, y), Math.max(r, x), Math.max(b, y)];
  }
  return { x: l, y: t, w: r - l, h: b - t };
}

/** A Windows metafile with its pictures embedded and its text laid out, ready to draw any number of times. */
export class Drawing {
  private constructor(
    readonly width: number,
    readonly height: number,
    private readonly items: Ready[],
    readonly incomplete: boolean,
  ) {}

  static async prepare(file: Metafile, canvas: Canvas, fonts: FontBook, decode: Decoder): Promise<Drawing> {
    let incomplete = file.incomplete;
    const pictures = new Map<MetaImage, number | null>();
    const embed = async (image: MetaImage): Promise<number | null> => {
      try {
        if ("pixels" in image) return canvas.writer.add_rgba(image.width, image.height, image.pixels);
        if (image.type === "image/jpeg") return canvas.writer.add_jpeg(image.bytes);
        const d = await decode(image.bytes, image.type, 4096, 4096);
        return d && canvas.writer.add_rgba(d.width, d.height, d.pixels);
      } catch {
        return null;
      }
    };
    const theme = new Theme(undefined);
    const ctx: TextContext = {
      paint: { scheme: () => undefined, theme, image: () => Promise.resolve(undefined) },
      fonts,
      styles: [],
      baseAt: 0,
      base: {},
      slideNumber: 0,
      link: () => undefined,
      linkColour: undefined,
    };
    const items: Ready[] = [];
    for (const item of file.items) {
      if (item.kind === "text") {
        const body = await TextBody.read(asBody(item.text), ctx);
        items.push({ ...item, body, flow: body.flow(canvas, Infinity) });
      } else if (item.kind === "image") {
        if (!pictures.has(item.image)) pictures.set(item.image, await embed(item.image));
        const index = pictures.get(item.image);
        if (index === null || index === undefined) incomplete = true;
        else items.push({ ...item, index });
      } else items.push(item);
    }
    return new Drawing(file.width, file.height, items, incomplete);
  }

  /** Draws it in the unit of `m`, in points from its top left corner. */
  draw(canvas: Canvas, m: Matrix, alpha: number): void {
    for (let i = 0; i < this.items.length; ) {
      const { clip } = this.items[i];
      let end = i;
      while (end < this.items.length && this.items[end].clip === clip) end++;
      const run = this.items.slice(i, end);
      const inside = (depth: number): void => {
        if (depth === clip.length) for (const item of run) this.one(canvas, item, m, alpha);
        else canvas.clip(clip[depth], m, () => inside(depth + 1));
      };
      inside(0);
      i = end;
    }
  }

  private one(canvas: Canvas, item: Ready, m: Matrix, alpha: number): void {
    const faint = <T extends { a: number }>(c: T): T => (alpha === 1 ? c : { ...c, a: c.a * alpha });
    if (item.kind === "fill") {
      const box = extent(item.path);
      if (item.to) {
        const stops: Stop[] = [{ at: 0, colour: faint(item.colour) }, { at: 1, colour: faint(item.to.colour) }];
        canvas.fill(item.path, m, { kind: "gradient", stops, angle: item.to.vertical ? 90 : 0 }, box);
      } else canvas.fill(item.path, m, { kind: "solid", colour: faint(item.colour) }, box, item.winding);
    } else if (item.kind === "stroke") {
      const { colour, width, ...pen } = item.pen;
      canvas.stroke(item.path, m, { ...pen, width: width * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])), paint: { kind: "solid", colour: faint(colour) } });
    } else if (item.kind === "image") {
      const [x, y, w, h] = item.part;
      const unit = { x: 0, y: 0, w: 1, h: 1 };
      const path: Segment[] = [["M", 0, 0], ["L", 1, 0], ["L", 1, 1], ["L", 0, 1], ["Z"]];
      canvas.fill(path, multiply(m, item.m), { kind: "image", image: item.index, alpha, crop: { l: x, t: y, r: 1 - x - w, b: 1 - y - h } }, unit);
    } else {
      const { text: t, body, flow } = item;
      const line = flow.lines[0];
      if (!line) return;
      const natural = line.runs.reduce((a, r) => Math.max(a, r.x + r.width), 0);
      // The line keeps the length it had with its own font.
      const k = t.width && natural > 0 && !/\s$/.test(t.text) ? Math.min(t.text.length > 1 ? 3 : 1.4, Math.max(0.3, t.width / natural)) : 1;
      const up = t.vertical === "baseline" ? line.y : t.vertical === "bottom" ? flow.height : 0;
      body.draw(canvas, flow, chain(m, translate(t.x, t.y), rotate(t.angle), scale(k, 1), translate(-natural * t.align, -up)));
    }
  }
}

function asBody(t: MetaText): El {
  const { r, g, b } = t.colour;
  const face = { typeface: t.font || "Arial" };
  const run = el(
    "rPr",
    { sz: String(Math.max(1, t.size * 100)), b: t.bold ? "1" : "0", i: t.italic ? "1" : "0", ...(t.underline ? { u: "sng" } : {}), ...(t.strike ? { strike: "sngStrike" } : {}) },
    el("solidFill", {}, el("srgbClr", { val: byte(r) + byte(g) + byte(b) })),
    ...["latin", "ea", "cs", "sym"].map((n) => el(n, face)),
  );
  return el("txBody", {}, el("p", {}, el("r", {}, run, Object.assign(el("t", {}), { text: t.text }))));
}
