import type { Drawing } from "./drawing";
import type { ArrowEnd, Crop, Paint, Stop, Stroke } from "./canvas";
import { mix, readColour, type ColourContext } from "./colour";
import type { Theme } from "./theme";
import type { El } from "./xml";

const EMU = 12_700;
const FILLS = ["noFill", "solidFill", "gradFill", "blipFill", "pattFill", "grpFill"];

/** An embedded picture, or a Windows metafile to draw. */
export type Shown = { index: number; width: number; height: number; times?: number } | { drawing: Drawing };

/** Edges of a picture that fade out: the fading depth as fractions of the box, and the crop in use. */
export interface Soft {
  x: number;
  y: number;
  round: boolean;
  crop: Crop;
}

/** What reading a fill needs from around it. */
export interface PaintContext extends ColourContext {
  theme: Theme;
  /** Loads the picture a blip names; undefined when it cannot be shown. */
  image(blip: El, box: { w: number; h: number }, tiled?: boolean, soft?: Soft): Promise<Shown | undefined>;
  groupFill?: Paint | null;
}

export const fillElement = (holder: El | undefined): El | undefined => holder?.any(...FILLS);

export function readCrop(blipFill: El): Crop {
  const r = blipFill.at("srcRect");
  const stretch = blipFill.at("stretch", "fillRect");
  const side = (n: string) => r?.pct(n) ?? 0;
  const [l, t, right, b] = [side("l"), side("t"), side("r"), side("b")];
  // fillRect insets the picture in the shape: the same as cropping by less than nothing.
  const pad = (n: string) => stretch?.pct(n) ?? 0;
  const [pl, pt, pr, pb] = [pad("l"), pad("t"), pad("r"), pad("b")];
  const [kw, kh] = [(1 - l - right) / Math.max(1e-6, 1 - pl - pr), (1 - t - b) / Math.max(1e-6, 1 - pt - pb)];
  return { l: l - pl * kw, t: t - pt * kh, r: right - pr * kw, b: b - pb * kh };
}

/** How much of a pattern is foreground. */
function density(name: string): number {
  const pct = /^pct(\d+)$/.exec(name);
  if (pct) return Number(pct[1]) / 100;
  if (/^(lt|dot|sm)/.test(name)) return 0.25;
  return /^(dk|solid|lgCheck|wd)/.test(name) ? 0.5 : 0.35;
}

export function readGradient(el: El, ctx: ColourContext): Paint | undefined {
  const stops: Stop[] = [];
  for (const gs of el.at("gsLst")?.all("gs") ?? []) {
    const colour = readColour(gs, ctx);
    if (colour) stops.push({ at: gs.pct("pos") ?? 0, colour });
  }
  stops.sort((a, b) => a.at - b.at);
  if (stops.length === 0) return undefined;
  if (stops.length === 1) return { kind: "solid", colour: stops[0].colour };
  const path = el.at("path");
  if (path) {
    const to = path.at("fillToRect");
    const side = (n: string) => to?.pct(n) ?? 0;
    return { kind: "gradient", stops, centre: [(side("l") + 1 - side("r")) / 2, (side("t") + 1 - side("b")) / 2] };
  }
  const lin = el.at("lin");
  return { kind: "gradient", stops, angle: (lin?.num("ang") ?? 0) / 60_000, scaled: lin?.bool("scaled") };
}

/** The paint of a fill element: null for "no fill", undefined when nothing usable is said. */
export async function readFill(el: El | undefined, ctx: PaintContext, box: { w: number; h: number }, soft?: Omit<Soft, "crop">): Promise<Paint | null | undefined> {
  switch (el?.name) {
    case "noFill":
      return null;
    case "solidFill": {
      const colour = readColour(el, ctx);
      return colour && { kind: "solid", colour };
    }
    case "gradFill":
      return readGradient(el, ctx);
    case "pattFill": {
      const [fg, bg] = [readColour(el.at("fgClr"), ctx), readColour(el.at("bgClr"), ctx)];
      return fg && { kind: "solid", colour: bg ? mix(bg, fg, density(el.str("prst") ?? "")) : fg };
    }
    case "blipFill": {
      const blip = el.at("blip");
      const image = blip && (await ctx.image(blip, box, el.at("tile") !== undefined, soft && { ...soft, crop: readCrop(el) }));
      if (!blip || !image) return undefined;
      const alpha = blip.at("alphaModFix")?.pct("amt") ?? 1;
      const tile = el.at("tile");
      if ("drawing" in image) return { kind: "drawing", drawing: image.drawing, alpha, crop: tile ? { l: 0, t: 0, r: 0, b: 0 } : readCrop(el) };
      return {
        kind: "image",
        image: image.index,
        alpha,
        crop: tile ? { l: 0, t: 0, r: 0, b: 0 } : readCrop(el),
        ...(tile
          ? {
              tile: {
                width: image.width * (image.times ?? 1) * 0.75 * (tile.pct("sx") ?? 1),
                height: image.height * (image.times ?? 1) * 0.75 * (tile.pct("sy") ?? 1),
                x: (tile.num("tx") ?? 0) / EMU,
                y: (tile.num("ty") ?? 0) / EMU,
              },
            }
          : {}),
      };
    }
    case "grpFill":
      return ctx.groupFill;
    default:
      return undefined;
  }
}

/** A theme style's fill (`fillRef`, `bgRef`): `idx` from 1, or from 1001 for backgrounds. */
export function styleFill(ref: El | undefined, theme: Theme): El | undefined {
  const idx = ref?.num("idx") ?? 0;
  if (idx <= 0) return undefined;
  return idx > 1000 ? theme.styles?.at("bgFillStyleLst")?.kids[idx - 1001] : theme.styles?.at("fillStyleLst")?.kids[idx - 1];
}

const DASHES: Record<string, number[]> = {
  dot: [1, 3], dash: [4, 3], lgDash: [8, 3], dashDot: [4, 3, 1, 3], lgDashDot: [8, 3, 1, 3], lgDashDotDot: [8, 3, 1, 3, 1, 3],
  sysDash: [3, 1], sysDot: [1, 1], sysDashDot: [3, 1, 1, 1], sysDashDotDot: [3, 1, 1, 1, 1, 1],
};
const SIZE = { sm: 2, med: 3, lg: 5 } as Record<string, number>;

function arrowEnd(el: El | undefined): ArrowEnd | undefined {
  const type = el?.str("type");
  if (type !== "triangle" && type !== "stealth" && type !== "diamond" && type !== "oval" && type !== "arrow") return undefined;
  return { type, width: SIZE[el?.str("w") ?? "med"] ?? 3, length: SIZE[el?.str("len") ?? "med"] ?? 3 };
}

/**
 * A line from its elements, the most specific first (the shape's `ln`, a placeholder's, the theme's):
 * each property comes from the first that says it. Null when there is no line.
 */
export async function readLine(list: (El | undefined)[], ctx: PaintContext, styleColour?: ColourContext["placeholder"]): Promise<Stroke | null> {
  const lines = list.filter((l): l is El => l !== undefined);
  const first = <T>(get: (l: El) => T | undefined): T | undefined => {
    for (const l of lines) {
      const v = get(l);
      if (v !== undefined) return v;
    }
    return undefined;
  };
  const fill = first(fillElement);
  const paint = await readFill(fill, styleColour ? { ...ctx, placeholder: styleColour } : ctx, { w: 1, h: 1 });
  if (!paint) return null;
  const custom = first((l) => l.at("custDash"));
  const preset = first((l) => l.at("prstDash"))?.str("val");
  const cap = first((l) => l.str("cap"));
  const dash = custom ? custom.all("ds").flatMap((d) => [d.pct("d") ?? 1, d.pct("sp") ?? 1]) : preset ? DASHES[preset] : undefined;
  return {
    paint,
    width: (first((l) => l.num("w")) ?? 9525) / EMU,
    ...(dash && dash.length > 0 && dash.some((d) => d > 0) ? { dash } : {}),
    cap: cap === "rnd" ? 1 : cap === "sq" ? 2 : 0,
    join: first((l) => l.at("miter")) ? 0 : first((l) => l.at("bevel")) ? 2 : 1,
    head: arrowEnd(first((l) => l.at("headEnd"))),
    tail: arrowEnd(first((l) => l.at("tailEnd"))),
  };
}
