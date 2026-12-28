import { test, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

/** slides.pptx (4 slides, one hidden) from scripts/make-pptx-fixtures.py. */
const DECK = fileURLToPath(new URL("./fixtures/slides.pptx", import.meta.url));
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("converts a presentation on the device: preview, notes, hidden slide, download", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const foreign: string[] = [];
  const errors: string[] = [];
  page.context().on("request", (r) => {
    if (!/^(blob|data):/.test(r.url()) && new URL(r.url()).origin !== origin) foreign.push(r.url());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/powerpoint-to-pdf");
  await page.locator('input[type="file"]').setInputFiles(DECK);

  await expect(page.getByTestId("pptx-stats")).toContainText("3 slides", { timeout: 30000 });
  const notes = page.getByTestId("pptx-notes");
  await expect(notes).toContainText("1 hidden slide was left out.");
  await expect(notes).toContainText("Comic Sans MS");
  await expect(notes).toContainText("1 picture could not be read");
  await expect(page.locator('[data-testid="pptx-preview"] img[data-thumb="ready"]').first()).toBeVisible({ timeout: 20000 });

  await page.getByRole("button", { name: "Add it" }).click();
  await expect(page.getByTestId("pptx-stats")).toContainText("4 slides", { timeout: 30000 });
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download PDF" }).click()]);
  expect(dl.suggestedFilename()).toBe("slides.pdf");
  expect((await readFile(await dl.path())).subarray(0, 5).toString()).toBe("%PDF-");
  expect(foreign).toEqual([]);
  expect(errors).toEqual([]);
});

test("the home page hands a presentation over to the tool", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("universal-drop").locator('input[type="file"]').setInputFiles(DECK);
  const tools = page.getByTestId("drop-tools").getByRole("link");
  await expect(tools).toHaveCount(1);
  await expect(page.getByTestId("drop-workflows")).toHaveCount(0);
  await tools.first().click();
  await expect(page).toHaveURL(/\/powerpoint-to-pdf$/);
  await expect(page.getByTestId("pptx-stats")).toContainText("3 slides", { timeout: 30000 });
});

test("French page on a phone: a file that is not a presentation is explained, no overflow", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/fr/powerpoint-to-pdf");
  const input = page.locator('input[type="file"]');
  await input.setInputFiles({ name: "notes.pptx", mimeType: "", buffer: Buffer.from("hello") });
  await expect(page.getByText("notes.pptx n’est pas une présentation PowerPoint")).toBeVisible({ timeout: 20000 });
  await input.setInputFiles(DECK);
  await expect(page.getByTestId("pptx-stats")).toContainText("diapositives", { timeout: 30000 });
  expect(await overflow(page)).toBe(0);
});
