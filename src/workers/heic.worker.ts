import { createHeicHandler, type LibheifLike } from "../lib/heic/handler";
import type { HeicRequest } from "../lib/heic/protocol";
// libheif-js (LGPL-3.0) is emitted by Vite as its own hashed file in assets/, byte for byte (`?url`), and
// imported at runtime on the first HEIC: never in the main bundle, never precached (src/pwa/config.ts
// caches it on first use), and replaceable as the LGPL asks. Its licence and notice ship next to it
// (scripts/heic-assets.mjs). The bundle inlines its WebAssembly and initialises synchronously.
import libheifUrl from "libheif-js/libheif-wasm/libheif-bundle.mjs?url";

type LibheifModule = { default: (options?: object) => LibheifLike };

async function loadLibheif(): Promise<LibheifLike> {
  const mod = (await import(/* @vite-ignore */ new URL(libheifUrl, self.location.href).href)) as LibheifModule;
  return mod.default();
}

// Only inside a real worker: importing this module in tests must not touch `self`.
if (typeof self !== "undefined" && typeof document === "undefined") {
  const handle = createHeicHandler(loadLibheif, (res, transfer) => (self as unknown as Worker).postMessage(res, transfer ?? []));
  self.onmessage = (e: MessageEvent<HeicRequest>) => void handle(e.data);
  // libheif paints in its own setTimeout callback: a throw there lands here, not in the handler.
  self.addEventListener("unhandledrejection", (e) => {
    e.preventDefault();
    handle.failActive();
  });
  self.addEventListener("error", (e) => {
    e.preventDefault();
    handle.failActive();
  });
}
