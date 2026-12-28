import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { LocaleProvider } from "../i18n";
import { PptxConversionError } from "../lib/pptx/client";
import type { PptxReport } from "../lib/pptx/convert";
import PowerpointToPdfPage from "./PowerpointToPdfPage";

vi.mock("../components/common/PageImage", () => ({ default: ({ alt }: { alt: string }) => <img alt={alt} /> }));

type Options = { includeHidden: boolean; signal: AbortSignal; onProgress: (d: number, t: number) => void };
interface Run { options: Options; resolve: (r: { pdf: Uint8Array; report: PptxReport }) => void; reject: (e: Error) => void }
const runs: Run[] = [];
vi.mock("../lib/pptx/client", async (original) => ({
  ...(await original<typeof import("../lib/pptx/client")>()),
  convertPptx: (_: Uint8Array, options: Options) => new Promise((resolve, reject) => runs.push({ options, resolve, reject })),
}));

const REPORT: PptxReport = { slides: 2, ratio: 16 / 9, hidden: 0, unreadable: 0, pictures: 0, shapes: 0, fonts: [], missing: [] };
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
        <MemoryRouter initialEntries={["/powerpoint-to-pdf"]}>
          <Suspense fallback={null}>
            <LocaleProvider>
              <PowerpointToPdfPage />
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

describe("PowerpointToPdfPage", () => {
  it("shows progress, cancels, converts again, and lists what was replaced or left out", async () => {
    await pick("review.pptx");
    await until(() => runs.length === 1);
    await act(async () => runs[0].options.onProgress(1, 4));
    expect(host.textContent).toContain("Converting slide 2 of 4");
    expect(host.querySelector('[role="progressbar"]')!.getAttribute("aria-valuenow")).toBe("1");
    await click("Cancel");
    expect(runs[0].options.signal.aborted).toBe(true);
    expect(host.textContent).toContain("Conversion cancelled.");

    await click("Convert");
    await until(() => runs.length === 2);
    await act(async () => runs[1].resolve({ pdf: new Uint8Array(2048), report: { ...REPORT, hidden: 1, pictures: 2, shapes: 1, fonts: ["Comic Sans MS"], missing: ["𓀀"] } }));
    const notes = host.querySelector('[data-testid="pptx-notes"]')!.textContent!;
    for (const part of ["1 hidden slide", "Comic Sans MS", "𓀀", "2 pictures", "1 item"]) expect(notes).toContain(part);
    expect(host.querySelectorAll('[data-testid="pptx-preview"] img')).toHaveLength(2);

    await click("Add it");
    await until(() => runs.length === 3);
    expect(runs.map((r) => r.options.includeHidden)).toEqual([false, false, true]);
  });

  it("explains an old .ppt and a deck with only hidden slides, which it can convert", async () => {
    await pick("old.ppt");
    await until(() => runs.length === 1);
    await act(async () => runs[0].reject(new PptxConversionError("legacy")));
    expect(host.textContent).toContain("old.ppt is an old .ppt file");
    await pick("hidden.pptx");
    await until(() => runs.length === 2);
    expect(host.textContent).not.toContain("old .ppt file.");
    await act(async () => runs[1].reject(new PptxConversionError("onlyHidden")));
    await click("Convert hidden slides");
    await until(() => runs.length === 3);
    expect(runs[2].options.includeHidden).toBe(true);
  });

  it("refuses a file over the limit without reading it", async () => {
    await pick("huge.pptx", 201 * 1024 * 1024);
    expect(host.textContent).toContain("huge.pptx is over 200 MB");
    expect(runs).toHaveLength(0);
  });
});
