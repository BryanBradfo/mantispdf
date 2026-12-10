import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { act, Suspense, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { LocaleProvider, loadLocale, localeFromPath } from "../../i18n";
import WorkflowTable, { type WorkflowRow } from "./WorkflowTable";
import AddStepMenu from "./AddStepMenu";

let root: Root;
let host: HTMLDivElement;

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render(node: ReactNode, path = "/workflows") {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Suspense fallback={null}>
          <LocaleProvider>{node}</LocaleProvider>
        </Suspense>
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await loadLocale(localeFromPath(path)).catch(() => {});
  });
}

const row = (key: string, name: string, steps: WorkflowRow["steps"]): WorkflowRow => ({ key, name, steps, current: false, onStart: () => undefined });

describe("WorkflowTable", () => {
  it.each(["/workflows", "/fr/workflows"])("%s: an empty column shows no word, and its labelled line is hidden on phones only", async (path) => {
    await render(<WorkflowTable presets={[row("p", "Print", ["nUp", "pageNumbers"])]} saved={[]} custom={row("c", "Custom", [])} />, path);
    expect(host.textContent).not.toMatch(/None|Aucune/);
    const cells = [...host.querySelectorAll('[data-testid="workflow-cell"]')];
    expect(cells).toHaveLength(3);
    const then = cells[1];
    expect(then.getAttribute("data-empty")).toBe("true");
    expect(then.querySelector('[data-testid="step-chip"]')).toBeNull();
    // Hidden below md, a block cell (alignment) from md.
    expect(then.className.split(/\s+/)).toEqual(expect.arrayContaining(["hidden", "md:block"]));
    expect(cells[0].className.split(/\s+/)).toContain("flex");
  });
});

describe("AddStepMenu", () => {
  it("closes when focus leaves it (Tab past the search field)", async () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    await render(<AddStepMenu current={[]} onAdd={() => undefined} />);
    const button = host.querySelector("button")!;
    await act(async () => button.click());
    const input = host.querySelector<HTMLInputElement>('[role="combobox"]')!;
    expect(document.activeElement).toBe(input);
    expect(host.querySelector('[data-testid="add-step-menu"]')).not.toBeNull();
    // Focus moving inside the menu keeps it open.
    await act(async () => button.focus());
    expect(host.querySelector('[data-testid="add-step-menu"]')).not.toBeNull();
    await act(async () => outside.focus());
    expect(host.querySelector('[data-testid="add-step-menu"]')).toBeNull();
    outside.remove();
  });
});
