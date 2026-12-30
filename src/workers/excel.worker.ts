import type { ExcelRequest } from "../lib/excel/client";
import { xlsxToPdf } from "../lib/excel/convert";
import { serve } from "./office";

serve(({ bytes, ...options }: ExcelRequest, tools) => xlsxToPdf(bytes, options, tools));
