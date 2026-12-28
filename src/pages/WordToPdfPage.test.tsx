import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { LocaleProvider } from "../i18n";
import { ConversionError } from "../lib/office/client";
import type { WordReport } from "../lib/word/convert";
import WordToPdfPage from "./WordToPdfPage";

vi.mock("../components/common/PageImage", () => ({ default: ({ alt }: { alt: string }) => <img alt={alt} /> }));

type Options = { signal: AbortSignal; onProgress: (d: number, t: number) => void };
interface Run { options: Options; resolve: (r: { pdf: Uint8Array; report: WordReport }) => void; reject: (e: Error) => void }
const runs: Run[] = [];
vi.mock("../lib/word/client", () => ({
  convertWord: (_: Uint8Array, options: Options) => new Promise((resolve, reject) => runs.push({ options, resolve, reject })),
}));

const REPORT: WordReport = { pages: 2, ratios: [0.7, 1.4], pictures: 0, shapes: 0, fonts: [], missing: [], changes: false };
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
        <MemoryRouter initialEntries={["/word-to-pdf"]}>
          <Suspense fallback={null}>
            <LocaleProvider>
              <WordToPdfPage />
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

describe("WordToPdfPage", () => {
  it("shows both steps, cancels, converts again, and lists what was replaced or left out", async () => {
    await pick("report.docx");
    await until(() => runs.length === 1);
    expect(host.textContent).toContain("Opening the document");
    await act(async () => runs[0].options.onProgress(3, 0));
    expect(host.textContent).toContain("Laying out page 3");
    await act(async () => runs[0].options.onProgress(1, 4));
    expect(host.textContent).toContain("Drawing page 2 of 4");
    await click("Cancel");
    expect(runs[0].options.signal.aborted).toBe(true);
    await click("Convert");
    await until(() => runs.length === 2);
    await act(async () => runs[1].resolve({ pdf: new Uint8Array(2048), report: { ...REPORT, changes: true, pictures: 1, shapes: 2, fonts: ["Comic Sans MS"], missing: ["𓀀"] } }));
    const notes = host.querySelector('[data-testid="docx-notes"]')!.textContent!;
    for (const part of ["tracked changes", "Comic Sans MS", "𓀀", "1 picture", "2 items"]) expect(notes).toContain(part);
    expect(host.querySelector('[data-testid="docx-stats"]')!.textContent).toContain("2 pages");
    const pages = [...host.querySelectorAll('[data-testid="docx-preview"] img')];
    expect(pages.map((i) => i.getAttribute("alt"))).toEqual(["Page 1", "Page 2"]);
    expect(pages.map((i) => (i.parentElement as HTMLElement).style.aspectRatio)).toEqual(["0.7 / 1", "1.4 / 1"]);
  });

  it("explains an old .doc and refuses a file over the limit without reading it", async () => {
    await pick("old.doc");
    await until(() => runs.length === 1);
    await act(async () => runs[0].reject(new ConversionError("legacy")));
    expect(host.textContent).toContain("old.doc is an old .doc file");
    await pick("huge.docx", 201 * 1024 * 1024);
    expect(host.textContent).toContain("huge.docx is over 200 MB");
    expect(runs).toHaveLength(1);
  });
});
