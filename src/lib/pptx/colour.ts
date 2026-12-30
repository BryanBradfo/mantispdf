import type { El } from "./xml";

/** Red, green, blue and opacity, 0 to 1. */
export interface Colour {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** What a scheme colour name means where it is used: the theme through the master's colour map. */
export interface ColourContext {
  scheme(name: string): Colour | undefined;
  /** The colour a theme style is filled in with (`phClr`). */
  placeholder?: Colour;
}

export const BLACK: Colour = { r: 0, g: 0, b: 0, a: 1 };
export const WHITE: Colour = { r: 1, g: 1, b: 1, a: 1 };

const clamp = (v: number) => Math.min(1, Math.max(0, v));

export function hex(value: string | undefined): Colour | undefined {
  if (!value || !/^[0-9a-f]{6}$/i.test(value)) return undefined;
  const v = parseInt(value, 16);
  return { r: (v >> 16) / 255, g: ((v >> 8) & 255) / 255, b: (v & 255) / 255, a: 1 };
}

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

export function toHsl({ r, g, b }: Colour): [number, number, number] {
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

export function fromHsl(h: number, s: number, l: number, a: number): Colour {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const k = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((k % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(k) % 6];
  return { r: clamp(r + m), g: clamp(g + m), b: clamp(b + m), a };
}

/** The preset names used in practice, the rest of the CSS names being rare in presentations. */
const NAMED: Record<string, string> = {
  black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", lime: "00FF00", blue: "0000FF", yellow: "FFFF00", cyan: "00FFFF",
  aqua: "00FFFF", magenta: "FF00FF", fuchsia: "FF00FF", gray: "808080", grey: "808080", ltGray: "D3D3D3", lightGray: "D3D3D3", dkGray: "A9A9A9",
  darkGray: "A9A9A9", silver: "C0C0C0", maroon: "800000", olive: "808000", navy: "000080", purple: "800080", teal: "008080", orange: "FFA500",
  pink: "FFC0CB", brown: "A52A2A", gold: "FFD700", tomato: "FF6347", coral: "FF7F50", crimson: "DC143C", indigo: "4B0082", violet: "EE82EE",
  tan: "D2B48C", beige: "F5F5DC", ivory: "FFFFF0", khaki: "F0E68C", salmon: "FA8072", dkBlue: "00008B", darkBlue: "00008B", dkRed: "8B0000",
  darkRed: "8B0000", dkGreen: "006400", darkGreen: "006400", dkOrange: "FF8C00", darkOrange: "FF8C00", ltBlue: "ADD8E6", lightBlue: "ADD8E6",
  ltGreen: "90EE90", lightGreen: "90EE90", ltYellow: "FFFFE0", lightYellow: "FFFFE0", skyBlue: "87CEEB", steelBlue: "4682B4", royalBlue: "4169E1",
  slateGray: "708090", dimGray: "696969", whiteSmoke: "F5F5F5", chocolate: "D2691E", turquoise: "40E0D0", dodgerBlue: "1E90FF", limeGreen: "32CD32",
  forestGreen: "228B22", seaGreen: "2E8B57", yellowGreen: "9ACD32", greenYellow: "ADFF2F", hotPink: "FF69B4", deepPink: "FF1493",
};

const COLOUR_TAGS = ["srgbClr", "schemeClr", "sysClr", "prstClr", "scrgbClr", "hslClr"];

function base(el: El, ctx: ColourContext): Colour | undefined {
  switch (el.name) {
    case "srgbClr":
      return hex(el.str("val"));
    case "sysClr":
      return hex(el.str("lastClr")) ?? (el.str("val") === "window" ? WHITE : BLACK);
    case "schemeClr": {
      const name = el.str("val") ?? "";
      return name === "phClr" ? ctx.placeholder : ctx.scheme(name);
    }
    case "prstClr":
      return hex(NAMED[el.str("val") ?? ""]) ?? BLACK;
    case "scrgbClr":
      return { r: toGamma(clamp(el.pct("r") ?? 0)), g: toGamma(clamp(el.pct("g") ?? 0)), b: toGamma(clamp(el.pct("b") ?? 0)), a: 1 };
    case "hslClr":
      return fromHsl((el.num("hue") ?? 0) / 60_000, clamp(el.pct("sat") ?? 0), clamp(el.pct("lum") ?? 0), 1);
    default:
      return undefined;
  }
}

/** The colour of an element that is one (`srgbClr`...) or holds one (`solidFill`, `buClr`...). */
export function readColour(holder: El | undefined, ctx: ColourContext): Colour | undefined {
  const el = holder && (COLOUR_TAGS.includes(holder.name) ? holder : holder.any(...COLOUR_TAGS));
  let c = el && base(el, ctx);
  if (!el || !c) return undefined;
  const map = (f: (v: number) => number): Colour => ({ r: clamp(f(c!.r)), g: clamp(f(c!.g)), b: clamp(f(c!.b)), a: c!.a });
  const hsl = (f: (v: [number, number, number]) => [number, number, number]): Colour => {
    const [h, s, l] = f(toHsl(c!));
    return fromHsl(h, clamp(s), clamp(l), c!.a);
  };
  for (const mod of el.kids) {
    const v = mod.pct("val") ?? 0;
    switch (mod.name) {
      case "alpha": c = { ...c, a: clamp(v) }; break;
      case "alphaMod": c = { ...c, a: clamp(c.a * v) }; break;
      case "alphaOff": c = { ...c, a: clamp(c.a + v) }; break;
      case "lumMod": c = hsl(([h, s, l]) => [h, s, l * v]); break;
      case "lumOff": c = hsl(([h, s, l]) => [h, s, l + v]); break;
      case "lum": c = hsl(([h, s]) => [h, s, v]); break;
      case "satMod": c = hsl(([h, s, l]) => [h, s * v, l]); break;
      case "satOff": c = hsl(([h, s, l]) => [h, s + v, l]); break;
      case "sat": c = hsl(([h, , l]) => [h, v, l]); break;
      case "hueMod": c = hsl(([h, s, l]) => [h * v, s, l]); break;
      case "hueOff": c = hsl(([h, s, l]) => [h + (mod.num("val") ?? 0) / 60_000, s, l]); break;
      case "comp": c = hsl(([h, s, l]) => [h + 180, s, l]); break;
      case "shade": c = map((x) => toGamma(toLinear(x) * v)); break;
      case "tint": c = map((x) => toGamma(toLinear(x) * v + 1 - v)); break;
      case "inv": c = map((x) => 1 - x); break;
      case "gray": {
        const y: number = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
        c = { r: y, g: y, b: y, a: c.a };
        break;
      }
    }
  }
  return c;
}

export function mix(a: Colour, b: Colour, t: number): Colour {
  const at = (x: number, y: number) => x + (y - x) * t;
  return { r: at(a.r, b.r), g: at(a.g, b.g), b: at(a.b, b.b), a: at(a.a, b.a) };
}
