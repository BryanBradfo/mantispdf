import type { Colour, ColourContext } from "./colour";
import { BLACK, readColour, WHITE } from "./colour";
import type { El } from "./xml";

export interface FontSet {
  latin: string;
  ea: string;
  cs: string;
}

/** Colours, fonts and style lists of a theme part. */
export class Theme {
  private readonly colours = new Map<string, Colour>();
  readonly major: FontSet;
  readonly minor: FontSet;
  readonly styles: El | undefined;

  constructor(theme: El | undefined, override?: El) {
    const elements = theme?.at("themeElements");
    const none: ColourContext = { scheme: () => undefined };
    for (const c of (override?.at("clrScheme") ?? elements?.at("clrScheme"))?.kids ?? []) {
      const colour = readColour(c, none);
      if (colour) this.colours.set(c.name, colour);
    }
    const fonts = override?.at("fontScheme") ?? elements?.at("fontScheme");
    const set = (el: El | undefined): FontSet => {
      const face = (n: string) => el?.at(n)?.str("typeface") ?? "";
      return { latin: face("latin") || "Calibri", ea: face("ea"), cs: face("cs") };
    };
    this.major = set(fonts?.at("majorFont"));
    this.minor = set(fonts?.at("minorFont"));
    this.styles = override?.at("fmtScheme") ?? elements?.at("fmtScheme");
  }

  colour(name: string): Colour | undefined {
    return this.colours.get(name) ?? (name === "lt1" ? WHITE : name === "dk1" ? BLACK : undefined);
  }

  /** The font a theme reference (`+mn-lt`) or a plain name stands for. */
  font(name: string): string {
    const m = /^\+(mj|mn)-(lt|ea|cs)$/.exec(name);
    if (!m) return name;
    const set = m[1] === "mj" ? this.major : this.minor;
    return m[2] === "lt" ? set.latin : m[2] === "ea" ? set.ea : set.cs;
  }
}

const DEFAULT_MAP: Record<string, string> = { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" };

/** Scheme names through a colour map (`p:clrMap`, or an override of it). */
export function colourContext(theme: Theme, map: El | undefined, placeholder?: Colour): ColourContext {
  return { scheme: (name) => theme.colour(map?.str(name) ?? DEFAULT_MAP[name] ?? name), placeholder };
}
