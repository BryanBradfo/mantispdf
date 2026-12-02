// Types of scripts/heic-assets.mjs for vite.config.ts and the unit test (src/lib/heic/assets.test.ts).
export const LIBHEIF_FILE: string;
export function heicLicenseSources(root: string): Record<string, string>;
export function checkHeicAssets(dist: string, root?: string): string[];
