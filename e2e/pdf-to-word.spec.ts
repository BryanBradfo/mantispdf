import { test, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";

/**
 * word-report.pdf and word-invoice.pdf from scripts/make-word-fixtures.py (python-docx printed by
 * LibreOffice): headings, lists, a ruled table, a picture, a web link, a page-number footer;
 * compare-scan.pdf (one image, no text).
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

async function load(page: Page, file: string, path = "/pdf-to-word") {
  await page.goto(path);
  const input = page.locator('input[type="file"][data-engine-ready="true"]');
  await input.waitFor({ state: "attached", timeout: 20000 });
  await input.setInputFiles(fx(file));
}

/** Clicks Download .docx; the file's name and its parts. */
async function download(page: Page, name = "Download .docx"): Promise<{ file: string; parts: Record<string, Uint8Array> }> {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name, exact: true }).click()]);
  return { file: dl.suggestedFilename(), parts: unzipSync(new Uint8Array(await readFile(await dl.path()))) };
}

const text = (parts: Record<string, Uint8Array>, name: string) => strFromU8(parts[name]);
/** The text of every paragraph with the given style. */
const styled = (xml: string, style: string) =>
  [...xml.matchAll(new RegExp(`<w:p><w:pPr><w:pStyle w:val="${style}"/>.*?</w:p>`, "g"))].map((m) => [...m[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(""));

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("converts a PDF to an editable .docx: headings, lists, a table, a picture, a link", async ({ page, baseURL }) => {
  const foreign = watchForeign(page, new URL(baseURL!).origin);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await load(page, "word-report.pdf");

  const stats = page.getByTestId("word-stats");
  await expect(stats).toBeVisible({ timeout: 30000 });
  await expect(stats).toContainText("2 pages");
  await expect(stats).toContainText("1 table");
  await expect(stats).toContainText("1 image");
  await expect(page.getByTestId("word-result").getByText("opens in Word, LibreOffice and Google Docs")).toBeVisible();

  const { file, parts } = await download(page);
  expect(file).toBe("word-report.docx");
  for (const part of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/numbering.xml", "word/_rels/document.xml.rels"])
    expect(Object.keys(parts)).toContain(part);
  const xml = text(parts, "word/document.xml");
  expect(styled(xml, "Heading1")).toEqual(["Quarterly Report"]);
  expect(styled(xml, "Heading2")).toEqual(["Summary", "Results by region", "Outlook"]);
  expect(styled(xml, "ListParagraph")).toEqual(
    expect.arrayContaining(["Open a second warehouse in the spring.", "Replace the old ordering system.", "Carrier prices"]),
  );
  expect(text(parts, "word/numbering.xml")).toContain('w:val="decimal"');
  expect(xml.match(/<w:tbl>/g)).toHaveLength(1);
  expect(xml).toContain("61,577");
  // The chart came through the browser's image path (ImageBitmap or a figure render).
  expect(xml).toMatch(/<a:blip r:embed="rIdImg1"\/>/);
  expect(Object.keys(parts).filter((n) => /^word\/media\/image1\.(png|jpg)$/.test(n))).toHaveLength(1);
  expect(text(parts, "word/_rels/document.xml.rels")).toContain('Target="https://example.com/report" TargetMode="External"');
  expect(xml).toMatch(/<w:hyperlink [^>]*>.*?example\.com\/report<\/w:t><\/w:r><\/w:hyperlink>/);
  // Page breaks are off by default; the page numbers are a footer field.
  expect(xml).not.toContain("<w:pageBreakBefore/>");
  expect(text(parts, "word/footer1.xml")).toContain(" PAGE ");

  expect(foreign).toEqual([]);
  expect(errors).toEqual([]);
});

test("the options convert the file again: page breaks on, tables and images off", async ({ page }) => {
  await load(page, "word-report.pdf");
  await expect(page.getByTestId("word-stats")).toBeVisible({ timeout: 30000 });

  await page.getByText("Options", { exact: true }).click();
  await page.getByRole("checkbox", { name: /Keep page breaks/ }).check();
  await expect(page.getByTestId("word-stats")).toBeVisible({ timeout: 30000 });
  expect(text((await download(page)).parts, "word/document.xml")).toContain("<w:pageBreakBefore/>");

  await page.getByRole("checkbox", { name: /Detect tables/ }).uncheck();
  await expect(page.getByTestId("word-stats")).toContainText("0 tables", { timeout: 30000 });
  await page.getByRole("checkbox", { name: /Include images/ }).uncheck();
  await expect(page.getByTestId("word-stats")).toContainText("0 images", { timeout: 30000 });
  const xml = text((await download(page)).parts, "word/document.xml");
  expect(xml).not.toContain("<w:tbl>");
  expect(xml).not.toContain("<w:drawing>");
  expect(xml).toContain("61,577");
});

test("an invoice keeps its shaded header row and right-aligned amounts", async ({ page }) => {
  await load(page, "word-invoice.pdf");
  await expect(page.getByTestId("word-stats")).toContainText("1 table", { timeout: 30000 });
  const { file, parts } = await download(page);
  expect(file).toBe("word-invoice.docx");
  const xml = text(parts, "word/document.xml");
  expect(xml).toContain('w:fill="D9E2F3"');
  expect(xml).toMatch(/<w:jc w:val="right"\/><\/w:pPr><w:r>(<w:rPr>.*?<\/w:rPr>)?<w:t xml:space="preserve">516\.00<\/w:t>/);
});

test("a scan without text gets a notice with a link to OCR and no download", async ({ page }) => {
  await load(page, "compare-scan.pdf");
  const notice = page.getByTestId("word-no-text");
  await expect(notice).toContainText("No text came out of this PDF", { timeout: 20000 });
  await expect(notice.getByRole("link", { name: "OCR PDF" })).toHaveAttribute("href", "/ocr");
  await expect(page.getByRole("button", { name: /^Download/ })).toHaveCount(0);
});

test.describe("on a 390 px phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("English and French result pages do not scroll sideways", async ({ page }) => {
    await load(page, "word-report.pdf");
    await expect(page.getByTestId("word-stats")).toBeVisible({ timeout: 30000 });
    await page.getByText("Options", { exact: true }).click();
    expect(await overflow(page)).toBe(0);

    await load(page, "word-report.pdf", "/fr/pdf-to-word");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("PDF en Word");
    await expect(page.getByTestId("word-stats")).toContainText("1 tableau", { timeout: 30000 });
    await expect(page.getByRole("button", { name: "Télécharger le .docx", exact: true })).toBeVisible();
    await page.getByText("Options", { exact: true }).click();
    await expect(page.getByRole("checkbox", { name: /Garder les sauts de page/ })).not.toBeChecked();
    expect(await overflow(page)).toBe(0);

    await load(page, "compare-scan.pdf", "/fr/pdf-to-word");
    await expect(page.getByTestId("word-no-text").getByRole("link", { name: "OCR" })).toHaveAttribute("href", "/fr/ocr", { timeout: 20000 });
    expect(await overflow(page)).toBe(0);
  });
});
