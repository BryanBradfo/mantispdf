import { test, expect, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const fx = (n: string) => fileURLToPath(new URL(`./fixtures/${n}`, import.meta.url));

const SECTIONS = {
  en: ["Organize", "Optimize and convert", "Edit and sign", "Security and privacy", "Analyze"],
  fr: ["Organiser", "Optimiser et convertir", "Éditer et signer", "Sécurité et confidentialité", "Analyser"],
};

/** Horizontal overflow of the page, in CSS pixels (0 when nothing sticks out). */
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const [locale, path] of [["en", "/"], ["fr", "/fr"]] as const) {
  test(`${locale} home: five tool sections and 33 tool links`, async ({ page }) => {
    await page.goto(path);
    const tools = page.locator("#tools");
    await expect(tools.getByRole("heading", { level: 2 })).toHaveText(SECTIONS[locale].map((name, i) => `0${i + 1} / ${name}`));
    for (const name of SECTIONS[locale]) await expect(tools.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();
    await expect(tools.getByRole("link")).toHaveCount(33);
    const prefix = locale === "fr" ? "/fr/" : "/";
    for (const href of await tools.getByRole("link").evaluateAll((as) => as.map((a) => a.getAttribute("href")))) {
      expect(href?.startsWith(prefix), String(href)).toBe(true);
    }
  });
}

const BAND = {
  en: { title: "MantisPDF Desktop App", prefix: "/" },
  fr: { title: "MantisPDF pour ordinateur", prefix: "/fr/" },
};

for (const [locale, path] of [["en", "/"], ["fr", "/fr"]] as const) {
  test(`${locale} home: the desktop app band sits above section 01 with three OS tiles`, async ({ page }) => {
    await page.goto(path);
    const band = page.getByRole("region", { name: BAND[locale].title });
    await expect(band).toBeVisible();
    const tiles = band.getByRole("link");
    await expect(tiles).toHaveText([/macOS$/, /Windows$/, /Linux$/]);
    expect(await tiles.evaluateAll((as) => as.map((a) => a.getAttribute("href")))).toEqual(
      ["mac", "windows", "linux"].map((os) => `${BAND[locale].prefix}download?os=${os}`),
    );
    const bandBottom = (await band.boundingBox())!;
    const first = (await page.locator("#tools").getByRole("heading", { level: 2 }).first().boundingBox())!;
    expect(bandBottom.y + bandBottom.height).toBeLessThanOrEqual(first.y);
  });
}

test("the macOS tile opens /download on the macOS tab, whatever the visitor's OS", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "userAgentData", { get: () => ({ platform: "Windows" }), configurable: true });
  });
  await page.goto("/fr");
  await page.getByRole("region", { name: BAND.fr.title }).getByRole("link", { name: /macOS/ }).click();
  await expect(page).toHaveURL(/\/fr\/download\?os=mac$/);
  await expect(page.getByRole("tab", { name: "macOS" })).toHaveAttribute("aria-selected", "true");
});

test("the hero button scrolls to the tools", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Choose a tool" }).click();
  await expect(page).toHaveURL(/#tools$/);
  await expect(page.locator("#tools").getByRole("heading", { name: "Organize" })).toBeInViewport();
});

test("the theme is dark by default and the toggle persists after reload", async ({ page }) => {
  await page.goto("/");
  const html = page.locator("html");
  await expect(html).toHaveClass(/\bdark\b/);
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  await expect(html).not.toHaveClass(/\bdark\b/);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(html).not.toHaveClass(/\bdark\b/);
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  await page.reload();
  await expect(html).toHaveClass(/\bdark\b/);
});

test("the TOOLS menu lists every tool, closes on Escape and returns focus", async ({ page }) => {
  await page.goto("/merge");
  const button = page.getByRole("button", { name: "Tools" });
  await button.click();
  const menu = page.getByRole("navigation", { name: "All tools" });
  await expect(menu.getByRole("link")).toHaveCount(33);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await menu.getByRole("link", { name: "Redact PDF" }).click();
  await expect(page).toHaveURL(/\/redact$/);
  await expect(menu).toHaveCount(0);
});

test("no other origin is contacted on the home page", async ({ page, baseURL }) => {
  const origins = new Set<string>();
  page.on("request", (r) => origins.add(new URL(r.url()).origin));
  await page.goto("/");
  await expect(page.locator("#tools").getByRole("link")).toHaveCount(33);
  await page.waitForLoadState("networkidle");
  const self = new URL(baseURL!).origin;
  expect([...origins].filter((o) => o !== self && o !== "null")).toEqual([]);
});

test.describe("on a 390 px phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const path of ["/fr", "/fr/merge"]) {
    test(`${path} does not scroll sideways`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator("h1")).toBeVisible();
      expect(await overflow(page)).toBe(0);
    });
  }

  test("the desktop band stacks its tiles in one column and fits the phone", async ({ page }) => {
    await page.goto("/");
    const tiles = page.getByRole("region", { name: BAND.en.title }).getByRole("link");
    await expect(tiles).toHaveCount(3);
    const xs = await tiles.evaluateAll((as) => as.map((a) => Math.round(a.getBoundingClientRect().x)));
    expect(new Set(xs).size).toBe(1);
    expect(await overflow(page)).toBe(0);
  });

  test("the footer of a tool page fits the phone and links every tool under /fr", async ({ page }) => {
    await page.goto("/fr/merge");
    const footer = page.getByRole("contentinfo");
    await footer.scrollIntoViewIfNeeded();
    await expect(footer.getByRole("heading", { name: "Projet" })).toBeVisible();
    const nav = footer.getByRole("navigation", { name: "Plan du site" });
    await expect(nav.getByRole("link", { name: "Fusionner PDF" })).toHaveAttribute("href", "/fr/merge");
    expect((await nav.locator('a[href^="/fr/"]').count())).toBe(34);
    expect(await overflow(page)).toBe(0);
    expect(await footer.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  });

  test("/fr/merge does not scroll sideways with two files loaded", async ({ page }) => {
    await page.goto("/fr/merge");
    await expect(async () => {
      await page.locator('input[type="file"]').setInputFiles([fx("alpha.pdf"), fx("bravo.pdf")]);
      await expect(page.getByTestId("merge-card")).toHaveCount(2, { timeout: 3000 });
    }).toPass({ timeout: 20000 });
    await expect(page.getByRole("button", { name: "Fusionner 2\u00a0fichiers" })).toBeVisible();
    expect(await overflow(page)).toBe(0);
  });

  test("the menu button opens the tools, the language switch and GitHub", async ({ page }) => {
    await page.goto("/fr");
    await page.getByRole("button", { name: "Menu" }).click();
    await expect(page.getByRole("navigation", { name: "Langue" })).toBeVisible();
    expect(await overflow(page)).toBe(0);
    await page.getByRole("navigation", { name: "Tous les outils" }).getByRole("link", { name: "Fusionner PDF" }).click();
    await expect(page).toHaveURL(/\/fr\/merge$/);
    await expect(page.getByRole("heading", { name: "Fusionner PDF", level: 1 })).toBeVisible();
  });
});

for (const width of [1024, 1440, 1920]) {
  test(`the hero leaves no hole at ${width} px: the mantis is as tall as the text, the drop zone spans both`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/fr");
    const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
    const text = await box("hero-text");
    const figure = await box("hero-figure");
    const zone = await box("universal-drop");
    expect(Math.abs(figure.y - text.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(figure.y + figure.height - (text.y + text.height))).toBeLessThanOrEqual(1);
    expect(zone.y).toBeGreaterThan(figure.y + figure.height);
    expect(Math.abs(zone.x - text.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(zone.x + zone.width - (figure.x + figure.width))).toBeLessThanOrEqual(1);
  });
}
