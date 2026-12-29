import { describe, expect, it } from "vitest";
import { classify, classifyFiles, kindOf, looksEncrypted, ONE_PDF_ORDER, shortName, suggestTools, type Probed } from "./fileKind";
import { TOOLS } from "./tools";

const ascii = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
const PDF = ascii("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
/** An iPhone HEIC `ftyp` box: major brand heic. */
const HEIC = new Uint8Array([0, 0, 0, 0x18, ...ascii("ftypheic"), 0, 0, 0, 0, ...ascii("mif1heic")]);
const JUNK = ascii("hello world, not a file format");

const f = (name: string, type = "") => ({ name, type });
const probe = (name: string, kind: Probed<string>["kind"], encrypted = false): Probed<string> => ({ file: name, kind, encrypted });

describe("kindOf", () => {
  it("reads the magic bytes first", () => {
    expect(kindOf(f("a.pdf", "application/pdf"), PDF)).toBe("pdf");
    expect(kindOf(f("shot.png", "image/png"), PNG)).toBe("image");
    expect(kindOf(f("photo.jpg"), JPEG)).toBe("image");
    expect(kindOf(f("IMG_0001.HEIC"), HEIC)).toBe("heic");
  });

  it("trusts the bytes over a wrong extension or type", () => {
    expect(kindOf(f("scan.png", "image/png"), PDF)).toBe("pdf");
    expect(kindOf(f("report.pdf", "application/pdf"), PNG)).toBe("image");
    expect(kindOf(f("download"), PDF)).toBe("pdf");
    expect(kindOf(f("photo"), HEIC)).toBe("heic");
  });

  it("accepts a PDF header after a little leading junk", () => {
    expect(kindOf(f("x"), new Uint8Array([...ascii("\r\n\r\n"), ...PDF]))).toBe("pdf");
  });

  it("falls back to the MIME type and extension when no signature is known", () => {
    expect(kindOf(f("a.pdf"), JUNK)).toBe("pdf");
    expect(kindOf(f("x", "application/pdf"), JUNK)).toBe("pdf");
    expect(kindOf(f("x.heif"), JUNK)).toBe("heic");
    expect(kindOf(f("x.webp"), JUNK)).toBe("image");
    expect(kindOf(f("notes.txt", "text/plain"), JUNK)).toBe("unsupported");
    expect(kindOf(f("report.docx"), ascii("PK\x03\x04"))).toBe("document");
    expect(kindOf(f("old.doc"), JUNK)).toBe("unsupported");
    expect(kindOf(f("budget.xlsx"), ascii("PK\x03\x04"))).toBe("spreadsheet");
    expect(kindOf(f("old.xls"), JUNK)).toBe("unsupported");
    expect(kindOf(f("deck.PPTX"), ascii("PK\x03\x04"))).toBe("presentation");
    expect(kindOf(f("old.ppt"), JUNK)).toBe("unsupported");
    expect(kindOf(f("logo.svg", "image/svg+xml"), JUNK)).toBe("unsupported");
  });
});

describe("looksEncrypted", () => {
  it("finds /Encrypt in the trailer, at either end", () => {
    expect(looksEncrypted(PDF, ascii("trailer\n<< /Size 9 /Root 1 0 R /Encrypt 8 0 R >>\nstartxref"))).toBe(true);
    expect(looksEncrypted(ascii("%PDF-1.5 << /Linearized 1 >> << /Type /XRef /Encrypt 3 0 R >>"), new Uint8Array())).toBe(true);
    expect(looksEncrypted(PDF, ascii("trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref"))).toBe(false);
    expect(looksEncrypted(PDF, ascii("/EncryptMetadata false"))).toBe(false);
  });
});

describe("classify", () => {
  it("one PDF, several PDFs, images, mixed, unsupported", () => {
    expect(classify([probe("a", "pdf")]).group).toBe("onePdf");
    expect(classify([probe("a", "pdf"), probe("b", "pdf")]).group).toBe("severalPdfs");
    expect(classify([probe("a", "image"), probe("b", "heic")]).group).toBe("images");
    expect(classify([probe("a", "pdf"), probe("b", "image")]).group).toBe("mixed");
    expect(classify([probe("a", "unsupported")]).group).toBe("unsupported");
    expect(classify([]).group).toBe("unsupported");
  });

  it("keeps unsupported files apart and the drop order", () => {
    const c = classify([probe("z", "unsupported"), probe("b", "pdf"), probe("a", "pdf")]);
    expect(c).toMatchObject({ group: "severalPdfs", pdfs: ["b", "a"], unsupported: ["z"] });
  });

  it("flags all-HEIC drops and encrypted PDFs", () => {
    expect(classify([probe("a", "heic"), probe("b", "heic")]).allHeic).toBe(true);
    expect(classify([probe("a", "heic"), probe("b", "image")]).allHeic).toBe(false);
    expect(classify([probe("a", "pdf", true)]).encrypted).toBe(true);
  });
});

const tools = (c: ReturnType<typeof classify<string>>) => suggestTools(c).map((s) => s.tool);

describe("suggestTools", () => {
  it("presentations: PowerPoint to PDF, also next to PDFs", () => {
    const alone = classify([probe("a", "presentation")]);
    expect([alone.group, tools(alone)]).toEqual(["presentations", ["powerpointToPdf"]]);
    const mixed = classify([probe("a", "presentation"), probe("b", "pdf")]);
    expect(mixed.group).toBe("mixed");
    expect(suggestTools(mixed)[0]).toEqual({ tool: "powerpointToPdf", files: ["a"] });
    expect(tools(mixed)).toContain("compress");
  });

  it("Word documents: Word to PDF, before the other converters", () => {
    const alone = classify([probe("a", "document")]);
    expect([alone.group, tools(alone)]).toEqual(["documents", ["wordToPdf"]]);
    const mixed = classify([probe("s", "presentation"), probe("d", "document")]);
    expect([mixed.group, suggestTools(mixed)]).toEqual(["mixed", [{ tool: "wordToPdf", files: ["d"] }, { tool: "powerpointToPdf", files: ["s"] }]]);
  });

  it("workbooks: Excel to PDF, after Word", () => {
    const alone = classify([probe("a", "spreadsheet")]);
    expect([alone.group, tools(alone)]).toEqual(["spreadsheets", ["excelToPdf"]]);
    expect(tools(classify([probe("a", "spreadsheet"), probe("d", "document")]))).toEqual(["wordToPdf", "excelToPdf"]);
  });

  it("one PDF: convert first, compare last, every PDF tool once", () => {
    const list = tools(classify([probe("a", "pdf")]));
    expect(list.slice(0, 4)).toEqual(["pdfToWord", "pdfToExcel", "pdfToMarkdown", "pdfToImage"]);
    expect(list[list.length - 1]).toBe("compare");
    expect(new Set(list).size).toBe(list.length);
    expect(list).not.toContain("merge");
    expect(list).not.toContain("imagesToPdf");
    // Every tool that reads a PDF is offered.
    const pdfTools = TOOLS.map((t) => t.id).filter((id) => !["merge", "imagesToPdf", "heicToPdf", "wordToPdf", "excelToPdf", "powerpointToPdf"].includes(id));
    expect([...ONE_PDF_ORDER].sort()).toEqual(pdfTools.sort());
  });

  it("an encrypted PDF puts Unlock first", () => {
    const list = tools(classify([probe("a", "pdf", true)]));
    expect(list[0]).toBe("unlock");
    expect(list.filter((id) => id === "unlock")).toHaveLength(1);
  });

  it("several PDFs: Merge first, Compare only for exactly two, then the batch tools", () => {
    expect(tools(classify([probe("a", "pdf"), probe("b", "pdf")])).slice(0, 4)).toEqual(["merge", "compare", "organize", "bates"]);
    const three = tools(classify([probe("a", "pdf"), probe("b", "pdf"), probe("c", "pdf")]));
    expect(three.slice(0, 3)).toEqual(["merge", "organize", "bates"]);
    expect(three).not.toContain("compare");
  });

  it("images: Images to PDF; HEIC to PDF first when every image is HEIC", () => {
    expect(tools(classify([probe("a", "image")]))).toEqual(["imagesToPdf"]);
    expect(tools(classify([probe("a", "heic")]))).toEqual(["heicToPdf", "imagesToPdf"]);
    expect(tools(classify([probe("a", "heic"), probe("b", "image")]))).toEqual(["imagesToPdf"]);
  });

  it("mixed: each tool gets only the files it takes", () => {
    const s = suggestTools(classify([probe("doc", "pdf"), probe("pic", "image"), probe("x", "unsupported")]));
    expect(s[0]).toEqual({ tool: "imagesToPdf", files: ["pic"] });
    expect(s.find((x) => x.tool === "pdfToWord")?.files).toEqual(["doc"]);
  });

  it("unsupported: nothing to offer", () => {
    expect(tools(classify([probe("a", "unsupported")]))).toEqual([]);
  });
});

describe("classifyFiles", () => {
  it("reads real File objects, retypes a PDF found by its bytes and spots encryption", async () => {
    const plain = new File([PDF], "a.pdf", { type: "application/pdf" });
    const untyped = new File([PDF, ascii("\ntrailer << /Encrypt 5 0 R >>")], "download");
    const png = new File([PNG], "shot.png", { type: "image/png" });
    const txt = new File(["hello"], "notes.txt", { type: "text/plain" });
    const c = await classifyFiles([plain, untyped, png, txt]);
    expect(c.group).toBe("mixed");
    expect(c.pdfs.map((p) => [p.name, p.type])).toEqual([["a.pdf", "application/pdf"], ["download", "application/pdf"]]);
    expect(c.pdfs[0]).toBe(plain);
    expect(c.encrypted).toBe(true);
    expect(c.images).toEqual([png]);
    expect(c.unsupported).toEqual([txt]);
  });
});

describe("shortName", () => {
  it("keeps short names and the extension of long ones", () => {
    expect(shortName("a.pdf")).toBe("a.pdf");
    const s = shortName(`${"x".repeat(60)}-final-version.pdf`);
    expect(s.length).toBe(40);
    expect(s.endsWith("version.pdf")).toBe(true);
    expect(s).toContain("…");
  });
});
