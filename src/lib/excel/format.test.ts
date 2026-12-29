import { describe, expect, it } from "vitest";
import { builtInFormat, formatValue, general, Locale } from "./format";

const EN = new Locale("en-US");
const FR = new Locale("fr-FR");
const show = (v: number | string, code: string, locale = EN) => formatValue(v, code, locale).text;
/** Spaces of any width as plain ones. */
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

describe("number formats", () => {
  it.each([
    [1234.5, "0", "1235"],
    [1234.5, "0.00", "1234.50"],
    [1234567.891, "#,##0.00", "1,234,567.89"],
    [0.1256, "0%", "13%"],
    [0.1256, "0.0%", "12.6%"],
    [1234567, "#,##0,", "1,235"],
    [1234567, "0.0,,", "1.2"],
    [12, "0000", "0012"],
    [0.5, "#.##", ".5"],
    [0, "#", ""],
    [-5, "0;(0)", "(5)"],
    [0, '0;-0;"none"', "none"],
    [-3, "0", "-3"],
    [-0.001, "0.00", "0.00"],
    [12345, "0.00E+00", "1.23E+04"],
    [1.5, "# ?/?", "1 1/2"],
    [0.333333333, "?/?", "1/3"],
    [5, '"No. "0', "No. 5"],
    [1234.5, "\\$#,##0.00", "$1,234.50"],
    [1234.5, "[$€-407] 0.00", "€ 1234.50"],
    [5551234567, "(000) 000-0000", "(555) 123-4567"],
    [1.005, "0.00", "1.01"],
    [2.675, "0.00", "2.68"],
  ])("%s as %s", (v, code, out) => expect(show(v, code)).toBe(out));

  it("picks a section by condition and names a colour", () => {
    expect(formatValue(150, "[Red][>100]0;[Blue]0", EN)).toMatchObject({ text: "150", colour: expect.stringMatching(/red/i) as string });
    expect(formatValue(50, "[Red][>100]0;[Blue]0", EN)).toMatchObject({ text: "50", colour: expect.stringMatching(/blue/i) as string });
  });

  it("writes text in its own section, and leaves it alone without one", () => {
    expect(show("abc", '0;0;0;"<"@">"')).toBe("<abc>");
    expect(show("abc", "0.00")).toBe("abc");
  });

  it("follows the region for decimals, groups and dates", () => {
    expect(plain(show(1234567.5, "#,##0.00", FR))).toBe("1 234 567,50");
    expect(show(46037, builtInFormat(14), EN)).toBe("1/15/2026");
    expect(show(46037, builtInFormat(14), FR)).toBe("15/01/2026");
    expect(show(46037, "d mmmm yyyy", FR)).toBe("15 janvier 2026");
  });
});

describe("dates and times", () => {
  it.each([
    [1, "yyyy-mm-dd", "1900-01-01"],
    [59, "yyyy-mm-dd", "1900-02-28"],
    // 60 is a day that never was: the count skips it.
    [61, "yyyy-mm-dd", "1900-03-01"],
    [46037, "dddd, mmm d, yy", "Thursday, Jan 15, 26"],
    [46037.75, "h:mm AM/PM", "6:00 PM"],
    [46037.75, "hh:mm:ss", "18:00:00"],
    [1.5, "[h]:mm", "36:00"],
    [0.0423611, "mm:ss", "01:00"],
    [0.5, "h:mm", "12:00"],
    [46037, "mmmmm", "J"],
    [0, "m/d/yyyy", "1/0/1900"],
    [60, "m/d/yyyy", "2/29/1900"],
    [61, "m/d/yyyy", "3/1/1900"],
    [-5, "@", "-5"],
    [0.75, "h:mm a/p", "6:00 p"],
  ])("%s as %s", (v, code, out) => expect(show(v, code)).toBe(out));

  it("counts from 1904 when the workbook does, and refuses a date before the first", () => {
    expect(formatValue(0, "yyyy-mm-dd", EN, true).text).toBe("1904-01-01");
    expect(formatValue(-1, "yyyy-mm-dd", EN).invalid).toBe(true);
  });
});

describe("General", () => {
  it("shows what fits, rounding rather than cutting", () => {
    expect(general(0.1 + 0.2, EN)).toBe("0.3");
    expect(general(1234567890123, EN)).toBe("1.23457E+12");
    expect(general(3.14159265358979, EN)).toBe("3.141592654");
    expect(general(3.14159265358979, EN, 5)).toBe("3.142");
    expect(general(1.5, FR)).toBe("1,5");
    expect(general(-42, EN)).toBe("-42");
    expect(general(1e-10, EN)).toBe("1E-10");
    expect(general(-1e-9, EN)).toBe("-0.000000001");
    expect(general(0.00001234567, EN)).toBe("1.23457E-05");
    expect(general(-112345900000, EN)).toBe("-1.12346E+11");
  });
});
