import { test, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";

/**
 * excel-statement.pdf (2 pages, a French bank statement drawn without any rule), excel-invoice.pdf (a
 * ruled table with merged cells) and excel-prices.pdf from scripts/make-excel-fixtures.py;
 * markdown-sample.pdf (headings and paragraphs, no table); compare-scan.pdf (one image, no text).
 */
const fx = (n: string) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));

/** Requests that leave the app origin, from every page and worker. */
function watchForeign(page: Page, origin: string): string[] {
  const foreign: string[] = [];
  page.context().on("request", (r) => {
    const u = r.url();
    if (u.startsWith("blob:") || u.startsWith("data:")) return;
    if (new URL(u).origin !== origin) foreign.push(u);
  });
  return foreign;
}

async function load(page: Page, file: string, path = "/pdf-to-excel") {
  await page.goto(path);
  const input = page.locator('input[type="file"][data-engine-ready="true"]');
  await input.waitFor({ state: "attached", timeout: 20000 });
  await input.setInputFiles(fx(file));
}

/** Clicks a download button; the file's name and bytes. */
async function download(page: Page, name: string): Promise<{ file: string; bytes: Uint8Array }> {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name, exact: true }).click()]);
  return { file: dl.suggestedFilename(), bytes: new Uint8Array(await readFile(await dl.path())) };
}

/** The cells of a worksheet: reference to [type, value, number format] (shared strings resolved). */
function cells(parts: Record<string, Uint8Array>, sheet = 1): Map<string, [string, string, string]> {
  const strings = [...strFromU8(parts["xl/sharedStrings.xml"]).matchAll(/<si><t>([^<]*)<\/t><\/si>/g)].map((m) => m[1]);
  const styles = strFromU8(parts["xl/styles.xml"]);
  const formats = new Map([...styles.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]*)"\/>/g)].map((m) => [m[1], m[2].replace(/&quot;/g, '"')]));
  const xfs = [...styles.slice(styles.indexOf("<cellXfs")).matchAll(/<xf numFmtId="(\d+)"/g)].map((m) => formats.get(m[1]) ?? "General");
  const out = new Map<string, [string, string, string]>();
  for (const m of strFromU8(parts[`xl/worksheets/sheet${sheet}.xml`]).matchAll(/<c r="([A-Z]+\d+)"(?: s="(\d+)")?( t="s")?><v>([^<]*)<\/v><\/c>/g)) {
    const format = xfs[Number(m[2] ?? 0)];
    const kind = m[3] ? "text" : /y/.test(format) ? "date" : "number";
    out.set(m[1], [kind, m[3] ? strings[Number(m[4])] : m[4], format]);
  }
  return out;
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("converts a bank statement without rules: one table over two pages, real numbers and dates", async ({ page, baseURL }) => {
  const foreign = watchForeign(page, new URL(baseURL!).origin);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await load(page, "excel-statement.pdf");

  const stats = page.getByTestId("excel-stats");
  await expect(stats).toHaveText("2 pages, 1 table, 30 rows", { timeout: 30000 });
  const preview = page.getByTestId("excel-preview");
  await expect(preview.locator("th")).toHaveText(["Date", "Libellé", "Valeur", "Débit", "Crédit"]);
  await expect(preview.locator("tr").nth(2)).toContainText("CARTE 02/01 BOULANGERIE DU MARCHÉ PARIS 11E");
  await expect(page.getByText("First 20 rows of 30.")).toBeVisible();
  await expect(page.getByTestId("excel-result").getByText("opens in Excel, LibreOffice Calc, Numbers and Google Sheets")).toBeVisible();

  const { file, bytes } = await download(page, "Download .xlsx");
  expect(file).toBe("excel-statement.xlsx");
  const parts = unzipSync(bytes);
  for (const part of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/sharedStrings.xml", "xl/worksheets/sheet1.xml"])
    expect(Object.keys(parts)).toContain(part);
  expect(strFromU8(parts["xl/workbook.xml"])).toContain('<sheet name="Page 1, table 1"');
  const c = cells(parts);
  expect(c.get("A1")).toEqual(["text", "Date", "General"]);
  expect(c.get("A2")).toEqual(["date", "46024", "dd/mm/yyyy"]);
  expect(c.get("B3")).toEqual(["text", "CARTE 02/01 BOULANGERIE DU MARCHÉ PARIS 11E", "General"]);
  expect(c.get("D3")).toEqual(["number", "8.4", "#,##0.00"]);
  expect(c.get("E5")).toEqual(["number", "2312.45", "#,##0.00"]);
  expect(c.get("D29")).toEqual(["number", "4486.82", "#,##0.00"]);
  // The header row of page 2 was dropped: 30 rows.
  expect([...c.keys()].filter((k) => /^B\d+$/.test(k))).toHaveLength(30);
  expect(strFromU8(parts["xl/worksheets/sheet1.xml"])).toContain('state="frozen"');

  const csv = await download(page, "Download .csv");
  expect(csv.file).toBe("excel-statement.csv");
  const lines = new TextDecoder("utf-8", { ignoreBOM: true }).decode(csv.bytes).split("\r\n");
  expect(lines[0]).toBe("\uFEFFDate,Libellé,Valeur,Débit,Crédit");
  expect(lines[2]).toBe("2026-01-03,CARTE 02/01 BOULANGERIE DU MARCHÉ PARIS 11E,2026-01-03,8.40,");

  expect(foreign).toEqual([]);
  expect(errors).toEqual([]);
});

test("a ruled invoice keeps codes as text, merged cells, currency and percent formats", async ({ page }) => {
  await load(page, "excel-invoice.pdf");
  await expect(page.getByTestId("excel-stats")).toHaveText("1 page, 1 table, 8 rows", { timeout: 30000 });
  const parts = unzipSync((await download(page, "Download .xlsx")).bytes);
  const c = cells(parts);
  expect(c.get("A2")).toEqual(["text", "00123", "General"]);
  expect(c.get("B5")).toEqual(["text", "-10% loyalty", "General"]);
  expect(c.get("D4")).toEqual(["number", "1234.5", '"$"#,##0.00']);
  expect(c.get("E5")).toEqual(["number", "-25", '"$"#,##0.00;("$"#,##0.00)']);
  expect(c.get("D7")).toEqual(["number", "0.2", "0%"]);
  expect(strFromU8(parts["xl/worksheets/sheet1.xml"])).toContain('<mergeCell ref="A6:D6"/>');
  expect(strFromU8(parts["xl/worksheets/sheet1.xml"])).not.toContain("<f>");
});

test("the options convert again: one sheet per page (CSV as a ZIP), everything on one sheet, numbers off", async ({ page }) => {
  await load(page, "excel-statement.pdf");
  await expect(page.getByTestId("excel-stats")).toBeVisible({ timeout: 30000 });
  await page.getByText("Options", { exact: true }).click();

  await page.getByRole("radio", { name: "One sheet per page" }).check();
  await expect(page.getByTestId("excel-stats")).toHaveText("2 pages, 2 tables, 31 rows", { timeout: 30000 });
  const zip = await download(page, "Download .csv (ZIP, one per sheet)");
  expect(zip.file).toBe("excel-statement-csv.zip");
  expect(Object.keys(unzipSync(zip.bytes)).sort()).toEqual(["Page 1.csv", "Page 2.csv"]);

  await page.getByRole("radio", { name: "Everything on one sheet" }).check();
  await page.getByRole("checkbox", { name: /Recognize numbers and dates/ }).uncheck();
  await expect(page.getByTestId("excel-stats")).toHaveText("2 pages, 1 table, 30 rows", { timeout: 30000 });
  const parts = unzipSync((await download(page, "Download .xlsx")).bytes);
  expect(strFromU8(parts["xl/workbook.xml"])).toContain('<sheet name="Tables"');
  const c = cells(parts);
  expect(c.get("A1")).toEqual(["text", "Page 1, table 1", "General"]);
  expect([...c.values()].every(([kind]) => kind === "text")).toBe(true);
});

test("a PDF without a table says so, and its text can be exported all the same", async ({ page }) => {
  await load(page, "markdown-sample.pdf");
  const notice = page.getByTestId("excel-no-tables");
  await expect(notice).toContainText("No table found in this PDF.", { timeout: 30000 });
  await expect(page.getByRole("button", { name: "Download .xlsx" })).toHaveCount(0);
  await page.getByRole("button", { name: "Export all text" }).click();
  await expect(page.getByTestId("excel-stats")).toHaveText("3 pages, 0 tables, 0 rows", { timeout: 30000 });
  await page.getByText("Options", { exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /Include text outside tables/ })).toBeChecked();
  const parts = unzipSync((await download(page, "Download .xlsx")).bytes);
  expect(strFromU8(parts["xl/workbook.xml"])).toContain('<sheet name="Text"');
  // Every line is kept, the running header too.
  expect(cells(parts).get("A1")).toEqual(["text", "MantisPDF Sample Report", "General"]);
  expect(cells(parts).get("A2")).toEqual(["text", "Markdown Sample", "General"]);
});

test("a scan without text gets a notice with a link to OCR and no download", async ({ page }) => {
  await load(page, "compare-scan.pdf");
  const notice = page.getByTestId("excel-no-text");
  await expect(notice).toContainText("No text came out of this PDF", { timeout: 20000 });
  await expect(notice.getByRole("link", { name: "OCR PDF" })).toHaveAttribute("href", "/ocr");
  await expect(page.getByRole("button", { name: /^Download/ })).toHaveCount(0);
});

test.describe("on a 390 px phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("English and French result pages do not scroll sideways", async ({ page }) => {
    await load(page, "excel-statement.pdf");
    await expect(page.getByTestId("excel-preview")).toBeVisible({ timeout: 30000 });
    await page.getByText("Options", { exact: true }).click();
    expect(await overflow(page)).toBe(0);
    // The preview scrolls inside its frame.
    expect(await page.getByTestId("excel-preview").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

    await load(page, "excel-prices.pdf", "/fr/pdf-to-excel");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("PDF en Excel");
    await expect(page.getByTestId("excel-stats")).toHaveText("1 page, 1 tableau, 8 lignes", { timeout: 30000 });
    await expect(page.getByRole("button", { name: "Télécharger le .xlsx", exact: true })).toBeVisible();
    const parts = unzipSync((await download(page, "Télécharger le .xlsx")).bytes);
    expect(strFromU8(parts["xl/workbook.xml"])).toContain('<sheet name="Page 1, tableau 1"');
    expect(cells(parts).get("F2")).toEqual(["date", "46037", "yyyy-mm-dd"]);
    await page.getByText("Options", { exact: true }).click();
    await expect(page.getByRole("radio", { name: "Une feuille par tableau" })).toBeChecked();
    expect(await overflow(page)).toBe(0);

    await load(page, "markdown-sample.pdf", "/fr/pdf-to-excel");
    await expect(page.getByTestId("excel-no-tables")).toContainText("Aucun tableau trouvé", { timeout: 30000 });
    await expect(page.getByRole("button", { name: "Exporter tout le texte" })).toBeVisible();
    expect(await overflow(page)).toBe(0);

    await load(page, "compare-scan.pdf", "/fr/pdf-to-excel");
    await expect(page.getByTestId("excel-no-text").getByRole("link", { name: "OCR" })).toHaveAttribute("href", "/fr/ocr", { timeout: 20000 });
    expect(await overflow(page)).toBe(0);
  });
});
