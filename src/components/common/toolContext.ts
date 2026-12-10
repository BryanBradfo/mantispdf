import { createContext, useContext } from "react";
import type { ToolId } from "../../lib/tools";

export interface ToolPage {
  tool: ToolId;
  /** A single-file zone was handed several files from the home page: it kept `kept` and left out `dropped`. */
  onFirstOnly: (kept: string, dropped: number) => void;
}

/** The tool page rendering (set by ToolShell): its drop zones take the files handed over from the home page. */
export const ToolPageContext = createContext<ToolPage | null>(null);

export function useToolPage(): ToolPage | null {
  return useContext(ToolPageContext);
}
