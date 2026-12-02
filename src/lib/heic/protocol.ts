/**
 * Wire format of the HEIC decoder worker (src/workers/heic.worker.ts), request-ID correlated.
 *
 * A decode is a handshake, so the caller's budget check runs on the real size BEFORE any pixel is
 * allocated: `decode` -> the worker parses the file and answers `size` -> the caller sends `proceed`
 * (or `abort`) -> the worker decodes the primary image, upright, and answers `success` with the RGBA
 * pixels (transferred). Any step can answer `failure` instead.
 */
export type HeicRequest =
  | { type: "decode"; id: number; bytes: ArrayBuffer }
  | { type: "proceed"; id: number }
  | { type: "abort"; id: number };

/** Why a decode failed: the file is not a HEIC libheif can read, it is over the pixel limit, or libheif did not load. */
export type HeicFailure = "unreadable" | "too-large" | "load";

export type HeicResponse =
  | { type: "size"; id: number; width: number; height: number }
  | { type: "success"; id: number; width: number; height: number; pixels: ArrayBuffer }
  | { type: "failure"; id: number; reason: HeicFailure; error: string };
