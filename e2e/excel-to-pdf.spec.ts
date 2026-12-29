import { test, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

/** budget.xlsx (4 pages) from scripts/make-xlsx-fixtures.py. */
const BUDGET = fileURLToPath(new URL("./fixtures/budget.xlsx", import.meta.url));
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("converts a workbook on the device: preview, notes, actual size, download", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const foreign: string[] = [];
  const errors: string[] = [];
  page.context().on("request", (r) => {
    if (!/^(blob|data):/.test(r.url()) && new URL(r.url()).origin !== origin) foreign.push(r.url());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/excel-to-pdf");
  await page.locator('input[type="file"]').setInputFiles(BUDGET);

  const stats = page.getByTestId("xlsx-stats");
  await expect(stats).toContainText("4 pages", { timeout: 30000 });
  const notes = page.getByTestId("xlsx-notes");
  for (const words of ["1 sheet was too wide", "1 hidden sheet", "1 formula has no saved result", "shows as ###", "Comic Sans MS", "1 picture could not be read"]) await expect(notes).toContainText(words);
  await expect(page.locator('[data-testid="xlsx-preview"] img[data-thumb="ready"]').first()).toBeVisible({ timeout: 20000 });

  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download PDF" }).click()]);
  expect(dl.suggestedFilename()).toBe("budget.pdf");
  expect((await readFile(await dl.path())).subarray(0, 5).toString()).toBe("%PDF-");

  await page.getByRole("button", { name: "Keep the actual size" }).click();
  await expect(notes).toContainText("go on over several pages", { timeout: 30000 });
  await expect(stats).not.toContainText(/^4 pages/);
  await page.getByRole("button", { name: "Fit to the page width" }).click();
  await expect(stats).toContainText("4 pages", { timeout: 30000 });
  expect(foreign).toEqual([]);
  expect(errors).toEqual([]);
});

test("the home page hands a workbook over to the tool", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("universal-drop").locator('input[type="file"]').setInputFiles(BUDGET);
  const tools = page.getByTestId("drop-tools").getByRole("link");
  await expect(tools).toHaveCount(1);
  await tools.first().click();
  await expect(page).toHaveURL(/\/excel-to-pdf$/);
  await expect(page.getByTestId("xlsx-stats")).toContainText("4 pages", { timeout: 30000 });
});

test("French page on a phone: a file that is not a workbook is explained, no overflow", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/fr/excel-to-pdf");
  const input = page.locator('input[type="file"]');
  await input.setInputFiles({ name: "notes.xlsx", mimeType: "", buffer: Buffer.from("hello") });
  await expect(page.getByText("notes.xlsx n’est pas un classeur Excel")).toBeVisible({ timeout: 20000 });
  await input.setInputFiles(BUDGET);
  await expect(page.getByTestId("xlsx-stats")).toContainText(/4\spages/, { timeout: 30000 });
  expect(await overflow(page)).toBe(0);
});
