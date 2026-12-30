import { test, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

const fx = (n: string) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));

async function upload(page: Page, file: string, count: number) {
  await expect(async () => {
    await page.locator('input[type="file"]').setInputFiles(fx(file));
    await expect(page.getByTestId("planner-card")).toHaveCount(count, { timeout: 3000 });
  }).toPass({ timeout: 20000 });
}

async function pageCount(bytes: Uint8Array): Promise<number> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return (await getDocument({ data: bytes }).promise).numPages;
}

// blanks.pdf: 1 text, 2 empty, 3 blank scan, 4 page number, 5 undecodable picture, 6 invisible text,
// 7 blank scan with show-through, 8 text, 9 undecodable mask, 10 hidden layer, 11 pale bars.
test("finds the blank pages, keeps the doubtful ones and follows the level", async ({ page }) => {
  await page.goto("/remove-blank-pages");
  await upload(page, "blanks.pdf", 11);
  const range = page.getByLabel("Pages to remove");
  await expect(page.getByText("2 blank pages found: 2-3")).toBeVisible({ timeout: 20000 });
  await expect(page.getByText(/^6 pages are nearly empty or hold something you cannot see, and were not selected: 4-6, 9-11/)).toBeVisible();
  await expect(range).toHaveValue("2-3");

  await page.getByRole("button", { name: "Worn scan" }).click();
  await expect(range).toHaveValue("2-3, 7");
  await page.getByRole("button", { name: "Fully empty" }).click();
  await expect(range).toHaveValue("2");

  // A page put in by hand, or put back, stays so whatever the level.
  await page.getByRole("button", { name: "Remove Page 8" }).click();
  await page.getByRole("button", { name: "Standard" }).click();
  await expect(range).toHaveValue("2-3, 8");
  await page.getByRole("button", { name: "Select these pages too" }).click();
  await expect(range).toHaveValue("2-6, 8-11");

  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download", exact: true }).click()]);
  expect(dl.suggestedFilename()).toBe("blanks_no_blank_pages.pdf");
  expect(await pageCount(new Uint8Array(await readFile(await dl.path())))).toBe(2);
});

test("says so when no page is blank, and offers no download", async ({ page }) => {
  await page.goto("/fr/remove-blank-pages");
  await upload(page, "four-pages.pdf", 4);
  await expect(page.getByText("Aucune page blanche trouvée.")).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole("button", { name: "Télécharger", exact: true })).toBeDisabled();
});
