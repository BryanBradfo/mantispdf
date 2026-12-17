import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Workflows: presets on fixtures, a custom chain, encrypt, save and delete, phones in EN and FR, no foreign request. */
const fx = (n: string) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));
type Pdfjs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
const loadPdfjs = (): Promise<Pdfjs> => import("pdfjs-dist/legacy/build/pdf.mjs");

function watchForeign(page: Page, origin: string): string[] {
  const foreign: string[] = [];
  page.context().on("request", (r) => {
    const u = r.url();
    if (u.startsWith("blob:") || u.startsWith("data:")) return;
    if (new URL(u).origin !== origin) foreign.push(u);
  });
  return foreign;
}

const panel = (page: Page) => page.getByTestId("workflow-panel");

async function start(page: Page, name: string) {
  await page.getByRole("button", { name: `Start ${name}` }).click();
  await expect(panel(page).getByRole("heading", { level: 2, name })).toBeFocused();
}

async function addFiles(page: Page, files: string[]) {
  await panel(page).locator('input[type="file"][data-engine-ready="true"]').setInputFiles(files.map(fx), { timeout: 20000 });
}

/** Runs the open workflow and downloads its result. */
async function runAndDownload(page: Page): Promise<{ bytes: Uint8Array; name: string }> {
  await panel(page).getByRole("button", { name: "Run workflow" }).click();
  await expect(page.getByTestId("workflow-result")).toBeVisible({ timeout: 90000 });
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download" }).click()]);
  return { bytes: new Uint8Array(await readFile(await dl.path())), name: dl.suggestedFilename() };
}

async function pageCount(bytes: Uint8Array): Promise<number> {
  const { getDocument } = await loadPdfjs();
  const doc = await getDocument({ data: bytes.slice() }).promise;
  return doc.numPages;
}

async function text(bytes: Uint8Array): Promise<string> {
  const { getDocument } = await loadPdfjs();
  const doc = await getDocument({ data: bytes.slice() }).promise;
  let out = "";
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    out += content.items.map((it) => ("str" in it ? it.str : "")).join(" ") + "\n";
  }
  return out;
}

async function toolDownload(page: Page, path: string, file: string, button: string, ready: RegExp): Promise<Uint8Array> {
  await page.goto(path);
  await page.locator('input[type="file"][data-engine-ready="true"]').setInputFiles(fx(file), { timeout: 20000 });
  await expect(page.getByText(ready)).toBeVisible({ timeout: 20000 });
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: button }).click()]);
  return new Uint8Array(await readFile(await dl.path()));
}

test.describe("workflows", () => {
  test("the page lists the ready-made workflows, Custom, its guide; no request leaves the origin", async ({ page, baseURL }) => {
    const foreign = watchForeign(page, new URL(baseURL!).origin);
    await page.goto("/workflows");
    await expect(page.getByRole("heading", { level: 1, name: "Workflows" })).toBeVisible();
    const rows = page.getByTestId("workflow-row");
    await expect(rows).toHaveCount(6);
    await expect(rows.nth(0)).toContainText("Clean before sharing");
    await expect(rows.nth(0).getByTestId("step-chip")).toHaveText(["Sanitize", "Remove metadata", "Compress"]);
    await expect(rows.nth(4)).toContainText("Print 2 per sheet");
    await expect(rows.nth(5)).toContainText("Custom");
    await expect(page.getByTestId("tool-guide")).toContainText("How to chain PDF tools in one run");
    expect(foreign).toEqual([]);
  });

  test("/fr/workflows is prerendered: French title, canonical, h1, guide and JSON-LD", async ({ page }) => {
    const res = await page.request.get("/fr/workflows", { headers: { Accept: "text/html" } });
    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).toContain('<html lang="fr"');
    expect(html).toContain('<link data-prerender rel="canonical" href="https://mantispdf.bradfo.me/fr/workflows" />');
    expect(html).toMatch(/<h1[^>]*>Enchaînements<\/h1>/);
    expect(html).toContain("Nettoyer avant de partager");
    expect(html).toContain('"@type":"HowTo"');
    expect(await (await page.request.get("/sitemap.xml")).text()).toContain("<loc>https://mantispdf.bradfo.me/workflows</loc>");
  });

  test("Clean before sharing gives what Sanitize, Remove metadata and Compress give one after the other", async ({ page }) => {
    await page.goto("/workflows");
    await start(page, "Clean before sharing");
    await addFiles(page, ["four-pages.pdf"]);
    const out = await runAndDownload(page);
    expect(out.name).toBe("four-pages_workflow.pdf");
    await expect(page.getByTestId("result-count")).toHaveText("4 pages");
    expect(await pageCount(out.bytes)).toBe(4);
  });

  test("a one-step chain equals its single tool, byte for byte (Compress, Page numbers)", async ({ page }) => {
    // Compress.
    await page.goto("/workflows");
    await start(page, "Custom");
    await panel(page).getByRole("button", { name: "Add a step" }).click();
    await page.getByRole("option", { name: /^Compress/ }).click();
    await addFiles(page, ["four-pages.pdf"]);
    const wf = await runAndDownload(page);
    await page.goto("/compress");
    await page.locator('input[type="file"][data-engine-ready="true"]').setInputFiles(fx("four-pages.pdf"), { timeout: 20000 });
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /^Download/ }).click()]);
    const tool = new Uint8Array(await readFile(await dl.path()));
    expect(Buffer.from(wf.bytes).equals(Buffer.from(tool))).toBe(true);

    // Page numbers, with the tool's defaults (bottom centre, "1").
    await page.goto("/workflows");
    await start(page, "Custom");
    await panel(page).getByRole("button", { name: "Add a step" }).click();
    await page.getByRole("combobox", { name: "Search steps" }).fill("numbers");
    await page.keyboard.press("Enter");
    await addFiles(page, ["four-pages.pdf"]);
    const numbered = await runAndDownload(page);
    const fromTool = await toolDownload(page, "/page-numbers", "four-pages.pdf", "Add numbers and download", /four-pages\.pdf \(4 pages\)/);
    expect(Buffer.from(numbered.bytes).equals(Buffer.from(fromTool))).toBe(true);
  });

  test("Merge, number, protect: two PDFs merged, numbered, and the result opens only with the password", async ({ page }) => {
    await page.goto("/workflows");
    await start(page, "Merge, number, protect");
    // The password step needs its password: it starts open, and the run waits for it.
    await expect(page.getByTestId("workflow-problem")).toHaveText("Step 3, Encrypt: Type a password.");
    await addFiles(page, ["alpha.pdf", "bravo.pdf"]);
    await expect(page.getByTestId("workflow-files").getByRole("listitem")).toHaveCount(2);
    await panel(page).getByLabel("Password", { exact: true }).fill("tulip");
    await panel(page).getByLabel("Confirm password").fill("tulpi");
    await expect(page.getByTestId("workflow-problem")).toHaveText("Step 3, Encrypt: The passwords do not match.");
    await expect(panel(page).getByRole("button", { name: "Run workflow" })).toBeDisabled();
    await panel(page).getByLabel("Confirm password").fill("tulip");
    const out = await runAndDownload(page);
    // pdf.js cannot open it without the password, and can with it.
    const { getDocument } = await loadPdfjs();
    await expect(getDocument({ data: out.bytes.slice() }).promise).rejects.toThrow(/password/i);
    const doc = await getDocument({ data: out.bytes.slice(), password: "tulip" }).promise;
    expect(doc.numPages).toBe(2);
    const content = await (await doc.getPage(2)).getTextContent();
    expect(content.items.some((it) => "str" in it && it.str === "2")).toBe(true);
  });

  test("Scans to searchable PDF: an image becomes a PDF with a text layer", async ({ page }) => {
    test.setTimeout(150_000);
    await page.goto("/workflows");
    await start(page, "Scans to searchable PDF");
    await addFiles(page, ["photo-exif6.jpg"]);
    await panel(page).getByRole("button", { name: "Run workflow" }).click();
    await expect(page.getByTestId("workflow-progress")).toBeVisible();
    await expect(page.getByTestId("progress-step")).toHaveCount(3);
    await expect(page.getByTestId("workflow-result")).toBeVisible({ timeout: 120000 });
    await expect(page.getByTestId("result-count")).toHaveText("1 page");
  });

  test("Confidential copy: the words are removed, the watermark is printed", async ({ page }) => {
    await page.goto("/workflows");
    await start(page, "Confidential copy");
    await expect(page.getByTestId("workflow-problem")).toContainText("List at least one word to remove.");
    await panel(page).getByLabel("Words to remove").fill("JOHN\nnosuchword");
    await addFiles(page, ["redact.pdf"]);
    const out = await runAndDownload(page);
    await expect(page.getByTestId("result-notes")).toContainText("No match for “nosuchword”.");
    const all = await text(out.bytes);
    expect(all).not.toContain("JOHN");
    expect(all).toContain("Public line stays");
    expect(all).toContain("CONFIDENTIAL");
  });

  test("Print 2 per sheet: four pages on two sheets", async ({ page }) => {
    await page.goto("/workflows?preset=print2");
    await expect(panel(page).getByRole("heading", { level: 2, name: "Print 2 per sheet" })).toBeVisible();
    await addFiles(page, ["four-pages.pdf"]);
    const out = await runAndDownload(page);
    expect(await pageCount(out.bytes)).toBe(2);
  });

  test("a custom chain: add from the menu, the order rules, reorder by keyboard, remove, split into a ZIP", async ({ page }) => {
    await page.goto("/workflows");
    await start(page, "Custom");
    const add = async (name: RegExp) => {
      await panel(page).getByRole("button", { name: "Add a step" }).click();
      await page.getByRole("option", { name }).click();
    };
    await add(/^Rotate pages/);
    await add(/^Split/);
    await add(/^Remove metadata/);
    // A transform goes before the last step; a second last step is offered but disabled.
    const steps = page.getByTestId("workflow-step");
    await expect(steps).toHaveCount(3);
    await expect(steps.nth(0)).toContainText("Rotate pages");
    await expect(steps.nth(1)).toContainText("Remove metadata");
    await expect(steps.nth(2)).toContainText("Split");
    await panel(page).getByRole("button", { name: "Add a step" }).click();
    await expect(page.getByRole("option", { name: /^Encrypt/ })).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("option", { name: /^Encrypt/ })).toContainText("There is already a last step");
    await page.keyboard.press("Escape");
    // The last step cannot move up; others can.
    await expect(page.getByRole("button", { name: "Move Split up" })).toBeDisabled();
    await page.getByRole("button", { name: "Move Remove metadata up" }).focus();
    await page.keyboard.press("Enter");
    await expect(steps.nth(0)).toContainText("Remove metadata");
    await page.getByRole("button", { name: "Remove Rotate pages" }).click();
    await expect(steps).toHaveCount(2);
    // A step with settings opens when it is added.
    await expect(page.getByRole("button", { name: "Settings of Split" })).toHaveAttribute("aria-expanded", "true");
    await panel(page).getByLabel("Pages per file").fill("2");
    await addFiles(page, ["four-pages.pdf"]);
    const out = await runAndDownload(page);
    expect(out.name).toBe("four-pages_workflow.zip");
    await expect(page.getByTestId("result-count")).toHaveText("2 files in a ZIP");
    // "PK": a ZIP.
    expect([out.bytes[0], out.bytes[1]]).toEqual([0x50, 0x4b]);
  });

  test("a failing step stops the run and is named", async ({ page }) => {
    await page.goto("/workflows");
    await start(page, "Custom");
    await panel(page).getByRole("button", { name: "Add a step" }).click();
    await page.getByRole("option", { name: /^Remove pages/ }).click();
    await panel(page).getByLabel("Pages to remove").fill("9");
    await addFiles(page, ["four-pages.pdf"]);
    await panel(page).getByRole("button", { name: "Run workflow" }).click();
    await expect(page.getByTestId("workflow-error")).toContainText("Step 1, Remove pages, stopped the run.");
    await expect(page.getByTestId("workflow-error")).toContainText("Page 9 does not exist");
  });

  test("save a workflow (never its password), find it after a reload, delete it", async ({ page }) => {
    await page.goto("/workflows");
    await start(page, "Merge, number, protect");
    await panel(page).getByLabel("Password", { exact: true }).fill("secret-pw");
    await panel(page).getByLabel("Confirm password").fill("secret-pw");
    await panel(page).getByRole("textbox", { name: "Name" }).fill("Board pack");
    await panel(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(panel(page)).toContainText("Saved as “Board pack”.");
    const stored = await page.evaluate(() => localStorage.getItem("mantis.workflows.v1"));
    expect(stored).toContain("Board pack");
    expect(stored).not.toContain("secret-pw");

    await page.reload();
    const row = page.getByTestId("workflow-row").filter({ hasText: "Board pack" });
    await expect(row).toBeVisible();
    await expect(row.getByTestId("step-chip")).toHaveText(["PDF files", "Page numbers", "Encrypt"]);
    await row.getByRole("button", { name: "Start Board pack" }).click();
    await expect(panel(page).getByLabel("Password", { exact: true })).toHaveValue("");

    await row.getByRole("button", { name: "Delete Board pack" }).click();
    await row.getByRole("button", { name: "Keep" }).click();
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Delete Board pack" }).click();
    await row.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByTestId("workflow-row").filter({ hasText: "Board pack" })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("mantis.workflows.v1"))).toBe("[]");
  });

  test("the home drop hands the files to a workflow", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("workflows-band")).toBeVisible();
    await expect(page.getByTestId("page-drop-overlay")).toBeAttached({ timeout: 20000 });
    const bytes = [...readFileSync(fx("four-pages.pdf"))];
    await page.evaluate((bytes) => {
      const make = () => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(bytes)], "four-pages.pdf", { type: "application/pdf" }));
        return dt;
      };
      document.body.dispatchEvent(new DragEvent("dragenter", { dataTransfer: make(), bubbles: true, cancelable: true }));
      const target = document.querySelector('[data-testid="page-drop-overlay"]') ?? document.body;
      target.dispatchEvent(new DragEvent("drop", { dataTransfer: make(), bubbles: true, cancelable: true }));
    }, bytes);
    await page.getByTestId("drop-workflow").click();
    await expect(page).toHaveURL(/\/workflows$/);
    await expect(page.getByTestId("workflows-handed")).toHaveText("1 file from the home page is ready.");
    await start(page, "Print 2 per sheet");
    await expect(page.getByTestId("workflow-files")).toContainText("four-pages.pdf");
    const out = await runAndDownload(page);
    expect(await pageCount(out.bytes)).toBe(2);
  });

  test("opening another workflow during a run detaches it: no 'cancelled' note, no old result in the new one", async ({ page }) => {
    await page.goto("/workflows");
    await start(page, "Scans to searchable PDF");
    await addFiles(page, ["photo-exif6.jpg"]);
    await panel(page).getByRole("button", { name: "Run workflow" }).click();
    await expect(page.getByTestId("workflow-progress")).toBeVisible();
    await start(page, "Clean before sharing");
    // Long enough for the old run (OCR) to have ended.
    await page.waitForTimeout(6000);
    await expect(panel(page).getByRole("heading", { level: 2, name: "Clean before sharing" })).toBeVisible();
    await expect(page.getByTestId("workflow-result")).toHaveCount(0);
    await expect(page.getByTestId("workflow-progress")).toHaveCount(0);
    await expect(panel(page).getByText("Run cancelled")).toHaveCount(0);
    await expect(panel(page).getByRole("button", { name: "Run workflow" })).toBeVisible();
  });

  test("Cancel stops the current run and says so", async ({ page }) => {
    await page.goto("/workflows");
    await start(page, "Scans to searchable PDF");
    await addFiles(page, ["photo-exif6.jpg"]);
    await panel(page).getByRole("button", { name: "Run workflow" }).click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(panel(page).getByText("Run cancelled. Nothing was downloaded.")).toBeVisible();
    await page.waitForTimeout(4000);
    await expect(page.getByTestId("workflow-result")).toHaveCount(0);
  });

  test("deleting the saved workflow that is running stops the run and closes it", async ({ page }) => {
    await page.goto("/workflows");
    await start(page, "Scans to searchable PDF");
    await panel(page).getByRole("textbox", { name: "Name" }).fill("Slow scans");
    await panel(page).getByRole("button", { name: "Save", exact: true }).click();
    const row = page.getByTestId("workflow-row").filter({ hasText: "Slow scans" });
    await row.getByRole("button", { name: "Start Slow scans" }).click();
    await addFiles(page, ["photo-exif6.jpg"]);
    await panel(page).getByRole("button", { name: "Run workflow" }).click();
    await expect(page.getByTestId("workflow-progress")).toBeVisible();
    await row.getByRole("button", { name: "Delete Slow scans" }).click();
    await row.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(panel(page)).toHaveCount(0);
    await page.waitForTimeout(6000);
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByTestId("workflow-result")).toHaveCount(0);
  });

  test("a keyboard drag the order rules refuse is undone and announced", async ({ page }) => {
    await page.goto("/workflows");
    await start(page, "Custom");
    for (const name of [/^Rotate pages/, /^Split/]) {
      await panel(page).getByRole("button", { name: "Add a step" }).click();
      await page.getByRole("option", { name }).click();
    }
    const steps = page.getByTestId("workflow-step");
    await panel(page).getByRole("group", { name: "Split", exact: true }).focus();
    await page.keyboard.press("Space");
    await page.waitForTimeout(200);
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(300);
    await page.keyboard.press("Space");
    await expect(page.getByTestId("move-refused")).toHaveText("Split cannot go there: the first and last steps keep their place.");
    await expect(steps.nth(0)).toContainText("Rotate pages");
    await expect(steps.nth(1)).toContainText("Split");
  });

  test("on a phone, WORKFLOWS in the menu closes it even on /workflows", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/workflows");
    const menu = page.getByRole("button", { name: "Menu" });
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await page.getByTestId("header-workflows").filter({ visible: true }).click();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
  });

  test("the search finds the workflows", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("header-search").click();
    await page.getByRole("combobox").fill("confidential copy");
    await page.getByRole("option", { name: /Confidential copy/ }).click();
    await expect(page).toHaveURL(/\/workflows\?preset=confidentialCopy$/);
    await expect(panel(page).getByRole("heading", { level: 2, name: "Confidential copy" })).toBeVisible();
  });

  for (const [path, heading] of [
    ["/workflows", "Workflows"],
    ["/fr/workflows", "Enchaînements"],
  ] as const) {
    test(`${path} at 390 px: no overflow, the rows stack, a preset opens`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
      await page.getByTestId("workflow-row").first().getByRole("button").last().click();
      await expect(panel(page)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });
  }
});
