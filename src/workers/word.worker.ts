import type { WordRequest } from "../lib/word/client";
import { docxToPdf } from "../lib/word/convert";
import { serve } from "./office";

serve(({ bytes }: WordRequest, tools) => docxToPdf(bytes, tools));
