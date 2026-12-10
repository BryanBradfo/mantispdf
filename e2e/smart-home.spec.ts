import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The smart home: universal drop with tool suggestions and in-memory handoff, Ctrl+K search, pins and recents, paste. */
const fx = (n: string) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));

interface Payload {
  name: string;
  type: string;
  bytes: number[];
}

const fixture = (name: string, type = "application/pdf"): Payload => ({ name, type, bytes: [...readFileSync(fx(name))] });
const textFile = (name: string, text: string): Payload => ({ name, type: "text/plain", bytes: [...Buffer.from(text)] });

/** Drops files on the page like a file manager would (dragenter, then drop on the overlay). */
async function dropFiles(page: Page, files: Payload[]) {
  // The lazy page has mounted its zone (the overlay listens from then on).
  await expect(page.getByTestId("page-drop-overlay")).toBeAttached({ timeout: 20000 });
  await page.evaluate((files) => {
    const make = () => {
      const dt = new DataTransfer();
      for (const f of files) dt.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
      return dt;
    };
    document.body.dispatchEvent(new DragEvent("dragenter", { dataTransfer: make(), bubbles: true, cancelable: true }));
    const target = document.querySelector('[data-testid="page-drop-overlay"]') ?? document.body;
    target.dispatchEvent(new DragEvent("drop", { dataTransfer: make(), bubbles: true, cancelable: true }));
  }, files);
}

/** A paste with files in the clipboard (a screenshot), sent to the focused element or the body. */
async function pasteFiles(page: Page, files: Payload[]) {
  await expect(page.getByTestId("page-drop-overlay")).toBeAttached({ timeout: 20000 });
  await page.evaluate((files) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, files);
}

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

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const result = (page: Page) => page.getByTestId("drop-result");
const toolLink = (page: Page, name: string) => result(page).getByTestId("drop-tools").getByRole("link", { name, exact: true });

test.describe("universal drop", () => {
  test("one PDF: the panel lists convert tools first; PDF to Word converts that file", async ({ page, baseURL }) => {
    const foreign = watchForeign(page, new URL(baseURL!).origin);
    await page.goto("/");
    await expect(page.getByTestId("universal-drop").getByText("Drop any file to see what you can do with it")).toBeVisible();
    await dropFiles(page, [fixture("word-report.pdf")]);
    await expect(result(page)).toBeVisible();
    await expect(result(page).getByTestId("drop-names")).toHaveText("word-report.pdf");
    await expect(result(page).getByRole("heading", { name: "What do you want to do?" })).toBeFocused();
    const links = result(page).getByTestId("drop-tools").getByRole("link");
    await expect(links.first()).toHaveAccessibleName(/PDF to Word/);
    await expect(result(page).getByTestId("drop-tools").getByRole("link", { name: /^Compare PDF/ })).toContainText("Needs 2 PDFs");
    // The grid below stays as it was.
    await expect(page.locator("#tools").getByRole("link")).toHaveCount(32);

    await toolLink(page, "PDF to Word").click();
    await expect(page).toHaveURL(/\/pdf-to-word$/);
    // The handed-over file is converted, as if it had been dropped on the tool.
    await expect(page.getByTestId("word-stats")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("word-stats")).toContainText("2 pages");
    // Consumed once: coming back to the tool shows an empty drop zone.
    await page.goto("/");
    await page.goto("/pdf-to-word");
    await expect(page.getByTestId("drop-button")).toBeVisible();
    expect(foreign).toEqual([]);
  });

  test("Ctrl+click (new tab) on a tool hands nothing over: the tool opened later is empty", async ({ page, context }) => {
    await page.goto("/");
    await dropFiles(page, [fixture("alpha.pdf")]);
    const [tab] = await Promise.all([context.waitForEvent("page"), toolLink(page, "Compress PDF").click({ modifiers: ["Control"] })]);
    await tab.close();
    await expect(page).toHaveURL(/\/$/);
    // A plain in-app visit to the tool finds no waiting files.
    await page.evaluate(() => {
      history.pushState({}, "", "/compress");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(page.locator('input[type="file"][data-engine-ready="true"]')).toBeAttached({ timeout: 20000 });
    await page.waitForTimeout(300);
    await expect(page.getByTestId("drop-button")).toBeVisible();
  });

  test("two PDFs: Merge first, and Merge receives both", async ({ page }) => {
    await page.goto("/");
    await dropFiles(page, [fixture("alpha.pdf"), fixture("bravo.pdf")]);
    await expect(result(page).getByText("2 files")).toBeVisible();
    await expect(result(page).getByText("Tools that take one PDF open the first one.")).toBeVisible();
    const links = result(page).getByTestId("drop-tools").getByRole("link");
    await expect(links.nth(0)).toHaveAccessibleName("Merge PDF");
    await expect(links.nth(1)).toHaveAccessibleName("Compare PDF");
    await toolLink(page, "Merge PDF").click();
    await expect(page).toHaveURL(/\/merge$/);
    await expect(page.getByTestId("merge-card")).toHaveCount(2, { timeout: 20000 });
  });

  test("two PDFs to a single-file tool: the first opens, a note says the other was left out", async ({ page }) => {
    await page.goto("/");
    await dropFiles(page, [fixture("alpha.pdf"), fixture("bravo.pdf")]);
    await toolLink(page, "Compress PDF").click();
    await expect(page.getByTestId("handoff-note")).toHaveText("This tool opens one file at a time: alpha.pdf is open, 1 other file was left out.");
    await expect(page.getByTestId("drop-button")).toHaveCount(0, { timeout: 20000 });
  });

  test("two PDFs to Compare: Original and Modified are filled in order", async ({ page }) => {
    await page.goto("/");
    await dropFiles(page, [fixture("compare-a.pdf"), fixture("compare-b.pdf")]);
    await toolLink(page, "Compare PDF").click();
    await expect(page.getByTestId("compare-slot-a")).toContainText("compare-a.pdf", { timeout: 20000 });
    await expect(page.getByTestId("compare-slot-b")).toContainText("compare-b.pdf", { timeout: 20000 });
  });

  test("a HEIC photo: HEIC to PDF first, and it receives the photo", async ({ page }) => {
    await page.goto("/");
    // No type, as phones often send it: found by its bytes.
    await dropFiles(page, [fixture("photo.heic", "")]);
    const links = result(page).getByTestId("drop-tools").getByRole("link");
    await expect(links).toHaveCount(2);
    await expect(links.nth(0)).toHaveAccessibleName("HEIC to PDF");
    await links.nth(0).click();
    await expect(page).toHaveURL(/\/heic-to-pdf$/);
    await expect(page.getByTestId("image-card")).toHaveCount(1, { timeout: 20000 });
  });

  test("unsupported files: a notice lists what works; Choose other files goes back", async ({ page }) => {
    await page.goto("/");
    await dropFiles(page, [textFile("notes.txt", "hello")]);
    await expect(result(page).getByTestId("drop-unsupported")).toContainText("MantisPDF takes PDF files and images");
    await expect(result(page).getByTestId("drop-tools")).toHaveCount(0);
    await result(page).getByRole("button", { name: "Choose other files" }).click();
    await expect(page.getByTestId("universal-drop").locator('input[type="file"]')).toBeFocused();
  });

  test("the file picker works too, and a text file next to a PDF is listed as left out", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("universal-drop").locator('input[type="file"]').setInputFiles([
      { name: "alpha.pdf", mimeType: "application/pdf", buffer: readFileSync(fx("alpha.pdf")) },
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hi") },
    ]);
    await expect(result(page).getByText("1 file is left out, it is not a PDF or an image: notes.txt.")).toBeVisible();
  });

  test("Ctrl+V with a screenshot on the home page shows the image tools", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("universal-drop")).toBeVisible();
    await pasteFiles(page, [{ ...fixture("alpha.png", "image/png"), name: "image.png" }]);
    await expect(result(page).getByTestId("drop-names")).toHaveText(/^pasted-image-\d+\.png$/);
    await expect(result(page).getByTestId("drop-tools").getByRole("link")).toHaveText(["Images to PDF"]);
  });
});

test("a page drop right after load (engine still starting) is held, not opened by the browser", async ({ page }) => {
  await page.goto("/merge");
  await dropFiles(page, [fixture("alpha.pdf"), fixture("bravo.pdf")]);
  // One drop, no retry: the files wait for the engine.
  await expect(page.getByTestId("merge-card")).toHaveCount(2, { timeout: 20000 });
  await expect(page).toHaveURL(/\/merge$/);
});

test("paste a PNG on Images to PDF adds it", async ({ page }) => {
  await page.goto("/images-to-pdf");
  await expect(page.getByTestId("drop-button")).toBeVisible();
  await pasteFiles(page, [{ ...fixture("alpha.png", "image/png"), name: "image.png" }]);
  await expect(page.getByTestId("image-card")).toHaveCount(1, { timeout: 20000 });
});

test.describe("Ctrl+K search", () => {
  test('FR: Ctrl+K, type "caviar", Enter opens Caviarder', async ({ page }) => {
    await page.goto("/fr");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Rechercher un outil" });
    await expect(dialog).toBeVisible();
    await page.keyboard.type("caviar");
    await expect(dialog.getByRole("option").first()).toContainText("Caviarder");
    await expect(dialog.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/fr\/redact$/);
    await expect(dialog).toBeHidden();
  });

  test('"/" opens it; Esc closes it and gives focus back', async ({ page }) => {
    await page.goto("/merge");
    const search = page.getByTestId("header-search");
    await search.focus();
    await page.keyboard.press("/");
    const dialog = page.getByRole("dialog", { name: "Search tools" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(search).toBeFocused();
  });

  test("the header button opens it; an English page also finds French words", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("header-search").click();
    const dialog = page.getByRole("dialog", { name: "Search tools" });
    await expect(dialog.getByRole("option")).toHaveCount(32);
    await page.keyboard.type("fusionner");
    await expect(dialog.getByRole("option").first()).toContainText("Merge PDF");
    await page.keyboard.type("zzzz");
    await expect(dialog.getByTestId("search-empty")).toBeVisible();
  });
});

test("recents and pins appear on the home page and survive a reload", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("tool-shortcuts")).toHaveCount(0);
  await page.goto("/sign");
  await page.getByTestId("pin-toggle").click();
  await expect(page.getByTestId("pin-toggle")).toHaveAttribute("aria-pressed", "true");
  await page.goto("/ocr");
  await expect(page.getByTestId("tool-eyebrow")).toBeVisible();
  await page.goto("/");
  const pinned = page.getByRole("region", { name: "Pinned" });
  const recent = page.getByRole("region", { name: "Recent" });
  await expect(pinned.getByRole("link")).toHaveText(["Sign PDF"]);
  await expect(recent.getByRole("link")).toHaveText(["OCR PDF", "Sign PDF"]);
  // Above section 01.
  const rows = (await page.getByTestId("tool-shortcuts").boundingBox())!;
  const first = (await page.locator("#tools").getByRole("heading", { level: 2 }).first().boundingBox())!;
  expect(rows.y + rows.height).toBeLessThanOrEqual(first.y);
  await page.reload();
  await expect(pinned.getByRole("link")).toHaveText(["Sign PDF"]);
  // Only tool ids are stored.
  const stored = await page.evaluate(() => [localStorage.getItem("mantis:recent"), localStorage.getItem("mantis:pinned")]);
  expect(stored).toEqual(['["ocr","sign"]', '["sign"]']);
});

for (const [locale, path] of [["en", "/"], ["fr", "/fr"]] as const) {
  test(`${locale} 390 px: the drop zone, its result and the search dialog fit`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    await expect(page.getByTestId("universal-drop")).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await dropFiles(page, [fixture("alpha.pdf"), fixture("bravo.pdf"), textFile(`${"very-long-file-name-".repeat(5)}.txt`, "x")]);
    await expect(result(page)).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    const box = (await result(page).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const d = (await dialog.boundingBox())!;
    expect(d.x).toBeGreaterThanOrEqual(0);
    expect(d.x + d.width).toBeLessThanOrEqual(390);
  });
}

test("the prerendered home HTML carries the new FAQ entry and nothing client-only", async ({ request }) => {
  const en = await (await request.get("/")).text();
  expect(en).toContain("How can I check that my files are never uploaded?");
  for (const s of ["Drop any file to see what you can do with it", "Pinned", "Ctrl K"]) expect(en).not.toContain(s);
  const fr = await (await request.get("/fr")).text();
  expect(fr).toContain("Comment vérifier que mes fichiers ne sont jamais envoyés");
});
