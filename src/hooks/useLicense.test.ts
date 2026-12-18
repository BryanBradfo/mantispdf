import { afterEach, describe, expect, it, vi } from "vitest";

/** PRO_ON_SALE is read once at module load, from the build-time checkout URL. */
async function load(url: string | undefined) {
  vi.resetModules();
  if (url !== undefined) vi.stubEnv("VITE_MANTIS_CHECKOUT_URL", url);
  return import("./useLicense");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Pro offer", () => {
  it("is hidden while no checkout page is configured", async () => {
    const m = await load(undefined);
    expect(m.CHECKOUT_URL).toBe("");
    expect(m.PRO_ON_SALE).toBe(false);
  });

  it("is hidden for a blank or non-https checkout value", async () => {
    expect((await load("  ")).PRO_ON_SALE).toBe(false);
    expect((await load("http://shop.example/buy")).PRO_ON_SALE).toBe(false);
  });

  it("appears once a real checkout page is set", async () => {
    const m = await load(" https://shop.example/buy/pro ");
    expect(m.CHECKOUT_URL).toBe("https://shop.example/buy/pro");
    expect(m.PRO_ON_SALE).toBe(true);
  });
});
