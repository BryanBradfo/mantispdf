/** Limits shared by every image decode (lib/imageInput and the HEIC worker). */

/** Most pixels one decode may allocate. */
export const MAX_DECODE_PIXELS = 100_000_000;

/** A budget check refused an image before its pixels were allocated: its message is meant for the user as is. */
export class BudgetError extends Error {}
