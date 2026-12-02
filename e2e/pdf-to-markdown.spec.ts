import { test, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

/**
 * markdown-sample.pdf from scripts/make-markdown-fixture.py (3 pages: title, headings, a hyphenated
 * word, bullet and numbered lists, a paragraph over a page break, running header and page numbers,
 * a two-column page); compare-scan.pdf (one image, no text).
 */
const fx = (n: string) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));

const EXPECTED =
  [
    "# Markdown Sample",
    "## Introduction",
    "This sample document checks how a PDF becomes Markdown. Each line of this paragraph is set as a separate line of text, and the tool should convert them into one paragraph, with the hyphenated word put back together and no line breaks left inside the paragraph.",
    "### Lists",
    "- First bullet item\n- Second bullet item\n1. First numbered step\n2. Second numbered step",
    "### Page break",
    "This paragraph starts on the first page, and its last sentence goes on over the page break, so that the text at the top of the following page must join the same paragraph without any blank line in between.",
    "## Details",
    "The second page has a short paragraph of its own.",
    "## Two columns",
    "Left column text is read first, from the top of the column down to its very last line, and only then does the reader move on to the right column, which carries on with the same paragraph and ends the sample at the bottom of this third and final page.",
  ].join("\n\n") + "\n";

/** The same document as plain text: no `#`, same bullets and numbers. */
const EXPECTED_TEXT = EXPECTED.replace(/^#+ /gm, "");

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

async function load(page: Page, file: string, path = "/pdf-to-markdown") {
  await page.goto(path);
  const input = page.locator('input[type="file"][data-engine-ready="true"]');
  await input.waitFor({ state: "attached", timeout: 20000 });
  await input.setInputFiles(fx(file));
}

async function download(page: Page, name: string): Promise<{ text: string; file: string }> {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name, exact: true }).click()]);
  return { text: await readFile(await dl.path(), "utf8"), file: dl.suggestedFilename() };
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("converts a PDF to Markdown and plain text: preview, copy and both downloads", async ({ page, context, baseURL }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const foreign = watchForeign(page, new URL(baseURL!).origin);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await load(page, "markdown-sample.pdf");

  const preview = page.getByTestId("markdown-preview");
  await expect(preview).toBeVisible({ timeout: 20000 });
  // Headings, lists, the dehyphenated word, the paragraph over the page break, the column order;
  // no running header and no page numbers.
  expect(await preview.textContent()).toBe(EXPECTED);
  const shown = (await preview.textContent()) ?? "";
  expect(shown).not.toContain("Sample Report");
  expect(shown).not.toMatch(/Page \d of 3/);
  expect(shown.indexOf("Left column")).toBeLessThan(shown.indexOf("right column"));
  await expect(page.getByTestId("markdown-stats")).toContainText("3 pages");
  await expect(page.getByTestId("markdown-stats")).toContainText("6 headings");
  await expect(page.getByRole("button", { name: "Markdown", exact: true })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(EXPECTED);

  const md = await download(page, "Download .md");
  expect(md.file).toBe("markdown-sample.md");
  expect(md.text).toBe(EXPECTED);

  await page.getByRole("button", { name: "Plain text", exact: true }).click();
  await expect(page.getByRole("button", { name: "Plain text", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
  expect(await preview.textContent()).toBe(EXPECTED_TEXT);
  const txt = await download(page, "Download .txt");
  expect(txt.file).toBe("markdown-sample.txt");
  expect(txt.text).toBe(EXPECTED_TEXT);

  expect(foreign).toEqual([]);
  expect(errors).toEqual([]);
});

test("a scan without text gets a notice with a link to OCR and no download", async ({ page }) => {
  await load(page, "compare-scan.pdf");
  const notice = page.getByTestId("markdown-no-text");
  await expect(notice).toContainText("No text came out of this PDF", { timeout: 20000 });
  await expect(notice.getByRole("link", { name: "OCR PDF" })).toHaveAttribute("href", "/ocr");
  await expect(page.getByRole("button", { name: /^Download/ })).toHaveCount(0);
  await expect(page.getByTestId("markdown-preview")).toHaveCount(0);
});

test("a new file replaces the previous result, never shows it", async ({ page }) => {
  await load(page, "markdown-sample.pdf");
  await expect(page.getByTestId("markdown-preview")).toBeVisible({ timeout: 20000 });
  await page.locator('input[type="file"]').setInputFiles(fx("compare-scan.pdf"));
  await expect(page.getByTestId("markdown-no-text")).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId("markdown-preview")).toHaveCount(0);
  await expect(page.getByText("compare-scan.pdf (1 page)")).toBeVisible();
});

test.describe("on a 390 px phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("English and French result pages do not scroll sideways", async ({ page }) => {
    await load(page, "markdown-sample.pdf");
    await expect(page.getByTestId("markdown-preview")).toBeVisible({ timeout: 20000 });
    expect(await overflow(page)).toBe(0);

    await load(page, "markdown-sample.pdf", "/fr/pdf-to-markdown");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("PDF en Markdown");
    await expect(page.getByTestId("markdown-preview")).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole("button", { name: "Texte brut", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Télécharger le .md", exact: true })).toBeVisible();
    await expect(page.getByTestId("markdown-stats")).toContainText("6 titres");
    expect(await overflow(page)).toBe(0);

    await load(page, "compare-scan.pdf", "/fr/pdf-to-markdown");
    await expect(page.getByTestId("markdown-no-text").getByRole("link", { name: "OCR" })).toHaveAttribute("href", "/fr/ocr", { timeout: 20000 });
    expect(await overflow(page)).toBe(0);
  });
});
