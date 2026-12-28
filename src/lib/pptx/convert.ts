import type { FontManifest } from "../fonts/manifest";
import { Canvas, type Writer } from "./canvas";
import { FontBook } from "./fonts";
import { FontLoadError, OfficePackage, OfficeError } from "./package";
import { Pictures, SlideRenderer, type Deck, type Decoder, type Losses } from "./render";
import type { El } from "./xml";

const EMU = 12_700;
const MAX_SLIDES = 5000;

export interface PptxOptions {
  /** Convert the slides hidden from the slide show too. */
  includeHidden: boolean;
}

export interface PptxTools {
  writer: Writer;
  manifest: FontManifest;
  font: (file: string) => Promise<Uint8Array>;
  decode: Decoder;
  progress?: (done: number, total: number) => void;
}

export interface PptxReport extends Losses {
  slides: number;
  /** Width over height of the slides. */
  ratio: number;
  /** Hidden slides left out. */
  hidden: number;
  /** Slides whose data is damaged: a blank page keeps their place. */
  unreadable: number;
  /** Fonts replaced by one of other widths: lines may break elsewhere. */
  fonts: string[];
  /** Characters no font has. */
  missing: string[];
}

export async function pptxToPdf(data: Uint8Array, options: PptxOptions, tools: PptxTools): Promise<{ pdf: Uint8Array; report: PptxReport }> {
  const pkg = new OfficePackage(data);
  const main = pkg.relOfType("", "officeDocument") ?? (pkg.has("ppt/presentation.xml") ? "ppt/presentation.xml" : undefined);
  const root = main ? pkg.part(main) : undefined;
  if (!main || root?.name !== "presentation") throw new OfficeError("wrongType");

  const rels = pkg.rels(main);
  const parts = (root.at("sldIdLst")?.all("sldId") ?? []).map((s) => rels.get(s.str("r:id") ?? "")?.target);
  if (parts.length > MAX_SLIDES) throw new OfficeError("tooBig");
  // The number shown on a slide counts the hidden ones before it.
  const first = root.num("firstSlideNum") ?? 1;
  const slides: { part?: string; number: number }[] = [];
  let hidden = 0;
  let unreadable = 0;
  for (const [i, part] of parts.entries()) {
    const slide: El | undefined = part === undefined ? undefined : pkg.part(part);
    if (part !== undefined) pkg.release(part);
    if (slide?.name !== "sld") {
      unreadable++;
      slides.push({ number: first + i });
    } else if (slide.bool("show") === false && !options.includeHidden) hidden++;
    else slides.push({ part, number: first + i });
  }
  if (slides.length === unreadable) throw new OfficeError(hidden > 0 ? "onlyHidden" : "noSlides");

  const size = root.at("sldSz");
  const side = (n: string, fallback: number) => Math.min(14_400, Math.max(10, (size?.num(n) ?? fallback) / EMU));
  const canvas = new Canvas(tools.writer);
  const losses: Losses = { pictures: 0, shapes: 0 };
  const fonts = new FontBook(tools.writer, tools.manifest, (file) =>
    tools.font(file).catch((e: unknown) => {
      throw e instanceof FontLoadError ? e : new FontLoadError(String(e));
    }),
  );
  const styles = pkg.relOfType(main, "tableStyles");
  const deck: Deck = {
    pkg,
    canvas,
    fonts,
    pictures: new Pictures(pkg, canvas, fonts, tools.decode, losses),
    losses,
    defaults: root.at("defaultTextStyle"),
    tableStyles: styles ? pkg.part(styles) : undefined,
    width: side("cx", 9_144_000),
    height: side("cy", 6_858_000),
    pages: new Map(slides.flatMap((s, i) => (s.part === undefined ? [] : [[s.part, i] as const]))),
  };
  for (const [i, { part, number }] of slides.entries()) {
    tools.progress?.(i, slides.length);
    if (part === undefined) {
      canvas.begin(deck.width, deck.height, String(number));
      continue;
    }
    const slide = pkg.part(part)!;
    canvas.begin(deck.width, deck.height, SlideRenderer.title(slide) || String(number));
    await new SlideRenderer(deck, part, slide, number).draw();
    pkg.release(part);
  }
  tools.progress?.(slides.length, slides.length);
  const missing = new Set([...fonts.missing, ...tools.writer.missing()]);
  return {
    pdf: tools.writer.finish(),
    report: { slides: slides.length, ratio: deck.width / deck.height, hidden, unreadable, ...losses, fonts: [...fonts.replaced].sort(), missing: [...missing] },
  };
}
