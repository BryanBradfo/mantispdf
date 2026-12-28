import { unzipSync } from "fflate";
import { parseXml, type El } from "./xml";

/** Why a file cannot be converted; the page words each one. */
export type OfficeProblem = "legacy" | "encrypted" | "wrongType" | "tooBig" | "noSlides" | "onlyHidden";

export class OfficeError extends Error {
  constructor(readonly problem: OfficeProblem) {
    super(`PPTX: ${problem}`);
  }
}

/** A font file that could not be fetched: the whole conversion stops. */
export class FontLoadError extends Error {}

/** Uncompressed bytes one part, and all the parts read, may take. */
const MAX_PART = 256 * 1024 * 1024;
const MAX_TOTAL = 1024 * 1024 * 1024;

export interface Rel {
  type: string;
  /** Part path for an internal target, the raw target for an external one. */
  target: string;
  external: boolean;
}

function decodeXml(bytes: Uint8Array): string {
  const label = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  return new TextDecoder(label).decode(bytes);
}

/** `target` seen from the part `from`, as a part path without its leading slash. */
export function resolvePart(from: string, target: string): string {
  const parts = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const p of target.split("/")) {
    if (p === "..") parts.pop();
    else if (p !== "" && p !== ".") parts.push(p);
  }
  return parts.join("/");
}

/** The first bytes of an OLE compound file: a legacy .ppt, or a .pptx locked with a password. */
const CFB = [0xd0, 0xcf, 0x11, 0xe0];

/** The parts of an Office file, unpacked when asked for. */
export class OfficePackage {
  private readonly sizes = new Map<string, number>();
  private readonly names = new Map<string, string>();
  private readonly xml = new Map<string, El | null>();
  private readonly relations = new Map<string, Map<string, Rel>>();
  private used = 0;

  /** `knows`: the newer drawing features (`mc:Choice`) the caller draws itself. */
  constructor(
    private readonly data: Uint8Array,
    private readonly knows?: (requires: string) => boolean,
  ) {
    if (CFB.every((b, i) => data[i] === b)) {
      // A password-protected file wraps the package in an "EncryptedPackage" stream (UTF-16 name).
      const name = [..."EncryptedPackage"].flatMap((c) => [c.charCodeAt(0), 0]);
      const has = (at: number) => name.every((b, i) => data[at + i] === b);
      let at = data.indexOf(name[0]);
      while (at >= 0 && !has(at)) at = data.indexOf(name[0], at + 1);
      throw new OfficeError(at >= 0 ? "encrypted" : "legacy");
    }
    try {
      unzipSync(data, {
        filter: (f) => {
          const name = f.name.replace(/\\/g, "/");
          this.sizes.set(f.name, f.originalSize);
          this.names.set(name.toLowerCase(), f.name);
          return false;
        },
      });
    } catch {
      throw new OfficeError("wrongType");
    }
  }

  has(path: string): boolean {
    return this.names.has(path.toLowerCase());
  }

  bytes(path: string): Uint8Array | undefined {
    const name = this.names.get(path.toLowerCase());
    if (name === undefined) return undefined;
    const size = this.sizes.get(name) ?? 0;
    this.used += size;
    if (size > MAX_PART || this.used > MAX_TOTAL) throw new OfficeError("tooBig");
    try {
      return unzipSync(this.data, { filter: (f) => f.name === name })[name];
    } catch {
      return undefined;
    }
  }

  /** The part's root element; undefined when it is missing or unreadable. */
  part(path: string): El | undefined {
    let el = this.xml.get(path);
    if (el === undefined) {
      const bytes = this.bytes(path);
      try {
        el = bytes ? parseXml(decodeXml(bytes), this.knows) : null;
      } catch {
        el = null;
      }
      this.xml.set(path, el);
    }
    return el ?? undefined;
  }

  /** Forgets a part's tree (slides are read once). */
  release(path: string): void {
    this.xml.delete(path);
    this.relations.delete(path);
  }

  rels(path: string): Map<string, Rel> {
    let rels = this.relations.get(path);
    if (!rels) {
      rels = new Map();
      const cut = path.lastIndexOf("/") + 1;
      for (const r of this.part(`${path.slice(0, cut)}_rels/${path.slice(cut)}.rels`)?.all("Relationship") ?? []) {
        const [id, type, target] = [r.str("Id"), r.str("Type"), r.str("Target")];
        if (!id || !type || target === undefined) continue;
        const external = r.str("TargetMode") === "External";
        rels.set(id, { type: type.slice(type.lastIndexOf("/") + 1), target: external ? target : resolvePart(path, safeDecode(target)), external });
      }
      this.relations.set(path, rels);
    }
    return rels;
  }

  relOfType(path: string, type: string): string | undefined {
    for (const r of this.rels(path).values()) if (r.type === type && !r.external) return r.target;
    return undefined;
  }
}

function safeDecode(target: string): string {
  try {
    return decodeURI(target);
  } catch {
    return target;
  }
}
