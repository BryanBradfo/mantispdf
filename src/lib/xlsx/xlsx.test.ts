// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Segment } from "../docx/graphics";
import type { TextPiece } from "../markdown/types";
import { dropHidingMerges, foldHeaderLines, foldWrappedLines, hasHeader, joinAcrossPages, joinStacked, pdfToXlsx, type SheetLabels, type XlsxDocLike, type XlsxOptions, type XTable } from "./convert";
import { findTextGrids, withoutLineNumbers } from "./grid";
import { findRuleTables } from "./rules";
import { cellValue, columnRule, dateShape, decideDateOrder, decideMark, joinCellLines, looksNumeric, parseDate, parseNumber, type ColumnRule } from "./values";
import { colName, sheetNames, sheetToCsv, visibleMerges, writeXlsx, type SheetModel } from "./writer";

const ROOT = resolve(__dirname, "../../..");
const EN: ColumnRule = { mark: ".", order: "mdy", group: false, parens: true, parensPercent: false };
const FR: ColumnRule = { mark: ",", order: "dmy", group: false, parens: true, parensPercent: false };
const num = (text: string, rule = EN) => {
  const v = cellValue(text, rule);
  return v.kind === "number" ? [v.value, v.format] : v.kind;
};

describe("numbers", () => {
  it("reads English and French writings, with their decimals and thousands", () => {
    expect(num("1,234.56")).toEqual([1234.56, "#,##0.00"]);
    expect(num("1234.5")).toEqual([1234.5, "0.0"]);
    expect(num("42")).toEqual([42, "0"]);
    expect(num("1 234,56", FR)).toEqual([1234.56, "#,##0.00"]);
    expect(num("1\u202f234,56", FR)).toEqual([1234.56, "#,##0.00"]);
    expect(num("1\u00a0234\u00a0567,8", FR)).toEqual([1234567.8, "#,##0.0"]);
    expect(num("1.234,56", FR)).toEqual([1234.56, "#,##0.00"]);
    expect(num("1'234.50")).toEqual([1234.5, "#,##0.00"]);
  });

  it("reads negatives: minus, parentheses, a trailing minus", () => {
    expect(num("-12.50")).toEqual([-12.5, "0.00"]);
    expect(num("\u221212.50")).toEqual([-12.5, "0.00"]);
    expect(num("(1,234.56)")).toEqual([-1234.56, "#,##0.00;(#,##0.00)"]);
    expect(num("12,50-", FR)).toEqual([-12.5, "0.00"]);
    expect(num("+3")).toEqual([3, "0"]);
  });

  it("keeps currency symbols and codes, and percentages, in the number format", () => {
    expect(num("$1,234.50")).toEqual([1234.5, '"$"#,##0.00']);
    expect(num("($25.00)")).toEqual([-25, '"$"0.00;("$"0.00)']);
    expect(num("12,50 €", FR)).toEqual([12.5, '0.00\\ "€"']);
    expect(num("€12.50")).toEqual([12.5, '"€"0.00']);
    expect(num("1 250,00 EUR", FR)).toEqual([1250, '#,##0.00\\ "EUR"']);
    expect(num("CHF 99.90")).toEqual([99.9, '"CHF"\\ 0.00']);
    expect(num("£7")).toEqual([7, '"£"0']);
    expect(num("5.5 %")).toEqual([0.055, "0.0%"]);
    expect(num("12,3%", FR)).toEqual([0.123, "0.0%"]);
    expect(num("20%")).toEqual([0.2, "0%"]);
  });

  it("keeps codes, identifiers and phone numbers as text", () => {
    for (const code of [
      "00123",
      "0612345678",
      "FR76 3000 6000 0112 3456 7890 189",
      "4970101234567890123",
      "+33 6 12 34 56 78",
      "06 12 34 56 78",
      "(555) 123-4567",
      "555-1234",
      "AB-1042",
      "2.0×10\u22124",
      "1.2.3",
      "N° 0001234",
      "$12 %",
    ])
      expect(cellValue(code, EN).kind, code).toBe("text");
    // A dot decimal does not fit a column that reads commas as decimals: text, not a guess.
    expect(cellValue("1,234.56", FR).kind).toBe("text");
    expect(parseNumber("0,50", ",")?.value).toBe(0.5);
  });

  it("decides the decimal mark from the whole column", () => {
    // "1,234" alone fits both readings; "12,50" settles the column on a decimal comma.
    expect(decideMark(["1,234", "12,50"])).toBe(",");
    expect(decideMark(["1,234", "1,234.50"])).toBe(".");
    expect(decideMark(["1,234", "1 234"])).toBeNull();
    const rule = columnRule(["1,234", "12,50"], { mark: ".", order: "mdy" });
    expect(rule.mark).toBe(",");
    expect(cellValue("1,234", rule)).toMatchObject({ kind: "number", value: 1.234 });
    // Undecided: the document's mark.
    expect(columnRule(["1,234"], { mark: ",", order: "dmy" }).mark).toBe(",");
    expect(columnRule(["1,234"], { mark: ".", order: "mdy" })).toMatchObject({ mark: ".", group: true });
    expect(cellValue("1,234", columnRule(["1,234"], { mark: ".", order: "mdy" }))).toMatchObject({ value: 1234 });
    // Nothing in the document decides: no guess from the page language, ambiguous cells stay text.
    const none = columnRule(["1,234", "12,345", "1 234", "42"], { mark: null, order: "dmy" });
    expect(none.mark).toBeNull();
    expect(["1,234", "12,345", "1 234", "42"].map((t) => cellValue(t, none))).toEqual([
      { kind: "text", text: "1,234" },
      { kind: "text", text: "12,345" },
      expect.objectContaining({ kind: "number", value: 1234, format: "#,##0" }),
      expect.objectContaining({ kind: "number", value: 42 }),
    ]);
  });

  it("gives every number of a column the thousands separator when one cell has it", () => {
    const rule = columnRule(["1 050,00", "8,40"], { mark: ".", order: "mdy" });
    expect(rule).toMatchObject({ mark: ",", group: true });
    expect(cellValue("8,40", rule)).toMatchObject({ value: 8.4, format: "#,##0.00" });
  });

  it("does not give a percentage the thousands separator of its column", () => {
    expect(parseNumber("20%", ".", { group: true })?.format).toBe("0%");
    expect(parseNumber("$6.90", ".", { group: true })?.format).toBe('"$"#,##0.00');
  });

  it("reads parentheses as negative only in a column that writes no minus sign and is no column of percentages", () => {
    const fb = { mark: "." as const, order: "mdy" as const };
    const value = (t: string, col: string[]) => cellValue(t, columnRule(col, fb));
    // Accounting: parentheses are the column's negatives.
    expect(value("(1,234.56)", ["1,234.56", "(1,234.56)", "12.00"])).toMatchObject({ kind: "number", value: -1234.56 });
    expect(value("($25.00)", ["$129.00", "($25.00)"])).toMatchObject({ kind: "number", value: -25 });
    // Regression output: coefficients with minus signs, standard errors in parentheses.
    const reg = ["0.123", "(0.045)", "-0.210", "(0.051)"];
    expect(value("(0.045)", reg)).toEqual({ kind: "text", text: "(0.045)" });
    expect(value("-0.210", reg)).toMatchObject({ kind: "number", value: -0.21 });
    // A share in parentheses beside a count, not a negative; among money it is one.
    expect(value("(80.56%)", ["1,234 (80.56%)", "(80.56%)", "(12.5%)"])).toEqual({ kind: "text", text: "(80.56%)" });
    expect(value("(5%)", ["$1,200.00", "(5%)"])).toMatchObject({ kind: "number", value: -0.05 });
    // Equation and note numbers stay text.
    expect(["(1)", "(2)", "(3a)"].map((t) => value(t, ["(1)", "(2)", "(3a)"]).kind)).toEqual(["text", "text", "text"]);
  });

  it("writes plain CSV numbers, exact", () => {
    expect(parseNumber("1 234,56", ",")).toMatchObject({ csv: "1234.56" });
    expect(parseNumber("(25.00)", ".")).toMatchObject({ csv: "-25.00" });
    expect(parseNumber("5.5 %", ".")).toMatchObject({ csv: "5.5%", value: 0.055 });
  });
});

describe("dates", () => {
  const serial = (text: string, order: "dmy" | "mdy" = "dmy") => {
    const v = parseDate(text, order);
    return v && [v.iso, v.serial, v.format];
  };

  it("reads numeric, ISO and named-month dates into serial numbers", () => {
    expect(serial("03/01/2026")).toEqual(["2026-01-03", 46025, "dd/mm/yyyy"]);
    expect(serial("03/01/2026", "mdy")).toEqual(["2026-03-01", 46082, "mm/dd/yyyy"]);
    expect(serial("2026-01-15")).toEqual(["2026-01-15", 46037, "yyyy-mm-dd"]);
    expect(serial("12 Jan 2026")).toEqual(["2026-01-12", 46034, "d mmm yyyy"]);
    expect(serial("12 janv. 2026")).toEqual(["2026-01-12", 46034, "d mmm yyyy"]);
    expect(serial("1er février 2026")).toEqual(["2026-02-01", 46054, "d mmm yyyy"]);
    expect(serial("Dec 3, 2026")).toEqual(["2026-12-03", 46359, "d mmm yyyy"]);
    expect(serial("3.1.2026")).toEqual(["2026-01-03", 46025, "dd/mm/yyyy"]);
    expect(serial("1900-01-01")).toEqual(["1900-01-01", 1, "yyyy-mm-dd"]);
    expect(serial("1900-02-28")).toEqual(["1900-02-28", 59, "yyyy-mm-dd"]);
    expect(serial("1900-03-01")).toEqual(["1900-03-01", 61, "yyyy-mm-dd"]);
  });

  it("keeps impossible or partial dates as text", () => {
    expect(parseDate("31/02/2026", "dmy")).toBeNull();
    expect(parseDate("13/13/2026", "dmy")).toBeNull();
    expect(dateShape("02/01")).toBeNull();
    // Dotted triples with a short last part are versions or section numbers.
    for (const v of ["1.2.10", "2.1.12", "3.1.26"]) expect(cellValue(v, EN).kind, v).toBe("text");
    expect(dateShape("12 Foo 2026")).toBeNull();
    expect(cellValue("2026-13-01", EN).kind).toBe("text");
  });

  it("settles day and month for a whole column; the page language breaks a tie", () => {
    expect(decideDateOrder(["03/01/2026", "13/01/2026"])).toBe("dmy");
    expect(decideDateOrder(["01/13/2026", "03/01/2026"])).toBe("mdy");
    expect(decideDateOrder(["03/01/2026", "04/02/2026"])).toBeNull();
    expect(columnRule(["03/01/2026", "04/02/2026"], { mark: ",", order: "dmy" }).order).toBe("dmy");
    expect(columnRule(["03/01/2026", "04/02/2026"], { mark: ".", order: "mdy" }).order).toBe("mdy");
    // One day over 12 decides the column, whatever the language says.
    const rule = columnRule(["03/01/2026", "13/01/2026"], { mark: ".", order: "mdy" });
    expect(cellValue("03/01/2026", rule)).toMatchObject({ kind: "date", iso: "2026-01-03" });
  });
});

describe("text cells", () => {
  it("are trimmed with their spaces collapsed, and stay strings when they look like formulas", () => {
    expect(cellValue("  Cordless\u00a0 drill \n 18 V ", EN)).toEqual({ kind: "text", text: "Cordless drill 18 V" });
    for (const f of ["=SUM(A1:A9)", "+cmd|' /C calc'!A0", "-10% loyalty", "@SUM(1)"]) expect(cellValue(f, EN)).toEqual({ kind: "text", text: f });
    expect(cellValue("1,234.56", null)).toEqual({ kind: "text", text: "1,234.56" });
  });

  it("joins a word cut by a hyphen at a line end", () => {
    expect(joinCellLines("mathemat-", "ical texts")).toBe("mathematical texts");
    expect(joinCellLines("SALAIRE", "JANVIER")).toBe("SALAIRE JANVIER");
    expect(joinCellLines("AB-", "Cd")).toBe("AB- Cd");
  });

  it("tells numbers and dates from equation numbers", () => {
    expect(looksNumeric("2 450,18")).toBe(true);
    expect(looksNumeric("03/01/2026")).toBe(true);
    expect(looksNumeric("(3)")).toBe(false);
    expect(looksNumeric("(25.00)")).toBe(true);
    expect(looksNumeric("Total")).toBe(false);
  });
});

/* ------------------------------------------------------------------------------------------------ */

/** A run of text drawn at x (left edge) or ending at x (right-aligned). */
const at = (str: string, x: number, y: number, o: { size?: number; right?: boolean; font?: string } = {}): TextPiece => {
  const size = o.size ?? 9;
  const width = str.length * size * 0.5;
  return { str, x: o.right ? x - width : x, y, width, size, font: o.font };
};
const bold = (p: TextPiece) => p.font === "B";

function statementPage(): TextPiece[] {
  const ps: TextPiece[] = [
    at("Banque Exemple", 50, 60, { size: 16, font: "B" }),
    at("RELEVÉ DE COMPTE", 330, 60, { size: 12, font: "B" }),
    at("IBAN FR76 3000 6000 0112 3456 7890 189", 50, 120),
    at("Date", 50, 160, { font: "B" }),
    at("Libellé", 118, 160, { font: "B" }),
    at("Débit", 470, 160, { right: true, font: "B" }),
    at("Crédit", 545, 160, { right: true, font: "B" }),
  ];
  const rows: [string, string[], string, string][] = [
    ["02/01/2026", ["SOLDE PRÉCÉDENT"], "", "2 450,18"],
    ["03/01/2026", ["CARTE BOULANGERIE DU MARCHÉ", "PARIS 11E"], "8,40", ""],
    ["06/01/2026", ["VIR SEPA RECU DUPONT", "SALAIRE JANVIER"], "", "2 312,45"],
    ["13/01/2026", ["CHEQUE 0001234"], "120,00", ""],
    ["15/01/2026", ["PRLV SEPA ORANGE SA"], "1 039,99", ""],
  ];
  let y = 176;
  for (const [date, label, debit, credit] of rows) {
    ps.push(at(date, 50, y), at(label[0], 118, y));
    if (debit) ps.push(at(debit, 470, y, { right: true }));
    if (credit) ps.push(at(credit, 545, y, { right: true }));
    for (const more of label.slice(1)) ps.push(at(more, 118, (y += 11)));
    y += 16;
  }
  ps.push(at("Les opérations sont présentées par date de comptabilisation.", 50, y + 40, { size: 8 }));
  return ps;
}

describe("tables without rules (text in columns)", () => {
  it("reads a bank statement: header, wrapped labels joined to their row, amounts in their column", () => {
    const grids = findTextGrids(statementPage(), bold);
    expect(grids).toHaveLength(1);
    const rows = grids[0].rows.map((r) => r.cells);
    expect(rows).toEqual([
      ["Date", "Libellé", "Débit", "Crédit"],
      ["02/01/2026", "SOLDE PRÉCÉDENT", "", "2 450,18"],
      ["03/01/2026", "CARTE BOULANGERIE DU MARCHÉ PARIS 11E", "8,40", ""],
      ["06/01/2026", "VIR SEPA RECU DUPONT SALAIRE JANVIER", "", "2 312,45"],
      ["13/01/2026", "CHEQUE 0001234", "120,00", ""],
      ["15/01/2026", "PRLV SEPA ORANGE SA", "1 039,99", ""],
    ]);
    expect(grids[0].rows[0].bold).toBe(true);
    // The title block, the IBAN and the closing note stay out.
    expect([...grids[0].pieces].some((p) => p.str.startsWith("IBAN") || p.str.startsWith("Les opérations"))).toBe(false);
  });

  it("reads a price list between two paragraphs", () => {
    const para = (y: number) => at("These prices apply to every order placed from the date shown on each line of this list.", 50, y, { size: 10 });
    const ps = [para(100), para(114)];
    const lines = [
      ["Ref", "Product", "Price", "Valid from"],
      ["P-100", "Espresso beans, 1 kg", "24.90", "2026-01-15"],
      ["P-205", "Ceramic cup", "6.00", "2026-02-01"],
      ["P-311", "Espresso machine", "1,250.00", "2026-03-10"],
    ];
    lines.forEach((l, i) => {
      const y = 160 + 18 * i;
      ps.push(at(l[0], 50, y, { size: 10 }), at(l[1], 100, y, { size: 10 }), at(l[2], 410, y, { size: 10, right: true }), at(l[3], 470, y, { size: 10 }));
    });
    ps.push(para(260), para(274));
    const grids = findTextGrids(ps, bold);
    expect(grids).toHaveLength(1);
    expect(grids[0].rows.map((r) => r.cells)).toEqual(lines);
  });

  it("does not read a two-column article or a paragraph as a table", () => {
    const words = "the committee reviewed the results of each regional site and compared them with targets".split(" ");
    const line = (i: number) => words.slice(i % 5, (i % 5) + 9).join(" ");
    const article: TextPiece[] = [];
    for (let i = 0; i < 30; i++) article.push(at(line(i), 50, 100 + 12 * i, { size: 9.5 }), at(line(i + 2), 320, 100 + 12 * i, { size: 9.5 }));
    expect(findTextGrids(article, bold)).toEqual([]);
    const paragraph = Array.from({ length: 12 }, (_, i) => at(`${line(i)} 2026 and 1,234 units`, 50, 100 + 12 * i, { size: 10 }));
    expect(findTextGrids(paragraph, bold)).toEqual([]);
  });

  it("does not read chart tick labels (staggered columns) as a table", () => {
    const ps: TextPiece[] = [];
    ["0.6", "0.5", "0.4"].forEach((v, i) => ps.push(at(v, 100, 100 + 20 * i), at(v, 300, 100 + 20 * i)));
    ["0.8", "0.6", "0.4"].forEach((v, i) => ps.push(at(v, 200, 110 + 20 * i), at(v, 400, 110 + 20 * i)));
    expect(findTextGrids(ps, bold)).toEqual([]);
  });

  it("ends a table at a caption line", () => {
    const ps: TextPiece[] = [];
    for (let i = 0; i < 4; i++) ps.push(at(`site${i}.com`, 50, 100 + 11 * i), at(`${1000 + i}`, 200, 100 + 11 * i, { right: true }));
    ps.push(at("Table 3: Most common domains.", 50, 100 + 11 * 4));
    const grids = findTextGrids(ps, bold);
    expect(grids).toHaveLength(1);
    expect(grids[0].rows).toHaveLength(4);
  });

  it("leaves margin line numbers out", () => {
    const ps = Array.from({ length: 20 }, (_, i) => at(String(200 + i), 60, 100 + 12 * i, { right: true }));
    ps.push(...Array.from({ length: 20 }, (_, i) => at("Some body text of the paper on this line.", 108, 100 + 12 * i)));
    expect(withoutLineNumbers(ps, 612)).toHaveLength(20);
  });
});

describe("tables beside other text", () => {
  it("leaves out a paragraph of the page's other column that lines up with a table", () => {
    const prose = [
      "EEE makes these distinctions ex-",
      "plicit. Recording the evaluation back-",
      "end, dataset version, and normaliza-",
      "tion convention prevents results from",
      "being compared merely because they",
    ];
    const ps: TextPiece[] = [];
    const rows = [
      ["Model", "Token PPL", "Word PPL"],
      ["OPT-6.7B", "10.8605", "12.2907"],
      ["Llama-2-7B", "5.4687", "8.7939"],
      ["Falcon-7B", "7.1234", "9.0001"],
    ];
    prose.forEach((l, i) => ps.push(at(l, 50, 600 + 11 * i, { size: 10 })));
    rows.forEach((r, i) => ps.push(at(r[0], 330, 611 + 11 * i, { size: 10 }), at(r[1], 450, 611 + 11 * i, { size: 10, right: true }), at(r[2], 520, 611 + 11 * i, { size: 10, right: true })));
    const grids = findTextGrids(ps, bold);
    expect(grids).toHaveLength(1);
    expect(grids[0].rows.map((r) => r.cells)).toEqual(rows);
    // The paragraph's lines stay out of the table (they go back to the page's text).
    expect([...grids[0].pieces].some((p) => prose.includes(p.str))).toBe(false);
  });

  it("keeps a web address column (long single tokens) as a column", () => {
    const ps: TextPiece[] = [];
    ["Resiliparse", "HTML-Text", "Inscripts", "BoilerPy"].forEach((m, i) => {
      const y = 100 + 12 * i;
      ps.push(at(m, 50, y), at(`${(3.99 + i * 7).toFixed(2)}`, 200, y, { right: true }), at(`https://github.com/x/${m.toLowerCase()}`, 230, y));
    });
    expect(findTextGrids(ps, bold)[0].rows[0].cells).toHaveLength(3);
  });

  it("cuts a number off the label before it, half an em away", () => {
    const ps: TextPiece[] = [];
    ["Pythia-6.9B [13]", "Vicuna-7B v1.3 [20]", "Falcon-7B [5]"].forEach((label, i) => {
      const y = 100 + 10 * i;
      // Labels right-aligned, the first value 0.6 em after them.
      ps.push(at(label, 150, y, { right: true }), at("100", 150 + 0.6 * 9, y), at("99.1", 180, y), at("98.2", 220, y));
    });
    const rows = findTextGrids(ps, bold)[0].rows.map((r) => r.cells);
    expect(rows[0]).toEqual(["Pythia-6.9B [13]", "100", "99.1", "98.2"]);
  });
});

describe("tables with horizontal rules only", () => {
  const rule = (at: number, from = 100, to = 500, width = 0.5): Segment => ({ dir: "h", at, from, to, width });
  const row = (y: number, cells: string[]) => cells.map((c, i) => at(c, 110 + 130 * i, y));

  it("keeps a tall table whole and cuts two tables of the same width at the heavy closing rule and at a caption", () => {
    const ps: TextPiece[] = [...row(115, ["Model", "Score", "Rank"])];
    for (let i = 0; i < 30; i++) ps.push(...row(135 + 12 * i, [`m${i}`, `${(90 - i / 10).toFixed(1)}`, `${i + 1}`]));
    ps.push(at("Table 2. Second results.", 110, 530));
    ps.push(...row(560, ["Model", "Score", "Rank"]), ...row(580, ["x", "1.5", "1"]), ...row(592, ["y", "2.5", "2"]));
    const h = [rule(105, 100, 500, 0.8), rule(122), rule(500, 100, 500, 0.8), rule(550, 100, 500, 0.8), rule(567), rule(600, 100, 500, 0.8)];
    const tables = findRuleTables(h, ps, 792);
    expect(tables.map((t) => [t.y0, t.y1, t.rows, t.cols.length - 1])).toEqual([
      [105, 500, 31, 3],
      [550, 600, 3, 3],
    ]);
  });

  it("takes a column gap narrower than 1 em only when every row uses it", () => {
    // Name and share pairs 0.8 em apart, as in a table of fill rates.
    const ps: TextPiece[] = [...row(115, ["Model", "", ""])];
    ["model name", "model parameters", "model license"].forEach((n, i) => {
      const y = 135 + 12 * i;
      ps.push(at(n, 110, y), at(`${10 + i}%`, 210, y, { right: true }), at(`metric ${i}`, 210 + 0.8 * 9, y), at(`${20 + i}%`, 330, y, { right: true }));
    });
    const [t] = findRuleTables([rule(105, 100, 500, 0.8), rule(122), rule(175, 100, 500, 0.8)], ps, 792);
    expect(t.cols.length - 1).toBe(4);
  });

  it("does not take the gridlines of a chart for a table", () => {
    const ps = [at("0.2", 110, 140), at("0.4", 110, 100), at("Age", 300, 190)];
    const h = Array.from({ length: 12 }, (_, i) => rule(90 + 9 * i, 100, 190, 0.23));
    expect(findRuleTables(h, ps, 792)).toEqual([]);
  });
});

/* ------------------------------------------------------------------------------------------------ */

const xrow = (cells: string[], y = 0, isBold = false) => ({ cells, bold: cells.map(() => isBold), top: y, y, size: 9 });
const table = (page: number, rows: ReturnType<typeof xrow>[], gutters: [number, number][], o: Partial<XTable> = {}): XTable => ({
  page,
  lastPage: page,
  y0: rows[0]?.y ?? 0,
  y1: rows[rows.length - 1]?.y ?? 0,
  ncols: gutters.length + 1,
  gutters,
  rows,
  merges: [],
  header: hasHeader(rows),
  kind: "text",
  ...o,
});

describe("folding lines", () => {
  it("joins a question and its answer wrapping side by side, and the end of a question alone", () => {
    const t = table(0, [
      xrow(["Field", "Answer"], 100),
      xrow(["What do the instances that comprise the", "The instances are text documents extracted"], 120),
      xrow(["dataset represent?", "from mathematics-related webpages from"], 130),
      xrow(["", "Common Crawl."], 140),
      xrow(["Is there a label or target associated with", "No."], 160),
      xrow(["each instance?", ""], 170),
      xrow(["How many instances are there?", "6.3 mil-"], 190),
      xrow(["", "lion documents."], 200),
    ], [[300, 310]], { kind: "rules", header: true });
    foldWrappedLines(t);
    expect(t.rows.map((r) => r.cells)).toEqual([
      ["Field", "Answer"],
      ["What do the instances that comprise the dataset represent?", "The instances are text documents extracted from mathematics-related webpages from Common Crawl."],
      ["Is there a label or target associated with each instance?", "No."],
      ["How many instances are there?", "6.3 million documents."],
    ]);
  });

  it("drops a header merge once a folded header line puts text under it", () => {
    const t = table(0, [
      xrow(["Benchmark", "Focus", "Verif. Capabilities", "", "", ""], 100),
      xrow(["", "", "reward", "V", "S", "C"], 108),
      xrow(["OSWorld", "Computer use", "✓", "✓", "✗", "✗"], 120),
      xrow(["BrowseComp", "Web research", "✓", "✗", "✓", "✗"], 130),
    ], [[1, 1], [2, 2], [3, 3], [4, 4], [5, 5]], { kind: "rules", header: true, merges: [{ row: 0, col: 2, span: 4 }] });
    foldHeaderLines(t);
    expect(t.rows[0].cells).toEqual(["Benchmark", "Focus", "Verif. Capabilities reward", "V", "S", "C"]);
    dropHidingMerges(t);
    expect(t.merges).toEqual([]);
  });
});

describe("tables over several pages", () => {
  const head = ["Date", "Label", "Amount"];
  const g: [number, number][] = [
    [100, 115],
    [300, 360],
  ];

  it("joins the next page's table: same columns, header repeated (dropped) or not", () => {
    const a = table(0, [xrow(head, 100, true), xrow(["03/01/2026", "Bakery", "8,40"], 116), xrow(["05/01/2026", "Power", "74,00"], 132)], g);
    const b = table(1, [xrow(head, 60, true), xrow(["02/02/2026", "Cinema", "23,80"], 76), xrow(["03/02/2026", "Rent", "650,00"], 92)], [
      [101, 112],
      [310, 365],
    ]);
    const c = table(2, [xrow(["04/03/2026", "Books", "12,00"], 60), xrow(["05/03/2026", "Train", "89,90"], 76)], g);
    const joined = joinAcrossPages([a, b, c], [612, 612, 612]);
    expect(joined).toHaveLength(1);
    expect(joined[0].rows.map((r) => r.cells[1])).toEqual(["Label", "Bakery", "Power", "Cinema", "Rent", "Books", "Train"]);
    expect(joined[0].lastPage).toBe(2);
  });

  it("keeps tables apart when the columns move, the header changes or a page is skipped", () => {
    const a = table(0, [xrow(head, 100, true), xrow(["03/01/2026", "Bakery", "8,40"], 116), xrow(["05/01/2026", "Power", "74,00"], 132)], g);
    const moved = table(1, [xrow(["02/02/2026", "Cinema", "23,80"], 76), xrow(["03/02/2026", "Rent", "650,00"], 92)], [
      [150, 170],
      [300, 360],
    ]);
    const other = table(1, [xrow(["Ref", "Product", "Price"], 60, true), xrow(["P-1", "Cup", "6.00"], 76), xrow(["P-2", "Mug", "7.00"], 92)], g);
    const later = table(2, [xrow(["02/02/2026", "Cinema", "23,80"], 76), xrow(["03/02/2026", "Rent", "650,00"], 92)], g);
    expect(joinAcrossPages([a, moved], [612, 612])).toHaveLength(2);
    expect(joinAcrossPages([a, other], [612, 612])).toHaveLength(2);
    expect(joinAcrossPages([a, later], [612, 612, 612])).toHaveLength(2);
  });

  it("puts a header set apart between rules on top of the body under it", () => {
    const header = table(0, [xrow(["Code", "Language", "Res."], 160), xrow(["", "", "level"], 168)], [
      [140, 140],
      [330, 330],
    ], { kind: "rules", header: false });
    const body = table(0, [xrow(["acm_arab", "Iraqi Arabic", "5"], 190), xrow(["acq_arab", "Yemeni Arabic", "5"], 200), xrow(["aeb_arab", "Tunisian Arabic", "4"], 210)], [
      [120, 150],
      [300, 350],
    ]);
    const joined = joinStacked([header, body], 612);
    expect(joined).toHaveLength(1);
    expect(joined[0].header).toBe(true);
    expect(joined[0].rows.map((r) => r.cells)).toEqual([
      ["Code", "Language", "Res. level"],
      ["acm_arab", "Iraqi Arabic", "5"],
      ["acq_arab", "Yemeni Arabic", "5"],
      ["aeb_arab", "Tunisian Arabic", "4"],
    ]);
  });
});

/* ------------------------------------------------------------------------------------------------ */

describe("the .xlsx package", () => {
  it("names sheets the way Excel accepts: no []:*?/\\, 31 characters, unique, not History", () => {
    expect(sheetNames(["Page 1, table 1", "a/b:c*d?e[f]g\\h", "x".repeat(40), "PAGE 1, TABLE 1", "history", "", "'quoted'"])).toEqual([
      "Page 1, table 1",
      "a b c d e f g h",
      "x".repeat(31),
      "PAGE 1, TABLE 1 (2)",
      "Sheet5",
      "Sheet6",
      "quoted",
    ]);
    expect(sheetNames(["y".repeat(31), "y".repeat(31)])[1]).toBe(`${"y".repeat(27)} (2)`);
    expect(colName(0) + colName(25) + colName(26) + colName(701) + colName(702)).toBe("AZAAZZAAA");
  });

  it("writes a package whose parts, content types and relationships resolve", async () => {
    const sheets: SheetModel[] = [
      {
        name: "Page 1, table 1",
        rows: [
          [{ value: { kind: "text", text: "Item" }, bold: true }, { value: { kind: "text", text: "Amount" }, bold: true }],
          [{ value: cellValue("=1+1 & <b>", EN) }, { value: cellValue("$1,234.50", EN) }],
          [{ value: cellValue("Due", EN) }, { value: cellValue("03/01/2026", FR) }],
          [{ value: cellValue("Subtotal", EN) }, null],
        ],
        merges: [{ row: 3, col: 0, span: 2 }],
        freezeRows: 1,
      },
      { name: "Page 1, table 1", rows: [[{ value: cellValue("5.5 %", EN) }]] },
    ];
    const parts = unzipSync(await writeXlsx(sheets, "Statement"));
    const names = Object.keys(parts);
    for (const p of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/sharedStrings.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml", "docProps/core.xml", "docProps/app.xml"])
      expect(names).toContain(p);
    const text = (n: string) => strFromU8(parts[n]);
    // Every part has a content type, every relationship a target.
    const types = text("[Content_Types].xml");
    for (const n of names) expect(types.includes(`PartName="/${n}"`) || /\.(rels|xml)$/.test(n), n).toBe(true);
    for (const [rels, folder] of [["_rels/.rels", ""], ["xl/_rels/workbook.xml.rels", "xl/"]])
      for (const m of text(rels).matchAll(/Target="([^"]+)"/g)) expect(names).toContain(folder + m[1]);
    expect(text("xl/workbook.xml")).toContain('<sheet name="Page 1, table 1" sheetId="1" r:id="rId1"/><sheet name="Page 1, table 1 (2)" sheetId="2" r:id="rId2"/>');

    const sheet = text("xl/worksheets/sheet1.xml");
    // Text is a shared string (never a formula), escaped; numbers and dates are values with a style.
    expect(sheet).not.toContain("<f>");
    expect(text("xl/sharedStrings.xml")).toContain("<t>=1+1 &amp; &lt;b&gt;</t>");
    expect(sheet).toMatch(/<c r="B2" s="\d+"><v>1234.5<\/v><\/c>/);
    expect(sheet).toMatch(/<c r="B3" s="\d+"><v>46025<\/v><\/c>/);
    expect(sheet).toContain('<mergeCell ref="A4:B4"/>');
    expect(sheet).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    expect(sheet).toMatch(/<cols><col min="1" max="1" width="\d+" customWidth="1"\/>/);
    const styles = text("xl/styles.xml");
    expect(styles).toContain('formatCode="&quot;$&quot;#,##0.00"');
    expect(styles).toContain('formatCode="dd/mm/yyyy"');
    expect(styles).toContain('formatCode="0.0%"');
    expect(styles).toContain('<font><b/><sz val="11"/>');
    expect(text("docProps/core.xml")).toContain("<dc:title>Statement</dc:title>");
  });

  it("never writes a merge over a filled cell", async () => {
    const sheet: SheetModel = {
      name: "x",
      rows: [
        [{ value: cellValue("Verif.", EN) }, { value: cellValue("V", EN) }, null],
        [{ value: cellValue("Subtotal", EN) }, null, null],
      ],
      merges: [
        { row: 0, col: 0, span: 3 },
        { row: 1, col: 0, span: 3 },
      ],
    };
    expect(visibleMerges(sheet)).toEqual([{ row: 1, col: 0, span: 3 }]);
    const xml = strFromU8(unzipSync(await writeXlsx([sheet]))["xl/worksheets/sheet1.xml"]);
    expect(xml).toContain('<mergeCells count="1"><mergeCell ref="A2:C2"/></mergeCells>');
  });

  it("drops control characters from CSV text", () => {
    const sheet: SheetModel = { name: "x", rows: [[{ value: { kind: "text", text: "a\u0001b\u001fc\u007f" } }]] };
    expect(sheetToCsv(sheet)).toBe("\uFEFFabc\r\n");
  });

  it("writes CSV with quotes, plain numbers, ISO dates and formula-like text defused", () => {
    const sheet: SheetModel = {
      name: "x",
      rows: [
        [{ value: cellValue("Workbench, oak", EN) }, { value: cellValue("$1,234.50", EN) }, { value: cellValue("03/01/2026", FR) }],
        [{ value: cellValue('say "hi"', EN) }, { value: cellValue("(25.00)", EN) }, null],
        [{ value: cellValue("=HYPERLINK(1)", EN) }, { value: cellValue("-10% off", EN) }, { value: cellValue("@x", EN) }],
      ],
    };
    expect(sheetToCsv(sheet)).toBe('\uFEFF"Workbench, oak",1234.50,2026-01-03\r\n"say ""hi""",-25.00,\r\n\'=HYPERLINK(1),\'-10% off,\'@x\r\n');
  });
});

/* ------------------------------------------------------------------------------------------------ */

const LABELS: SheetLabels = { table: (p, i) => `Page ${p}, table ${i}`, page: (p) => `Page ${p}`, single: "Tables", text: "Text" };

async function convert(name: string, options: Partial<XlsxOptions> = {}) {
  const data = new Uint8Array(readFileSync(resolve(ROOT, "e2e/fixtures", name)));
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, standardFontDataUrl: `${resolve(ROOT, "node_modules/pdfjs-dist/standard_fonts")}/` }).promise;
  try {
    return await pdfToXlsx(doc as unknown as XlsxDocLike, { OPS: pdfjs.OPS as unknown as Record<string, number>, yieldToUi: async () => {}, labels: LABELS, ...options });
  } finally {
    await doc.destroy();
  }
}

const sheetXml = (bytes: Uint8Array, n = 1) => strFromU8(unzipSync(bytes)[`xl/worksheets/sheet${n}.xml`]);

describe("PDF to Excel on the fixtures (scripts/make-excel-fixtures.py), through pdf.js", () => {
  it("joins the French bank statement over its two pages into one table of numbers and dates", async () => {
    const r = await convert("excel-statement.pdf");
    expect(r).toMatchObject({ pages: 2, tables: 1, rows: 30, sheets: 1, empty: false, noTables: false });
    expect(r.preview?.header).toBe(true);
    expect(r.preview?.rows[0]).toEqual(["Date", "Libellé", "Valeur", "Débit", "Crédit"]);
    expect(r.preview?.rows[2]).toEqual(["03/01/2026", "CARTE 02/01 BOULANGERIE DU MARCHÉ PARIS 11E", "03/01/2026", "8,40", ""]);
    const csv = r.csv[0].text.split("\r\n");
    expect(csv[1]).toBe("2026-01-02,SOLDE PRÉCÉDENT AU 31/12/2025,,,2450.18");
    expect(csv[4]).toBe("2026-01-06,VIR SEPA RECU DE SOCIETE DUPONT SALAIRE JANVIER 2026 REF 778812,2026-01-06,,2312.45");
    expect(csv.filter((l) => l.includes("Date,Libellé"))).toHaveLength(1);
    expect(csv[28]).toBe(",Total des opérations,,4486.82,7549.70");
    const xml = sheetXml(r.bytes);
    expect(xml).toContain("<v>46024</v>"); // 02/01/2026, day first
    expect(xml).toContain("<v>2450.18</v>");
    expect(xml).toContain('state="frozen"');
  });

  it("reads the ruled invoice: codes stay text, prices and the credit are numbers, the subtotal cell is merged", async () => {
    const r = await convert("excel-invoice.pdf");
    expect(r).toMatchObject({ tables: 1, rows: 8 });
    const csv = r.csv[0].text.split("\r\n");
    expect(csv.slice(0, 6)).toEqual([
      "\uFEFFItem code,Description,Qty,Unit price,Amount",
      "00123,Cordless drill 18 V,4,129.00,516.00",
      "AB-1042,Safety goggles,25,6.90,172.50",
      '00987,"Workbench, oak top",1,1234.50,1234.50',
      "SV-7,'-10% loyalty,1,-25.00,-25.00",
      "Subtotal,,,,1898.00",
    ]);
    const xml = sheetXml(r.bytes);
    expect(xml).toContain('<mergeCell ref="A6:D6"/>');
    expect(xml).toContain('<mergeCell ref="A7:C7"/>');
    expect(xml).toContain("<v>0.2</v>");
    expect(strFromU8(unzipSync(r.bytes)["xl/styles.xml"])).toContain('formatCode="&quot;$&quot;#,##0.00;(&quot;$&quot;#,##0.00)"');
  });

  it("finds no table in a text document; with the text included, every line lands in column A", async () => {
    const none = await convert("markdown-sample.pdf");
    expect(none).toMatchObject({ tables: 0, noTables: true, empty: false, sheets: 0 });
    expect(none.bytes).toHaveLength(0);
    const all = await convert("markdown-sample.pdf", { includeText: true });
    expect(all).toMatchObject({ tables: 0, sheets: 1 });
    expect(all.csv[0].name).toBe("Text");
    expect(all.csv[0].text).toContain("Markdown Sample\r\n");
  });

  it("lays out one sheet per page or one for everything, tables under a bold title row", async () => {
    const perPage = await convert("excel-statement.pdf", { layout: "page" });
    expect(perPage.csv.map((c) => c.name)).toEqual(["Page 1", "Page 2"]);
    expect(perPage.tables).toBe(2);
    expect(perPage.csv[1].text.split("\r\n")[0]).toBe('\uFEFF"Page 2, table 1",,,,');
    const single = await convert("excel-invoice.pdf", { layout: "single", includeText: true });
    expect(single.csv.map((c) => c.name)).toEqual(["Tables"]);
    const lines = single.csv[0].text.split("\r\n");
    // Rows are padded to the sheet's width.
    expect(lines[0]).toBe("\uFEFFINVOICE Invoice no. 2026-0412,,,,");
    const title = lines.indexOf('"Page 1, table 1",,,,');
    expect(title).toBeGreaterThan(0);
    expect(lines[title + 1]).toBe("Item code,Description,Qty,Unit price,Amount");
    expect(lines).toContain("Payment by bank transfer within thirty days. Thank you for your business.,,,,");
    expect(sheetXml(single.bytes)).toMatch(/<c r="A\d+" s="\d+" t="s">/);
  });

  it("writes every cell as text with number recognition off", async () => {
    const r = await convert("excel-prices.pdf", { numbers: false });
    expect(r.csv[0].text.split("\r\n")[5]).toBe('P-311,"Espresso machine, dual boiler",piece,"1,250.00",20 %,2026-03-10');
    expect(sheetXml(r.bytes)).not.toMatch(/<c r="D6" s="\d+"><v>/);
  });

  it("reports a scan (no text) as empty", async () => {
    expect(await convert("compare-scan.pdf")).toMatchObject({ empty: true, noTables: false, sheets: 0 });
  });

  it("stops when cancelled", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(convert("excel-statement.pdf", { signal: ctrl.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});
