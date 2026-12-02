import { test, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

const fx = (n: string) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));
const PDFJS = fileURLToPath(new URL("../node_modules/pdfjs-dist/build/pdf.mjs", import.meta.url));

/** Requests outside the page's own origin (blob:/data: are local). */
function watchOrigin(page: Page, origin: string): string[] {
  const foreign: string[] = [];
  page.on("request", (r) => {
    const u = r.url();
    if (!u.startsWith(origin) && !u.startsWith("blob:") && !u.startsWith("data:")) foreign.push(u);
  });
  return foreign;
}

async function download(page: Page, name: string | RegExp): Promise<{ bytes: Uint8Array; file: string }> {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name }).click()]);
  return { bytes: new Uint8Array(await readFile(await dl.path())), file: dl.suggestedFilename() };
}

interface Rendered {
  pages: number;
  /** Page size in points. */
  width: number;
  height: number;
  /** Bounding box of non-white pixels, in points (null if blank). */
  ink: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Mean RGB of the top and bottom quarters of the ink box. */
  top: [number, number, number];
  bottom: [number, number, number];
}

/** Renders page `n` with pdf.js in the browser (white page, scale 4). */
async function renderPage(page: Page, bytes: Uint8Array, n: number): Promise<Rendered> {
  await page.route("**/__pdfjs/pdf.mjs", async (route) => route.fulfill({ contentType: "text/javascript", body: await readFile(PDFJS) }));
  await page.goto("/robots.txt");
  return page.evaluate(
    async ({ data, n }) => {
      const pdfjs = (await import("/__pdfjs/pdf.mjs")) as typeof import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("/pdf.worker.min.mjs", location.origin).href;
      const doc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
      const pg = await doc.getPage(n);
      const vp = pg.getViewport({ scale: 4 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("no 2d context");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pg.render({ canvasContext: ctx, viewport: vp }).promise;
      const { width, height } = canvas;
      const px = ctx.getImageData(0, 0, width, height).data;
      let x0 = width, y0 = height, x1 = -1, y1 = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          if (px[i] < 235 || px[i + 1] < 235 || px[i + 2] < 235) {
            x0 = Math.min(x0, x);
            x1 = Math.max(x1, x);
            y0 = Math.min(y0, y);
            y1 = Math.max(y1, y);
          }
        }
      }
      const mean = (ay: number, by: number): [number, number, number] => {
        let r = 0, g = 0, b = 0, c = 0;
        for (let y = ay; y < by; y++) {
          for (let x = x0 + 2; x < x1 - 1; x++) {
            const i = (y * width + x) * 4;
            r += px[i]; g += px[i + 1]; b += px[i + 2]; c++;
          }
        }
        return [r / c, g / c, b / c];
      };
      const h = y1 - y0;
      const pages = doc.numPages;
      await doc.destroy();
      const pt = (v: number) => v / 4;
      return {
        pages,
        width: pt(width),
        height: pt(height),
        ink: x1 < 0 ? null : { x0: pt(x0), y0: pt(y0), x1: pt(x1 + 1), y1: pt(y1 + 1) },
        top: x1 < 0 ? [255, 255, 255] : mean(y0 + Math.floor(h * 0.1), y0 + Math.floor(h * 0.4)),
        bottom: x1 < 0 ? [255, 255, 255] : mean(y0 + Math.floor(h * 0.6), y0 + Math.floor(h * 0.9)),
      };
    },
    { data: Array.from(bytes), n },
  );
}

const isRed = ([r, g, b]: number[]) => r > 200 && g < 60 && b < 60;
const isBlue = ([r, g, b]: number[]) => b > 200 && r < 60 && g < 60;

/** photo.heic (scripts/make-heic-fixture.py): stored 64x32 px, red left, blue right, irot a quarter turn. */
const PX = 0.75;

async function addFiles(page: Page, files: Parameters<ReturnType<Page["locator"]>["setInputFiles"]>[0], count: number) {
  const cards = page.getByTestId("image-card");
  await expect(async () => {
    await page.locator('input[type="file"]').setInputFiles(files);
    await expect(cards).toHaveCount(count, { timeout: 3000 });
  }).toPass({ timeout: 20000 });
  return cards;
}

test("HEIC to PDF: the photo decodes with libheif in a worker, upright, on a one-page PDF", async ({ page, baseURL }) => {
  const foreign = watchOrigin(page, baseURL ?? "");
  const libheif: string[] = [];
  page.on("request", (r) => {
    if (/\/assets\/(libheif-bundle-|heic\.worker-)/.test(r.url())) libheif.push(new URL(r.url()).pathname);
  });
  await page.goto("/heic-to-pdf");
  await expect(page.getByRole("heading", { level: 1, name: "HEIC to PDF" })).toBeVisible();
  // The decoder is fetched on the first HEIC only, never with the page.
  expect(libheif).toEqual([]);

  const cards = await addFiles(page, fx("photo.heic"), 1);
  await expect(cards.nth(0)).toContainText("photo.heic");
  // Chromium cannot show a HEIC: the card names the format.
  await expect(cards.nth(0).getByTestId("image-card-format")).toHaveText("HEIC");

  // Fit to image, no margin: the page follows the upright photo, 32 x 64 px = 24 x 48 pt.
  await page.getByLabel("Sheet size").selectOption("fit");
  await page.getByLabel("Margin (mm)").fill("0");
  const { bytes, file } = await download(page, "Create PDF");
  expect(file).toBe("photo.pdf");
  expect(libheif.some((p) => /^\/assets\/libheif-bundle-[\w-]+\.mjs$/.test(p))).toBe(true);
  expect(libheif.some((p) => /^\/assets\/heic\.worker-[\w-]+\.js$/.test(p))).toBe(true);

  const r = await renderPage(page, bytes, 1);
  expect(r.pages).toBe(1);
  // The engine's smallest sheet side is 36 pt, so the 24 pt wide photo sits centred on a 36 x 48 pt page.
  expect(Math.abs(r.width - 36)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(r.height - 64 * PX)).toBeLessThanOrEqual(0.5);
  expect(r.ink).not.toBeNull();
  expect(Math.abs(r.ink!.x1 - r.ink!.x0 - 32 * PX)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(r.ink!.y1 - r.ink!.y0 - 64 * PX)).toBeLessThanOrEqual(0.5);
  // Upright (irot applied once): the stored left (red) half is on TOP, the right (blue) half at the BOTTOM.
  expect(isRed(r.top)).toBe(true);
  expect(isBlue(r.bottom)).toBe(true);

  expect(foreign).toEqual([]);
});

test("Images to PDF takes a HEIC next to other images, and a broken HEIC fails alone", async ({ page, baseURL }) => {
  const foreign = watchOrigin(page, baseURL ?? "");
  await page.goto("/images-to-pdf");
  const heic = await readFile(fx("photo.heic"));
  // A HEIC without a MIME type (as some systems hand it over), and a cut one libheif cannot read.
  const cards = await addFiles(
    page,
    [
      { name: "IMG_0001.HEIC", mimeType: "", buffer: heic },
      { name: "alpha.png", mimeType: "image/png", buffer: await readFile(fx("alpha.png")) },
      { name: "broken.heic", mimeType: "image/heic", buffer: heic.subarray(0, 300) },
      // Named HEIC, but empty: no ftyp at all.
      { name: "empty.heic", mimeType: "", buffer: Buffer.alloc(0) },
      // A HEIC with neither a type nor an extension: recognised by its bytes.
      { name: "photo", mimeType: "", buffer: heic },
    ],
    5,
  );
  await expect(cards.nth(4).getByTestId("image-card-format")).toHaveText("HEIC");
  await expect(cards.nth(0)).toContainText("IMG_0001.HEIC");

  const { bytes, file } = await download(page, "Create PDF");
  expect(file).toBe("images.pdf");
  await expect(page.getByTestId("heic-skipped")).toHaveText(
    "These HEIC photos could not be read and were left out: broken.heic and empty.heic. The other images are in the PDF.",
  );

  const r = await renderPage(page, bytes, 1);
  // Three pages: the two good HEICs and the PNG. Page 1 = the HEIC, upright, centred on A4.
  expect(r.pages).toBe(3);
  expect(Math.abs(r.width - 595.28)).toBeLessThanOrEqual(1);
  expect(r.ink).not.toBeNull();
  expect(Math.abs(r.ink!.x1 - r.ink!.x0 - 32 * PX)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(r.ink!.y1 - r.ink!.y0 - 64 * PX)).toBeLessThanOrEqual(1.5);
  expect(isRed(r.top)).toBe(true);
  expect(isBlue(r.bottom)).toBe(true);

  expect(foreign).toEqual([]);
});

test("a lone unreadable HEIC says so", async ({ page }) => {
  await page.goto("/fr/heic-to-pdf");
  const heic = await readFile(fx("photo.heic"));
  await addFiles(page, [{ name: "cassé.heic", mimeType: "image/heic", buffer: heic.subarray(0, 300) }], 1);
  await page.getByRole("button", { name: "Créer le PDF" }).click();
  await expect(page.getByText("Impossible de lire cassé.heic\u00a0: Cette photo HEIC est illisible")).toBeVisible();
});

for (const locale of ["en", "fr"] as const) {
  test.describe(`${locale} HEIC to PDF on a 390 px phone`, () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test("nothing scrolls sideways, before and after a photo is added", async ({ page }) => {
      const prefix = locale === "fr" ? "/fr" : "";
      await page.goto(`${prefix}/heic-to-pdf`);
      await expect(page.getByRole("heading", { level: 1, name: locale === "fr" ? "HEIC en PDF" : "HEIC to PDF" })).toBeVisible();
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(await overflow()).toBe(0);
      await addFiles(page, fx("photo.heic"), 1);
      expect(await overflow()).toBe(0);
    });
  });
}
