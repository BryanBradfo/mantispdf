import { describe, it, expect, beforeAll, vi } from "vitest";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { LocaleProvider } from "../i18n";
import type { ConvertOptions } from "../lib/markdown/convert";
import type { Conversion } from "../lib/markdown/types";
import PdfToMarkdownPage from "./PdfToMarkdownPage";

vi.mock("../hooks/usePdfWorker", () => ({
  usePdfWorker: () => ({ ready: true, initProblem: null, pageSizes: async () => [[612, 792]] }),
}));
vi.mock("../lib/pdf", () => ({
  pdfjs: { getDocument: () => ({ promise: Promise.resolve({ numPages: 1, destroy: async () => undefined }) }) },
}));

const RESULT: Conversion = {
  blocks: [{ kind: "heading", level: 1, text: "Title" }, { kind: "paragraph", text: "Converted body text of the document." }],
  pages: 1,
  words: 6,
  headings: 1,
  empty: false,
};
/** Runs started by the page: the first hangs until aborted, the next ones finish at once. */
const runs: AbortSignal[] = [];
vi.mock("../lib/markdown/convert", () => ({
  convertDocument: (_doc: unknown, { signal, onProgress }: ConvertOptions) => {
    runs.push(signal!);
    if (runs.length > 1) return Promise.resolve(RESULT);
    onProgress?.(0, 1);
    return new Promise((_, reject) =>
      signal!.addEventListener("abort", () => reject(Object.assign(new Error("Conversion cancelled"), { name: "AbortError" }))),
    );
  },
}));

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

/** Let the file read and the conversion settle (FileReader and promises resolve over a few ticks). */
async function until(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i++) await act(async () => new Promise((r) => setTimeout(r, 10)));
}

const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);

describe("PdfToMarkdownPage", () => {
  it("cancels a running conversion, then converts again on Convert", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <HelmetProvider>
          <MemoryRouter initialEntries={["/pdf-to-markdown"]}>
            <Suspense fallback={null}>
              <LocaleProvider>
                <PdfToMarkdownPage />
              </LocaleProvider>
            </Suspense>
          </MemoryRouter>
        </HelmetProvider>,
      );
    });
    const file = new File([new Uint8Array([37, 80, 68, 70])], "report.pdf", { type: "application/pdf" });
    const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, "files", { value: [file], configurable: true });
    await act(async () => picker.dispatchEvent(new Event("change", { bubbles: true })));
    await until(() => host.querySelector('[role="progressbar"]') !== null);

    expect(host.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(runs).toHaveLength(1);
    await act(async () => button(host, "Cancel")!.click());
    expect(runs[0].aborted).toBe(true);
    expect(host.textContent).toContain("Conversion cancelled.");
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(host.querySelector('[data-testid="markdown-preview"]')).toBeNull();
    // The aborted run never shows an error.
    expect(host.querySelector('[role="alert"]')).toBeNull();

    await act(async () => button(host, "Convert")!.click());
    await until(() => host.querySelector('[data-testid="markdown-preview"]') !== null);
    expect(runs).toHaveLength(2);
    expect(host.querySelector('[data-testid="markdown-preview"]')?.textContent).toBe("# Title\n\nConverted body text of the document.\n");
    expect(host.textContent).not.toContain("Conversion cancelled.");

    act(() => root.unmount());
    host.remove();
  });
});
