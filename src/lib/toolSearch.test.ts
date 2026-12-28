import { describe, expect, it } from "vitest";
import { en } from "../i18n/locales/en";
import fr from "../i18n/locales/fr/fr";
import { normalize, RANK, scoreTool, searchTools, type SearchEntry } from "./toolSearch";
import { TOOLS } from "./tools";

type Dict = typeof en | typeof fr;
const entries = (...dicts: Dict[]): SearchEntry[] =>
  TOOLS.map(({ id }) => ({ id, titles: dicts.map((d) => d.home[`${id}.title`]), keywords: dicts.map((d) => d.search[`kw.${id}`]) }));

const EN = entries(en);
const FR = entries(fr);
const BOTH = entries(en, fr);

describe("normalize", () => {
  it("drops accents, case and extra spaces", () => {
    expect(normalize("  Éditer   ET Signer ")).toBe("editer et signer");
  });
});

describe("searchTools", () => {
  it("ranks a title prefix above a word prefix above a keyword above a subsequence", () => {
    const e: SearchEntry = { id: "split", titles: ["Split PDF"], keywords: ["cut separate"] };
    expect(scoreTool(e, "spl")).toBe(RANK.titlePrefix);
    expect(scoreTool(e, "pdf")).toBe(RANK.wordPrefix);
    expect(scoreTool(e, "separ")).toBe(RANK.keyword);
    expect(scoreTool(e, "sltpdf")).toBe(RANK.subsequence);
    expect(scoreTool(e, "zzz")).toBe(0);
    expect(scoreTool(e, "   ")).toBe(0);
  });

  it("EN: titles and keywords", () => {
    expect(searchTools(EN, "word").slice(0, 2)).toEqual(["wordToPdf", "pdfToWord"]);
    expect(searchTools(EN, "docx").sort()).toEqual(["pdfToWord", "wordToPdf"]);
    expect(searchTools(EN, "password")).toEqual(expect.arrayContaining(["encrypt", "unlock"]));
    expect(searchTools(EN, "iphone")).toEqual(["heicToPdf"]);
    expect(searchTools(EN, "black out")).toEqual(["redact"]);
    expect(searchTools(EN, "merge")[0]).toBe("merge");
  });

  it("FR: accent- and case-insensitive, French titles and keywords", () => {
    expect(searchTools(FR, "caviar")[0]).toBe("redact");
    expect(searchTools(FR, "CAVIAR")[0]).toBe("redact");
    expect(searchTools(FR, "editer")).toContain("editPdf");
    expect(searchTools(FR, "mot de passe")).toEqual(expect.arrayContaining(["encrypt", "unlock"]));
    expect(searchTools(FR, "deverrouiller")[0]).toBe("unlock");
  });

  it("both languages at once: an English page finds French words", () => {
    expect(searchTools(BOTH, "fusionner")[0]).toBe("merge");
    expect(searchTools(BOTH, "caviarder")[0]).toBe("redact");
  });

  it("keeps the table order on ties", () => {
    const pdf = searchTools(EN, "pdf");
    const order = TOOLS.map((t) => t.id);
    const titled = pdf.filter((id) => en.home[`${id}.title`].toLowerCase().startsWith("pdf"));
    expect(titled).toEqual([...titled].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
  });

  it("finds nothing for gibberish", () => {
    expect(searchTools(BOTH, "qqqqxz")).toEqual([]);
  });
});
