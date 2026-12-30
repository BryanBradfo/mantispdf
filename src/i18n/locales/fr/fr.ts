import type { Dictionary } from "../../types";
import type { EnDictionary } from "../en";
import common from "./common";
import compress from "./compress";
import crop from "./crop";
import extractImages from "./extractImages";
import extractPages from "./extractPages";
import geometry from "./geometry";
import home from "./home";
import imagesToPdf from "./imagesToPdf";
import heicToPdf from "./heicToPdf";
import merge from "./merge";
import nUp from "./nUp";
import organize from "./organize";
import pages from "./pages";
import pdfToImage from "./pdfToImage";
import pdfToMarkdown from "./pdfToMarkdown";
import pdfToWord from "./pdfToWord";
import pdfToExcel from "./pdfToExcel";
import powerpointToPdf from "./powerpointToPdf";
import wordToPdf from "./wordToPdf";
import excelToPdf from "./excelToPdf";
import removePages from "./removePages";
import removeBlankPages from "./removeBlankPages";
import resize from "./resize";
import rotate from "./rotate";
import seo from "./seo";
import split from "./split";
import editPdf from "./editPdf";
import fillForm from "./fillForm";
import redact from "./redact";
import ocr from "./ocr";
import compare from "./compare";
import stamp from "./stamp";
import watermark from "./watermark";
import pageNumbers from "./pageNumbers";
import headerFooter from "./headerFooter";
import bates from "./bates";
import sign from "./sign";
import encrypt from "./encrypt";
import unlock from "./unlock";
import sanitize from "./sanitize";
import metadata from "./metadata";
import removeMetadata from "./removeMetadata";
import editMetadata from "./editMetadata";
import download from "./download";
import howto from "./howto";
import search from "./search";
import workflows from "./workflows";

/** French, loaded as its own chunk when a `/fr` page is first rendered (or preloaded). */
const fr: Dictionary<EnDictionary> = {
  common,
  home,
  seo,
  pages,
  geometry,
  split,
  merge,
  compress,
  rotate,
  organize,
  removePages,
  removeBlankPages,
  extractPages,
  pdfToImage,
  pdfToMarkdown,
  pdfToWord,
  pdfToExcel,
  powerpointToPdf,
  wordToPdf,
  excelToPdf,
  imagesToPdf,
  heicToPdf,
  extractImages,
  crop,
  resize,
  nUp,
  stamp,
  watermark,
  pageNumbers,
  headerFooter,
  bates,
  sign,
  encrypt,
  unlock,
  sanitize,
  metadata,
  removeMetadata,
  editMetadata,
  editPdf,
  fillForm,
  redact,
  ocr,
  compare,
  download,
  howto,
  search,
  workflows,
};

export default fr;
