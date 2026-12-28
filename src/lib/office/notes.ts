/** Missing characters named in a notice. */
const SHOWN_CHARS = 20;

/** The first characters no font has, for a notice. */
export const someChars = (missing: string[]) => missing.slice(0, SHOWN_CHARS).join(" ") + (missing.length > SHOWN_CHARS ? " …" : "");
