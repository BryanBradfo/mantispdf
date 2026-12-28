import { describe, expect, it } from "vitest";
import { spread } from "./canvas";
import { hex, readColour, type ColourContext } from "./colour";
import { fromSymbolFont } from "./fonts";
import { shapeGeometry } from "./geometry";
import { formatNumber } from "./numberFormat";
import { resolvePart } from "./package";
import { matrixOps, num } from "./path";
import { PRESETS } from "./presets";
import { pixelCount } from "./render";
import { autoNumber } from "./text";
import { parseXml } from "./xml";

describe("xml", () => {
  it("drops prefixes and reads entities, CDATA, comments and attributes", () => {
    const root = parseXml(`<?xml version="1.0"?><!-- c --><a:p x:y='1 &lt; 2'><a:t>R&amp;D &#233;&#x1F600;</a:t><a:t><![CDATA[<b>]]></a:t></a:p>`);
    expect(root.name).toBe("p");
    expect(root.all("t").map((t) => t.text)).toEqual(["R&D é😀", "<b>"]);
  });
  it("refuses a broken document", () => {
    expect(() => parseXml("hello")).toThrow();
  });
  it("reads a tag holding one endless word at once", () => {
    const start = performance.now();
    const el = parseXml(`<a ${"x".repeat(500_000)} b="1" c = '2'/>`);
    expect([el.str("b"), el.str("c")]).toEqual(["1", "2"]);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("resolvePart", () => {
  it("follows relative and absolute targets", () => {
    expect(resolvePart("ppt/slides/slide1.xml", "../media/a.png")).toBe("ppt/media/a.png");
    expect(resolvePart("ppt/slides/slide1.xml", "/ppt/media/a.png")).toBe("ppt/media/a.png");
    expect(resolvePart("", "ppt/presentation.xml")).toBe("ppt/presentation.xml");
  });
});

describe("colour", () => {
  const ctx = { scheme: () => hex("336699") } as unknown as ColourContext;
  const read = (xml: string) => readColour(parseXml(`<f>${xml}</f>`), ctx)!;
  it("reads hexadecimal colours and transparency", () => {
    expect(read(`<srgbClr val="FF8000"><alpha val="50000"/></srgbClr>`)).toMatchObject({ r: 1, g: 128 / 255, b: 0, a: 0.5 });
  });
  it("lightens with lumMod and lumOff", () => {
    const c = read(`<srgbClr val="000000"><lumMod val="50000"/><lumOff val="50000"/></srgbClr>`);
    expect(c.r).toBeCloseTo(0.5, 2);
    expect(c.g).toBeCloseTo(c.b, 5);
  });
});

describe("gradients", () => {
  it("cover 0 to 1 whatever the stops given", () => {
    const [black, white] = [hex("000000")!, hex("FFFFFF")!];
    const stops = spread([{ at: 0.3, colour: black }, { at: 0.6, colour: white }]);
    expect(stops[0].at).toBe(0);
    expect(stops[stops.length - 1].at).toBe(1);
    for (let i = 1; i < stops.length; i++) expect(stops[i].at).toBeGreaterThan(stops[i - 1].at);
  });
});

describe("geometry", () => {
  it("draws every preset with finite numbers, wide, tall and flat", () => {
    for (const name of Object.keys(PRESETS))
      for (const [w, h] of [[200, 50], [50, 200], [100, 0]]) {
        const found = shapeGeometry(parseXml(`<spPr><prstGeom prst="${name}"/></spPr>`), w, h);
        expect(found, name).not.toBeNull();
        expect(JSON.stringify(found!.shape), `${name} ${w}x${h}`).not.toMatch(/null/);
      }
  });
  it("says when a preset is not known", () => {
    expect(shapeGeometry(parseXml(`<spPr><prstGeom prst="noSuchShape"/></spPr>`), 10, 10)?.known).toBe(false);
  });
});

describe("formatNumber", () => {
  it.each([
    [1234.5, "#,##0.00", "1,234.50"],
    [0.256, "0%", "26%"],
    [0.256, "0.0%", "25.6%"],
    [12, "General", "12"],
    [-5, "0;(0)", "(5)"],
    [1200, '"$"#,##0', "$1,200"],
    [3, undefined, "3"],
    [1_500_000, '0.0,,"M"', "1.5M"],
    [1500, '0.0,"K"', "1.5K"],
    [1500, "#,##0.0,", "1.5"],
    [12_000_000, '#,##0,,"M"', "12M"],
    [1.3, "[h]:mm", "31:12"],
    [0.05, "[h]:mm", "1:12"],
    [0.05, "mm:ss", "12:00"],
    [0.75, "h:mm AM/PM", "6:00 PM"],
    [45_292, "mm/dd/yyyy", "01/01/2024"],
  ])("%s as %s", (v, code, out) => {
    expect(formatNumber(v, code)).toBe(out);
  });
});

describe("num", () => {
  it("never writes an exponent", () => {
    for (const v of [1e27, -1e27, 1e-7, 0.00001, NaN, Infinity]) expect(num(v)).toMatch(/^-?\d+(\.\d+)?$/);
    expect(matrixOps([1e-5, 0, 0, 1e30, NaN, -0.5])).toBe("0.00001 0 0 1000000 0 -0.5");
  });
});

describe("pixelCount", () => {
  it("reads a PNG's size without unpacking it", () => {
    const png = new Uint8Array(40);
    png.set([0, 0, 0x75, 0x30, 0, 0, 0x75, 0x30], 16);
    expect(pixelCount(png, "image/png")).toBe(900_000_000);
  });
});

describe("bullets", () => {
  it.each([
    ["arabicPeriod", 3, "3."],
    ["alphaLcParenR", 28, "bb)"],
    ["romanUcPeriod", 14, "XIV."],
    ["arabicParenBoth", 2, "(2)"],
    ["alphaLcPeriod", -60, "a."],
  ])("%s %i", (type, n, out) => {
    expect(autoNumber(type, n)).toBe(out);
  });
  it("turns symbol font codes into real characters", () => {
    expect(fromSymbolFont("\uf0a7", "Wingdings")).toBe("▪");
    expect(fromSymbolFont("a", "Arial")).toBeNull();
  });
});

describe("PRESETS", () => {
  const NEW = "leftUpArrow quadArrowCallout curvedUpArrow swooshArrow callout1 accentBorderCallout3 ellipseRibbon2 leftRightRibbon horizontalScroll funnel actionButtonHome actionButtonMovie plaqueTabs chartStar flowChartOfflineStorage".split(" ");
  it("knows the rarer shapes", () => {
    for (const name of NEW) expect(PRESETS[name], name).toBeTypeOf("function");
  });
  it("gives finite outlines whatever the size and the adjust values", () => {
    for (const [name, draw] of Object.entries(PRESETS)) for (const [w, h] of [[100, 50], [1e-6, 40], [40, 1e-6]]) for (const forced of [undefined, 0, -1e9, 1e9]) {
      const { outlines } = draw(w, h, (_, fallback) => forced ?? fallback);
      const points = outlines.flatMap((o) => o.path.segments.flatMap((s) => s.slice(1) as number[]));
      expect(points.every(Number.isFinite), `${name} ${w}x${h} ${forced}`).toBe(true);
    }
  });
});
