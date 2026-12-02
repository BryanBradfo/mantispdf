import type { Namespace } from "../../types";

/** HEIC to PDF: the Images to PDF page (namespace imagesToPdf) with its own title, intro and hint. */
export default {
  seoTitle: "HEIC to PDF: Convert iPhone Photos to PDF | MantisPDF by Bradfo",
  seoDescription: "Convert HEIC and HEIF photos from an iPhone or iPad to PDF, one per page. Free, private, nothing is uploaded.",
  heading: "HEIC to PDF",
  intro: "Turn HEIC photos from an iPhone or iPad into a PDF, one photo per page, the right way up. The photos are decoded on your device, never uploaded.",
  hint: "HEIC, HEIF, also JPG, PNG, WebP",
} as const satisfies Namespace;
