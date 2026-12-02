import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LIBHEIF_FILE, checkHeicAssets, heicLicenseSources } from "../../../scripts/heic-assets.mjs";

const ROOT = resolve(__dirname, "../../..");

describe("HEIC decoder assets", () => {
  it("imports the same npm file the check compares", () => {
    const worker = readFileSync(join(ROOT, "src/workers/heic.worker.ts"), "utf8");
    expect(worker).toContain(`"${LIBHEIF_FILE}?url"`);
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    // Pinned exactly: the notice names this version.
    expect(pkg.dependencies["libheif-js"]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(readFileSync(join(ROOT, "scripts/heic-NOTICE.md"), "utf8")).toContain(`libheif-js@${pkg.dependencies["libheif-js"]}`);
  });

  it("runs after the build", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.postbuild).toContain("node scripts/heic-assets.mjs --check dist");
  });

  describe("checkHeicAssets", () => {
    let dist: string;
    const assets = () => join(dist, "assets");
    beforeAll(() => {
      dist = mkdtempSync(join(tmpdir(), "mantis-heic-"));
      mkdirSync(assets(), { recursive: true });
      copyFileSync(join(ROOT, "node_modules", LIBHEIF_FILE), join(assets(), "libheif-bundle-AbC_1-2.mjs"));
      writeFileSync(join(assets(), "heic.worker-Zz9.js"), 'import("/assets/libheif-bundle-AbC_1-2.mjs")');
      writeFileSync(join(assets(), "index-Q1.js"), "console.log(1)");
      for (const [name, src] of Object.entries(heicLicenseSources(ROOT))) copyFileSync(src, join(assets(), name));
    });
    afterAll(() => rmSync(dist, { recursive: true, force: true }));

    it("passes a dist with the unmodified decoder, its worker, licences and notice", () => {
      expect(checkHeicAssets(dist, ROOT)).toEqual([]);
    });

    it("fails on a missing licence, a modified decoder or libheif inlined in a chunk", () => {
      rmSync(join(assets(), "libheif.LICENSE.txt"));
      writeFileSync(join(assets(), "libheif-bundle-AbC_1-2.mjs"), "modified");
      writeFileSync(join(assets(), "index-Q1.js"), "heif_context_alloc()");
      expect(checkHeicAssets(dist, ROOT)).toEqual([
        "assets/libheif-bundle-AbC_1-2.mjs is not the npm libheif-js/libheif-wasm/libheif-bundle.mjs byte for byte",
        "assets/index-Q1.js contains libheif code",
        "assets/libheif.LICENSE.txt is missing",
      ]);
    });
  });
});
