import { describe, expect, it } from "vitest";
import { formatNumber } from "./numbering";

describe("formatNumber", () => {
  it("writes the usual formats", () => {
    const cases: [number, string, string][] = [
      [4, "decimal", "4"], [4, "decimalZero", "04"], [1994, "upperRoman", "MCMXCIV"], [9, "lowerRoman", "ix"],
      [1, "lowerLetter", "a"], [26, "upperLetter", "Z"], [27, "upperLetter", "AA"], [28, "lowerLetter", "bb"], [3, "none", ""],
    ];
    for (const [n, format, text] of cases) expect(formatNumber(n, format), `${n} ${format}`).toBe(text);
  });
});
