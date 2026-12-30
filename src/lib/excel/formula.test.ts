import { describe, expect, it } from "vitest";
import { ErrorValue, evaluate, like, Memory, Unsupported, type Context, type Scalar, type Value } from "./formula";

const NA = new ErrorValue("#N/A");
const CELLS: Value[][] = [
  [10, "apple", true],
  [20, "pear", null],
  [30, null, false],
  [NA, "a*b", 0],
];
const ctx = (row = 0, column = 0): Context => ({ row, column, baseRow: 0, baseColumn: 0, cell: (r, c) => CELLS[r]?.[c] ?? null, used: { r1: 0, c1: 0, r2: 3, c2: 2 }, budget: { left: 100_000 }, memory: new Memory() });
const at = (source: string, row = 0, column = 0) => evaluate(source, ctx(row, column));

describe("formulas of conditions", () => {
  it.each<[string, Scalar]>([
    ["1+2*3", 7],
    ["-2^2", 4],
    ["(1+2)*3", 9],
    ["10%", 0.1],
    ['"a"&"b"', "ab"],
    ["1<>2", true],
    ['"A"="a"', true],
    ["SUM(A1:A3)", 60],
    ["AND(A1=10,B1=\"apple\")", true],
    ["IF(A1>5,\"big\",\"small\")", "big"],
    ["MOD(ROW(),2)", 1],
    ["COUNTIF($A$1:$A$3,\">15\")", 2],
    ["ISBLANK(B3)", true],
    ["LEN(TRIM(B1))", 5],
    ["ISERROR(A4)", true],
    ["ISERR(A4)", false],
    ["ISNA(A4)", true],
    ["NOT(ISERROR(A4))", false],
    ["NOT(ISNUMBER(A4))", true],
    ["IFERROR(A4,0)=0", true],
    ["IFNA(A4,1)", 1],
    ["IFERROR(1/0,2)", 2],
    ["ISNA(1/0)", false],
    ["COUNT(A1:A4)", 3],
    ["COUNTIF(A1:C4,\"APPLE\")", 1],
    ["COUNTIF(A1:C4,20)", 1],
    ["COUNTIF(A1:C4,\"*p*\")", 2],
    ["COUNTIF(A1:C4,\"a~*b\")", 1],
  ])("%s", (source, out) => expect(at(source)).toEqual(out));

  it("moves relative references with the cell, and keeps fixed ones", () => {
    expect(at("A1", 1, 0)).toBe(20);
    expect(at("$A$1", 1, 0)).toBe(10);
    expect(at("$A1", 2, 2)).toBe(30);
    expect(at("A$1", 2, 1)).toBe("apple");
  });

  it("lets an error through, as a spreadsheet does", () => {
    for (const source of ["A4>5", "A4&\"\"", "SUM(A1:A4)", "AND(TRUE,A4)"]) expect(() => at(source)).toThrow("#N/A");
  });

  it("compares with wildcards in a time that does not explode", () => {
    expect(like("a".repeat(30_000), "*a*a*a*a*a*b")).toBe(false);
    expect(["abc", "ab", "a?c"].map((v) => like(v, "a?c"))).toEqual([true, false, true]);
    expect(like("abc", "a~?c")).toBe(false);
    expect(like("", "*")).toBe(true);
  });

  it("says when it cannot tell, instead of guessing", () => {
    expect(() => at("WEBSERVICE(A1)")).toThrow(Unsupported);
    expect(() => at("Other!A1")).toThrow(Unsupported);
  });
});
