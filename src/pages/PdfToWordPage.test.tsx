import { describe, it, expect, beforeAll, vi } from "vitest";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { LocaleProvider } from "../i18n";
import type { DocxOptions, DocxResult } from "../lib/docx/convert";
import PdfToWordPage from "./PdfToWordPage";

vi.mock("../hooks/usePdfWorker", () => ({
  usePdfWorker: () => ({ ready: true, initProblem: null, pageSizes: async () => [[612, 792]] }),
}));
vi.mock("../lib/pdf", () => ({
  pdfjs: {
    OPS: {},
    AnnotationMode: { DISABLE: 0 },
    getDocument: () => ({ promise: Promise.resolve({ numPages: 1, destroy: async () => undefined }) }),
  },
}));

const RESULT: DocxResult = { bytes: new Uint8Array([80, 75]), pages: 1, paragraphs: 12, tables: 1, images: 2, empty: false };
/** Runs started by the page: the first hangs until aborted, the next ones finish at once. */
const runs: DocxOptions[] = [];
vi.mock("../lib/docx/convert", () => ({
  pdfToDocx: (_doc: unknown, opts: DocxOptions) => {
    runs.push(opts);
    if (runs.length > 1) return Promise.resolve(RESULT);
    opts.onProgress?.(0, 1);
    return new Promise((_, reject) =>
      opts.signal!.addEventListener("abort", () => reject(Object.assign(new Error("Conversion cancelled"), { name: "AbortError" }))),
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

describe("PdfToWordPage", () => {
  it("cancels a running conversion, converts again on Convert, and again when an option changes", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <HelmetProvider>
          <MemoryRouter initialEntries={["/pdf-to-word"]}>
            <Suspense fallback={null}>
              <LocaleProvider>
                <PdfToWordPage />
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

    expect(runs).toHaveLength(1);
    // Defaults: page breaks off, images and tables on.
    expect(runs[0]).toMatchObject({ pageBreaks: false, images: true, tables: true });
    await act(async () => button(host, "Cancel")!.click());
    expect(runs[0].signal!.aborted).toBe(true);
    expect(host.textContent).toContain("Conversion cancelled.");
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    await act(async () => button(host, "Convert")!.click());
    await until(() => host.querySelector('[data-testid="word-result"]') !== null);
    expect(runs).toHaveLength(2);
    expect(host.querySelector('[data-testid="word-stats"]')?.textContent).toBe("1 page, 12 paragraphs, 1 table, 2 images");
    expect(button(host, "Download .docx")).toBeDefined();
    expect(host.textContent).not.toContain("Conversion cancelled.");

    // Keep page breaks: the file is converted again with the option.
    const breaks = [...host.querySelectorAll<HTMLInputElement>('[data-testid="word-options"] input[type="checkbox"]')][0];
    expect(breaks.checked).toBe(false);
    await act(async () => breaks.click());
    await until(() => runs.length === 3 && host.querySelector('[data-testid="word-result"]') !== null);
    expect(runs[2]).toMatchObject({ pageBreaks: true, images: true, tables: true });

    act(() => root.unmount());
    host.remove();
  });
});
