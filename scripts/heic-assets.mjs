// The HEIC decoder (libheif-js, LGPL-3.0) ships as its own file in dist/assets/, emitted unmodified by Vite
// (`?url` in src/workers/heic.worker.ts), with its licence texts and a notice next to it (emitted by the
// `heicLicence` plugin in vite.config.ts from the sources below).
//
//   node scripts/heic-assets.mjs --check D   fail unless D/assets holds exactly one libheif file, byte for byte
//                                            the npm one, the worker that loads it, the licences and the notice
//                                            naming the installed version (postbuild)
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The npm file the worker imports (mirrors the `?url` import in src/workers/heic.worker.ts). */
export const LIBHEIF_FILE = "libheif-js/libheif-wasm/libheif-bundle.mjs";

/** Licence files and the notice emitted into dist/assets: file name to source (absolute), for the project at `root`. */
export function heicLicenseSources(root) {
  const nm = join(root, "node_modules");
  return {
    "libheif.NOTICE.md": join(root, "scripts/heic-NOTICE.md"),
    "libheif-js.LICENSE.txt": join(nm, "libheif-js/LICENSE"),
    "libheif.LICENSE.txt": join(nm, "libheif-js/libheif-wasm/LICENSE"),
  };
}

/** The problems of `dist` (empty when it is fine). */
export function checkHeicAssets(dist, root = process.cwd()) {
  const problems = [];
  const assets = join(dist, "assets");
  const names = existsSync(assets) ? readdirSync(assets) : [];
  const bundles = names.filter((n) => /^libheif-bundle-[\w-]+\.mjs$/.test(n));
  const workers = names.filter((n) => /^heic\.worker-[\w-]+\.js$/.test(n));
  if (bundles.length !== 1) problems.push(`assets: expected one libheif-bundle-*.mjs, found ${bundles.length}`);
  else if (!readFileSync(join(assets, bundles[0])).equals(readFileSync(join(root, "node_modules", LIBHEIF_FILE))))
    problems.push(`assets/${bundles[0]} is not the npm ${LIBHEIF_FILE} byte for byte`);
  if (workers.length !== 1) problems.push(`assets: expected one heic.worker-*.js, found ${workers.length}`);
  else if (bundles.length === 1 && !readFileSync(join(assets, workers[0]), "utf8").includes(bundles[0]))
    problems.push(`assets/${workers[0]} does not load ${bundles[0]}`);
  // libheif must never be inlined into another chunk (it would then be neither separate nor lazy).
  for (const n of names.filter((n) => /\.js$/.test(n) && !workers.includes(n)))
    if (readFileSync(join(assets, n), "utf8").includes("heif_context_alloc")) problems.push(`assets/${n} contains libheif code`);
  for (const [name, src] of Object.entries(heicLicenseSources(root))) {
    const file = join(assets, name);
    if (!existsSync(file) || statSync(file).size === 0) problems.push(`assets/${name} is missing`);
    else if (!readFileSync(file).equals(readFileSync(src))) problems.push(`assets/${name} differs from its source`);
  }
  const version = JSON.parse(readFileSync(join(root, "node_modules/libheif-js/package.json"), "utf8")).version;
  if (!readFileSync(join(root, "scripts/heic-NOTICE.md"), "utf8").includes(`libheif-js@${version}`))
    problems.push(`scripts/heic-NOTICE.md does not name libheif-js@${version}`);
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const check = process.argv.indexOf("--check");
  const dist = join(root, process.argv[check + 1] ?? "dist");
  const problems = checkHeicAssets(dist, root);
  if (problems.length) {
    console.error(`HEIC decoder check failed in ${dist}:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`HEIC decoder: libheif ships unmodified in its own file, with its licences and notice, in ${dist}/assets`);
}
