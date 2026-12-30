import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { LocaleProvider } from "../i18n";
import { ConversionError } from "../lib/office/client";
import type { ExcelOptions, ExcelReport } from "../lib/excel/convert";
import ExcelToPdfPage from "./ExcelToPdfPage";

vi.mock("../components/common/PageImage", () => ({ default: ({ alt }: { alt: string }) => <img alt={alt} /> }));

type Options = { signal: AbortSignal; onProgress: (d: number, t: number) => void };
interface Run { excel: ExcelOptions; options: Options; resolve: (r: { pdf: Uint8Array; report: ExcelReport }) => void; reject: (e: Error) => void }
const runs: Run[] = [];
vi.mock("../lib/excel/client", () => ({
  convertExcel: (_: Uint8Array, excel: ExcelOptions, options: Options) => new Promise((resolve, reject) => runs.push({ excel, options, resolve, reject })),
}));

const REPORT: ExcelReport = { pages: 2, ratios: [0.7, 1.4], sheets: 2, hidden: 0, shrunk: 0, split: 0, damaged: 0, uncalculated: 0, narrow: 0, rules: 0, pictures: 0, shapes: 0, fonts: [], missing: [] };
let host: HTMLElement;
let root: Root;
beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(async () => {
  runs.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <HelmetProvider>
        <MemoryRouter initialEntries={["/excel-to-pdf"]}>
          <Suspense fallback={null}>
            <LocaleProvider>
              <ExcelToPdfPage />
            </LocaleProvider>
          </Suspense>
        </MemoryRouter>
      </HelmetProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function until(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i++) await act(async () => new Promise((r) => setTimeout(r, 10)));
  expect(check()).toBe(true);
}
async function pick(name: string, size?: number) {
  const file = new File([new Uint8Array([80, 75])], name);
  if (size) Object.defineProperty(file, "size", { value: size });
  const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(picker, "files", { value: [file], configurable: true });
  await act(async () => picker.dispatchEvent(new Event("change", { bubbles: true })));
}
const click = (text: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!.click());

describe("ExcelToPdfPage", () => {
  it("shows both steps, cancels, converts again, and lists what was replaced or left out", async () => {
    await pick("report.xlsx");
    await until(() => runs.length === 1);
    expect(host.textContent).toContain("Opening the workbook");
    await act(async () => runs[0].options.onProgress(3, 0));
    expect(host.textContent).toContain("Laying out sheet 4");
    await act(async () => runs[0].options.onProgress(1, 4));
    expect(host.textContent).toContain("Drawing page 2 of 4");
    await click("Cancel");
    expect(runs[0].options.signal.aborted).toBe(true);
    await click("Convert");
    await until(() => runs.length === 2);
    await act(async () => runs[1].resolve({ pdf: new Uint8Array(2048), report: { ...REPORT, hidden: 1, uncalculated: 2, narrow: 1, pictures: 1, shapes: 2, fonts: ["Comic Sans MS"], missing: ["𓀀"] } }));
    const notes = host.querySelector('[data-testid="xlsx-notes"]')!.textContent!;
    for (const part of ["1 hidden sheet", "2 formulas have", "shows as ###", "Comic Sans MS", "𓀀", "1 picture", "2 items"]) expect(notes).toContain(part);
    expect(host.querySelector('[data-testid="xlsx-stats"]')!.textContent).toContain("2 pages");
    const pages = [...host.querySelectorAll('[data-testid="xlsx-preview"] img')];
    expect(pages.map((i) => i.getAttribute("alt"))).toEqual(["Page 1", "Page 2"]);
    expect(pages.map((i) => (i.parentElement as HTMLElement).style.aspectRatio)).toEqual(["0.7 / 1", "1.4 / 1"]);
  });

  it("fits wide sheets to the page, or converts again at the actual size, and back", async () => {
    await pick("wide.xlsx");
    await until(() => runs.length === 1);
    expect(runs[0].excel).toMatchObject({ together: true, name: "wide.xlsx" });
    await act(async () => runs[0].resolve({ pdf: new Uint8Array(9), report: { ...REPORT, shrunk: 1 } }));
    await click("Keep the actual size");
    await until(() => runs.length === 2);
    expect(runs[1].excel.together).toBe(false);
    await act(async () => runs[1].resolve({ pdf: new Uint8Array(9), report: { ...REPORT, split: 1 } }));
    expect(host.textContent).toContain("The columns of 1 sheet go on over several pages.");
    await click("Fit to the page width");
    await until(() => runs.length === 3);
    expect(runs[2].excel.together).toBe(true);
  });

  it("explains an old .xls and refuses a file over the limit without reading it", async () => {
    await pick("old.xls");
    await until(() => runs.length === 1);
    await act(async () => runs[0].reject(new ConversionError("legacy")));
    expect(host.textContent).toContain("old.xls is an old .xls file");
    await pick("huge.xlsx", 101 * 1024 * 1024);
    expect(host.textContent).toContain("huge.xlsx is over 100 MB");
    expect(runs).toHaveLength(1);
  });
});
