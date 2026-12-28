import type { PptxRequest } from "../lib/pptx/client";
import { pptxToPdf } from "../lib/pptx/convert";
import { serve } from "./office";

serve(({ bytes, includeHidden }: PptxRequest, tools) => pptxToPdf(bytes, { includeHidden }, tools));
