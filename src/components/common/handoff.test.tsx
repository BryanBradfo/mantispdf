import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, StrictMode, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { LocaleProvider } from "../../i18n";
import DropZone from "./DropZone";
import { ToolPageContext } from "./toolContext";
import { clearHandoff, hasHandoff, reportEngineFailure, setHandoff } from "../../lib/handoff";
import ToolShell from "../../pages/ToolShell";
import { filesFromClipboard } from "./pageDrop";

let root: Root | null = null;
let host: HTMLDivElement;

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  clearHandoff();
});

async function render(ui: ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter>
        <Suspense fallback={null}>
          <LocaleProvider>{ui}</LocaleProvider>
        </Suspense>
      </MemoryRouter>,
    );
  });
}

/** Lets the zone's deferred handoff (a 0 ms timer) run. */
const tick = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});

const pdf = (name: string) => new File(["%PDF-1.4"], name, { type: "application/pdf" });

describe("DropZone takes files handed over from the home page", () => {
  it("waits for the engine, then delivers them once, like a drop", async () => {
    const onFiles = vi.fn();
    const onFirstOnly = vi.fn();
    setHandoff("merge", [pdf("a.pdf"), pdf("b.pdf")]);
    let setReady: (r: boolean) => void = () => {};
    function Page() {
      const [ready, set] = useState(false);
      setReady = set;
      return (
        <ToolPageContext value={{ tool: "merge", onFirstOnly }}>
          <DropZone multiple onFiles={onFiles} error={null} engineReady={ready} />
        </ToolPageContext>
      );
    }
    await render(<Page />);
    expect(onFiles).not.toHaveBeenCalled();
    expect(hasHandoff("merge")).toBe(true);
    await tick();
    expect(onFiles).not.toHaveBeenCalled();
    await act(async () => setReady(true));
    await tick();
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles.mock.calls[0][0].map((f: File) => f.name)).toEqual(["a.pdf", "b.pdf"]);
    expect(onFirstOnly).not.toHaveBeenCalled();
    expect(hasHandoff("merge")).toBe(false);
  });

  it("a single-file zone keeps the first file and reports the others", async () => {
    const onFile = vi.fn();
    const onFirstOnly = vi.fn();
    setHandoff("compress", [pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf")]);
    await render(
      <ToolPageContext value={{ tool: "compress", onFirstOnly }}>
        <DropZone onFile={onFile} error={null} />
      </ToolPageContext>,
    );
    await tick();
    expect(onFile).toHaveBeenCalledTimes(1);
    expect(onFile.mock.calls[0][0].name).toBe("a.pdf");
    expect(onFirstOnly).toHaveBeenCalledWith("a.pdf", 2);
  });

  it("files for another tool stay where they are", async () => {
    const onFile = vi.fn();
    setHandoff("split", [pdf("a.pdf")]);
    await render(
      <ToolPageContext value={{ tool: "compress", onFirstOnly: () => {} }}>
        <DropZone onFile={onFile} error={null} />
      </ToolPageContext>,
    );
    await tick();
    expect(onFile).not.toHaveBeenCalled();
    expect(hasHandoff("split")).toBe(true);
  });

  it("Compare: slot 0 gets the first file, slot 1 the second", async () => {
    const a = vi.fn();
    const b = vi.fn();
    setHandoff("compare", [pdf("old.pdf"), pdf("new.pdf")]);
    await render(
      <ToolPageContext value={{ tool: "compare", onFirstOnly: () => {} }}>
        <DropZone onFile={a} error={null} handoffSlot={0} />
        <DropZone onFile={b} error={null} handoffSlot={1} />
      </ToolPageContext>,
    );
    await tick();
    expect(a.mock.calls[0][0].name).toBe("old.pdf");
    expect(b.mock.calls[0][0].name).toBe("new.pdf");
  });

  it("outside a tool page (the home zone) nothing is taken", async () => {
    const onFiles = vi.fn();
    setHandoff("merge", [pdf("a.pdf")]);
    await render(<DropZone multiple onFiles={onFiles} error={null} />);
    await tick();
    expect(onFiles).not.toHaveBeenCalled();
  });

  it("survives StrictMode: work started for the files is not cancelled by the simulated remount", async () => {
    const done = vi.fn();
    setHandoff("imagesToPdf", [new File(["x"], "a.png", { type: "image/png" })]);
    // Like Images to PDF: an async queue, cancelled when the page unmounts.
    function Page() {
      const generation = useRef(0);
      useEffect(() => () => {
        generation.current++;
      }, []);
      const onFiles = (files: File[]) => {
        const started = generation.current;
        setTimeout(() => {
          if (started === generation.current) done(files.map((f) => f.name));
        }, 0);
      };
      return (
        <ToolPageContext value={{ tool: "imagesToPdf", onFirstOnly: () => {} }}>
          <DropZone multiple onFiles={onFiles} error={null} kind="image" />
        </ToolPageContext>
      );
    }
    await render(
      <StrictMode>
        <Page />
      </StrictMode>,
    );
    await tick();
    await tick();
    expect(done).toHaveBeenCalledWith(["a.png"]);
    expect(hasHandoff("imagesToPdf")).toBe(false);
  });

  it("an engine that cannot start drops the claimed files and says so on the tool page", async () => {
    const onFile = vi.fn();
    setHandoff("compress", [pdf("a.pdf")]);
    await render(
      <ToolShell tool="compress" title="t" description="d" path="/compress" heading="Compress" intro="i">
        <DropZone onFile={onFile} error={null} engineReady={false} />
      </ToolShell>,
    );
    await tick();
    expect(hasHandoff("compress")).toBe(true);
    act(() => reportEngineFailure());
    expect(hasHandoff("compress")).toBe(false);
    expect(host.querySelector('[data-testid="handoff-note"]')!.textContent).toBe(
      "The files from the home page could not be opened, choose them again.",
    );
    expect(onFile).not.toHaveBeenCalled();
  });
});

describe("page drops before the engine is ready", () => {
  it("are taken from the browser at once and opened when the engine is ready", async () => {
    const onFiles = vi.fn();
    let setReady: (r: boolean) => void = () => {};
    function Page() {
      const [ready, set] = useState(false);
      setReady = set;
      return <DropZone multiple onFiles={onFiles} error={null} engineReady={ready} />;
    }
    await render(<Page />);
    const overlay = document.querySelector('[data-testid="page-drop-overlay"]');
    expect(overlay).not.toBeNull();
    const e = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], files: [pdf("a.pdf")] } });
    act(() => {
      document.body.dispatchEvent(e);
    });
    // Not left to the browser (it would open the PDF in place of the app).
    expect(e.defaultPrevented).toBe(true);
    expect(onFiles).not.toHaveBeenCalled();
    await act(async () => setReady(true));
    expect(onFiles.mock.calls[0][0].map((f: File) => f.name)).toEqual(["a.pdf"]);
  });
});

/** A paste event with `files` in its clipboard. */
function paste(target: EventTarget, files: File[]) {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", { value: { files, items: [] } });
  act(() => {
    target.dispatchEvent(e);
  });
  return e;
}

describe("paste", () => {
  it("files pasted on the page go to the drop zone; unnamed images get a name", async () => {
    const onFiles = vi.fn();
    await render(<DropZone multiple onFiles={onFiles} error={null} kind="image" />);
    const shot = new File(["png"], "image.png", { type: "image/png" });
    const e = paste(document.body, [shot]);
    expect(e.defaultPrevented).toBe(true);
    const got: File[] = onFiles.mock.calls[0][0];
    expect(got[0].name).toMatch(/^pasted-image-\d+\.png$/);
    expect(got[0].type).toBe("image/png");
  });

  it("is ignored while typing in a field, and when the clipboard has no files", async () => {
    const onFiles = vi.fn();
    await render(
      <>
        <input data-testid="field" />
        <DropZone multiple onFiles={onFiles} error={null} />
      </>,
    );
    const field = host.querySelector<HTMLInputElement>('[data-testid="field"]')!;
    field.focus();
    paste(field, [pdf("a.pdf")]);
    field.blur();
    paste(document.body, []);
    expect(onFiles).not.toHaveBeenCalled();
    paste(document.body, [pdf("a.pdf")]);
    expect(onFiles.mock.calls[0][0][0].name).toBe("a.pdf");
  });

  it("before the engine is ready, is held and opened once it is", async () => {
    const onFile = vi.fn();
    let setReady: (r: boolean) => void = () => {};
    function Page() {
      const [ready, set] = useState(false);
      setReady = set;
      return <DropZone onFile={onFile} error={null} engineReady={ready} />;
    }
    await render(<Page />);
    const e = paste(document.body, [pdf("a.pdf")]);
    expect(e.defaultPrevented).toBe(true);
    expect(onFile).not.toHaveBeenCalled();
    await act(async () => setReady(true));
    expect(onFile.mock.calls[0][0].name).toBe("a.pdf");
  });
});

describe("filesFromClipboard", () => {
  it("keeps real names and numbers the unnamed images", () => {
    const named = new File(["x"], "report.pdf", { type: "application/pdf" });
    const unnamed = new File(["x"], "", { type: "image/jpeg" });
    const out = filesFromClipboard({ files: [named, unnamed], items: [] } as unknown as DataTransfer);
    expect(out[0]).toBe(named);
    expect(out[1].name).toMatch(/^pasted-image-\d+\.jpg$/);
    expect(filesFromClipboard(null)).toEqual([]);
  });
});
