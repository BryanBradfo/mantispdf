/** Test kit (node environment): the real wasm writer and fonts. Needs `npm run build:wasm` and the copied fonts. */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { parseManifest } from "../fonts/manifest";
import type { PptxTools } from "./convert";

const PKG = fileURLToPath(new URL("../../../crates/mantis-wasm/pkg/", import.meta.url));
const FONTS = fileURLToPath(new URL("../../../public/fonts-runtime/", import.meta.url));
export const toolsBuilt = existsSync(`${PKG}mantis_wasm_bg.wasm`) && existsSync(`${FONTS}fonts.json`);

/** Fresh tools for one conversion; every picture decodes to one red pixel unless it is an EMF. */
export async function nodeTools(): Promise<PptxTools> {
  const wasm = (await import("mantis-wasm")) as unknown as typeof import("mantis-wasm") & { initSync: (m: { module: BufferSource }) => unknown };
  wasm.initSync({ module: readFileSync(`${PKG}mantis_wasm_bg.wasm`) });
  return {
    writer: new wasm.SlideWriter(),
    manifest: parseManifest(JSON.parse(readFileSync(`${FONTS}fonts.json`, "utf8"))),
    font: async (file) => new Uint8Array(readFileSync(FONTS + file)),
    decode: async (_, type) => {
      if (/emf|wmf/.test(type)) throw new Error("not decodable");
      return { width: 1, height: 1, pixels: new Uint8Array([200, 30, 30, 128]) };
    },
  };
}

const NS = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** The smallest deck: 720 x 405 pt, no master or theme, one slide per string of shape XML. */
export function tinyDeck(slides: string[], show: boolean[] = []): Uint8Array {
  const rels = (items: string) => strToU8(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`);
  return zipSync({
    "_rels/.rels": rels(`<Relationship Id="r1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/>`),
    "ppt/presentation.xml": strToU8(
      `<p:presentation ${NS}><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="s${i}"/>`).join("")}</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`,
    ),
    "ppt/_rels/presentation.xml.rels": rels(slides.map((_, i) => `<Relationship Id="s${i}" Type="${REL}/slide" Target="slides/slide${i}.xml"/>`).join("")),
    ...Object.fromEntries(
      slides.map((s, i) => [
        `ppt/slides/slide${i}.xml`,
        strToU8(`<p:sld ${NS}${show[i] === false ? ' show="0"' : ""}><p:cSld><p:spTree>${s}</p:spTree></p:cSld></p:sld>`),
      ]),
    ),
  });
}

/** A shape at (x, y) of size w x h, in points. */
export const shape = (x: number, y: number, w: number, h: number, props: string, text = "") =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>${props}</p:spPr>${
    text && `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"/><a:t>${text}</a:t></a:r></a:p></p:txBody>`
  }</p:sp>`;
