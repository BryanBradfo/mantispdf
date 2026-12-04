import { describe, it, expect, beforeAll, vi } from "vitest";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { LocaleProvider } from "../i18n";
import type { XlsxOptions, XlsxResult } from "../lib/xlsx/convert";
import PdfToExcelPage from "./PdfToExcelPage";

vi.mock("../hooks/usePdfWorker", () => ({
  usePdfWorker: () => ({ ready: true, initProblem: null, pageSizes: async () => [[612, 792]] }),
}));
vi.mock("../lib/pdf", () => ({
  pdfjs: {
    OPS: {},
    getDocument: () => ({ promise: Promise.resolve({ numPages: 1, destroy: async () => undefined }) }),
  },
}));

const RESULT: XlsxResult = {
  bytes: new Uint8Array([80, 75]),
  csv: [{ name: "Page 1, table 1", text: "a,b\r\n" }],
  pages: 2,
  tables: 1,
  rows: 23,
  sheets: 1,
  preview: { rows: [["Date", "Amount"], ["03/01/2026", "8,40"]], total: 23, header: true },
  empty: false,
  noTables: false,
};
const NO_TABLE: XlsxResult = { ...RESULT, bytes: new Uint8Array(0), csv: [], tables: 0, rows: 0, sheets: 0, preview: null, noTables: true };

/** Runs started by the page: the first hangs until aborted, the second finds no table, the next ones finish. */
const runs: XlsxOptions[] = [];
vi.mock("../lib/xlsx/convert", () => ({
  pdfToXlsx: (_doc: unknown, opts: XlsxOptions) => {
    runs.push(opts);
    if (runs.length === 2) return Promise.resolve(NO_TABLE);
    if (runs.length > 2) return Promise.resolve(RESULT);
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

describe("PdfToExcelPage", () => {
  it("cancels, converts again, offers to export all text when no table is found, and shows the first table", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <HelmetProvider>
          <MemoryRouter initialEntries={["/pdf-to-excel"]}>
            <Suspense fallback={null}>
              <LocaleProvider>
                <PdfToExcelPage />
              </LocaleProvider>
            </Suspense>
          </MemoryRouter>
        </HelmetProvider>,
      );
    });
    const file = new File([new Uint8Array([37, 80, 68, 70])], "statement.pdf", { type: "application/pdf" });
    const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, "files", { value: [file], configurable: true });
    await act(async () => picker.dispatchEvent(new Event("change", { bubbles: true })));
    await until(() => host.querySelector('[role="progressbar"]') !== null);

    expect(runs).toHaveLength(1);
    // Defaults: one sheet per table, no text outside tables, numbers and dates recognised, English labels.
    expect(runs[0]).toMatchObject({ layout: "table", includeText: false, numbers: true, locale: "en", title: "statement" });
    expect(runs[0].labels.table(3, 2)).toBe("Page 3, table 2");
    await act(async () => button(host, "Cancel")!.click());
    expect(runs[0].signal!.aborted).toBe(true);
    expect(host.textContent).toContain("Conversion cancelled.");

    await act(async () => button(host, "Convert")!.click());
    await until(() => host.querySelector('[data-testid="excel-no-tables"]') !== null);
    expect(host.querySelector('[data-testid="excel-no-tables"]')?.textContent).toContain("No table found in this PDF.");
    expect(button(host, "Download .xlsx")).toBeUndefined();

    // Export all text: converted again with the text outside tables.
    await act(async () => button(host, "Export all text")!.click());
    await until(() => host.querySelector('[data-testid="excel-result"]') !== null);
    expect(runs[2]).toMatchObject({ includeText: true, layout: "table" });
    const includeText = [...host.querySelectorAll<HTMLInputElement>('[data-testid="excel-options"] input[type="checkbox"]')][0];
    expect(includeText.checked).toBe(true);
    expect(host.querySelector('[data-testid="excel-stats"]')?.textContent).toBe("2 pages, 1 table, 23 rows");
    const cells = [...host.querySelectorAll('[data-testid="excel-preview"] th, [data-testid="excel-preview"] td')].map((c) => c.textContent);
    expect(cells).toEqual(["Date", "Amount", "03/01/2026", "8,40"]);
    expect(host.querySelector('[data-testid="excel-preview"] td:last-child')?.className).toContain("text-right");
    expect(host.textContent).toContain("First 2 rows of 23.");
    expect(button(host, "Download .xlsx")).toBeDefined();
    expect(button(host, "Download .csv")).toBeDefined();

    // Another layout: converted again.
    const perPage = [...host.querySelectorAll<HTMLInputElement>('[data-testid="excel-options"] input[type="radio"]')][1];
    await act(async () => perPage.click());
    await until(() => runs.length === 4 && host.querySelector('[data-testid="excel-result"]') !== null);
    expect(runs[3]).toMatchObject({ layout: "page", includeText: true, numbers: true });

    act(() => root.unmount());
    host.remove();
  });
});
