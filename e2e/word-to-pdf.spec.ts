import { test, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

/** report.docx (3 pages) from scripts/make-docx-fixtures.py. */
const REPORT = fileURLToPath(new URL("./fixtures/report.docx", import.meta.url));
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("converts a Word document on the device: preview, notes, download", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const foreign: string[] = [];
  const errors: string[] = [];
  page.context().on("request", (r) => {
    if (!/^(blob|data):/.test(r.url()) && new URL(r.url()).origin !== origin) foreign.push(r.url());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/word-to-pdf");
  await page.locator('input[type="file"]').setInputFiles(REPORT);

  await expect(page.getByTestId("docx-stats")).toContainText("3 pages", { timeout: 30000 });
  const notes = page.getByTestId("docx-notes");
  await expect(notes).toContainText("tracked changes");
  await expect(notes).toContainText("Comic Sans MS");
  await expect(notes).toContainText("1 picture could not be read");
  await expect(page.locator('[data-testid="docx-preview"] img[data-thumb="ready"]').first()).toBeVisible({ timeout: 20000 });

  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download PDF" }).click()]);
  expect(dl.suggestedFilename()).toBe("report.pdf");
  expect((await readFile(await dl.path())).subarray(0, 5).toString()).toBe("%PDF-");
  expect(foreign).toEqual([]);
  expect(errors).toEqual([]);
});

test("the home page hands a Word document over to the tool", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("universal-drop").locator('input[type="file"]').setInputFiles(REPORT);
  const tools = page.getByTestId("drop-tools").getByRole("link");
  await expect(tools).toHaveCount(1);
  await expect(page.getByTestId("drop-workflows")).toHaveCount(0);
  await tools.first().click();
  await expect(page).toHaveURL(/\/word-to-pdf$/);
  await expect(page.getByTestId("docx-stats")).toContainText("3 pages", { timeout: 30000 });
});

test("French page on a phone: a file that is not a document is explained, no overflow", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/fr/word-to-pdf");
  const input = page.locator('input[type="file"]');
  await input.setInputFiles({ name: "notes.docx", mimeType: "", buffer: Buffer.from("hello") });
  await expect(page.getByText("notes.docx n’est pas un document Word")).toBeVisible({ timeout: 20000 });
  await input.setInputFiles(REPORT);
  await expect(page.getByTestId("docx-stats")).toContainText(/3\spages/, { timeout: 30000 });
  expect(await overflow(page)).toBe(0);
});
