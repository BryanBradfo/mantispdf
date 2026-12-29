import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, Suspense, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { LocaleProvider, loadLocale, localeFromPath } from "../../i18n";
import Header from "../layout/Header";
import ToolShell from "../../pages/ToolShell";
import { closeSearch } from "../../lib/searchDialog";
import { resetToolPrefsCache } from "../../lib/toolPrefs";

let root: Root;
let host: HTMLDivElement;

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  localStorage.clear();
  resetToolPrefsCache();
});

afterEach(() => {
  act(() => closeSearch());
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetToolPrefsCache();
});

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

async function renderAt(path: string, extra: React.ReactNode = null) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await loadLocale(localeFromPath(path)).catch(() => {});
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Suspense fallback={null}>
          <LocaleProvider>
            <Header />
            {extra}
            <Where />
          </LocaleProvider>
        </Suspense>
      </MemoryRouter>,
    );
  });
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][data-testid="search-dialog"]');
const input = () => dialog()!.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const options = () => [...dialog()!.querySelectorAll<HTMLElement>('[role="option"]')];
const where = () => host.querySelector('[data-testid="where"]')!.textContent;

function key(target: EventTarget, k: string, init: KeyboardEventInit = {}) {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(e);
  });
  return e;
}

async function type(text: string) {
  const el = input();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const activeOption = () => document.getElementById(input().getAttribute("aria-activedescendant")!);

describe("search dialog", () => {
  it("Ctrl+K opens it with combobox and listbox ARIA; Esc closes and gives focus back", async () => {
    await renderAt("/merge");
    const opener = host.querySelector<HTMLButtonElement>('[data-testid="header-search"]')!;
    opener.focus();
    expect(dialog()).toBeNull();
    const e = key(window, "k", { ctrlKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(dialog()).not.toBeNull();
    expect(dialog()!.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(input());
    const list = document.getElementById(input().getAttribute("aria-controls")!)!;
    expect(list.getAttribute("role")).toBe("listbox");
    expect(input().getAttribute("aria-expanded")).toBe("true");
    // Empty query: all 35 tools, the first one active.
    expect(options()).toHaveLength(35);
    expect(activeOption()).toBe(options()[0]);
    expect(options()[0].getAttribute("aria-selected")).toBe("true");

    key(input(), "Escape");
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("the SEARCH button opens it; outside a Mac, Cmd (Meta)+K does not", async () => {
    await renderAt("/");
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="header-search"]')!.click());
    expect(dialog()).not.toBeNull();
    key(input(), "Escape");
    key(window, "k", { metaKey: true });
    expect(dialog()).toBeNull();
  });

  it("on a Mac, Cmd+K opens it and Ctrl+K is left to the text field (delete to end of line)", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await renderAt("/");
    const e = key(window, "k", { ctrlKey: true });
    expect(e.defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
    key(window, "k", { metaKey: true });
    expect(dialog()).not.toBeNull();
    vi.restoreAllMocks();
  });

  it("locks the page scroll while open", async () => {
    await renderAt("/");
    document.documentElement.style.overflow = "";
    key(window, "k", { ctrlKey: true });
    expect(document.documentElement.style.overflow).toBe("hidden");
    key(input(), "Escape");
    expect(document.documentElement.style.overflow).toBe("");
  });

  it("gives focus to the header SEARCH button when the opener is gone", async () => {
    let hide: () => void = () => {};
    function Opener() {
      const [shown, setShown] = useState(true);
      hide = () => setShown(false);
      return shown ? <button data-testid="gone">x</button> : null;
    }
    await renderAt("/", <Opener />);
    host.querySelector<HTMLButtonElement>('[data-testid="gone"]')!.focus();
    key(window, "k", { ctrlKey: true });
    act(() => hide());
    key(input(), "Escape");
    expect(document.activeElement?.getAttribute("data-testid")).toMatch(/^header-search/);
  });

  it("keeps the listbox to options: the pin buttons sit beside it, one per row", async () => {
    await renderAt("/");
    key(window, "k", { ctrlKey: true });
    const list = document.getElementById(input().getAttribute("aria-controls")!)!;
    expect(list.querySelectorAll("button, a, input, [tabindex]")).toHaveLength(0);
    for (const o of options()) expect(o.querySelector("button")).toBeNull();
    expect(dialog()!.querySelectorAll('[data-testid="search-pins"] [data-testid="pin-toggle"]')).toHaveLength(options().length);
  });

  it('"/" opens it, but not while typing in a field', async () => {
    await renderAt("/", <input data-testid="field" />);
    const field = host.querySelector<HTMLInputElement>('[data-testid="field"]')!;
    field.focus();
    key(field, "/");
    expect(dialog()).toBeNull();
    field.blur();
    key(document.body, "/");
    expect(dialog()).not.toBeNull();
  });

  it("arrows move, Enter opens the tool and closes", async () => {
    await renderAt("/");
    key(window, "k", { ctrlKey: true });
    await type("pdf to");
    const first = activeOption();
    key(input(), "ArrowDown");
    expect(activeOption()).not.toBe(first);
    key(input(), "ArrowUp");
    expect(activeOption()).toBe(first);
    key(input(), "ArrowUp"); // wraps to the last
    expect(activeOption()).toBe(options()[options().length - 1]);
    await type("editable docx");
    expect(options()).toHaveLength(1);
    key(input(), "Enter");
    expect(where()).toBe("/pdf-to-word");
    expect(dialog()).toBeNull();
  });

  it('FR: "caviar" finds Caviarder, Enter opens /fr/redact', async () => {
    await renderAt("/fr");
    key(window, "k", { ctrlKey: true });
    await type("caviar");
    expect(activeOption()!.textContent).toContain("Caviarder");
    key(input(), "Enter");
    expect(where()).toBe("/fr/redact");
  });

  it("shows a no-match state", async () => {
    await renderAt("/");
    key(window, "k", { ctrlKey: true });
    await type("qqqqxz");
    expect(options()).toHaveLength(0);
    expect(dialog()!.textContent).toContain("No tool matches");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("keeps Tab inside the dialog", async () => {
    await renderAt("/");
    key(window, "k", { ctrlKey: true });
    const close = dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
    key(input(), "Tab");
    expect(document.activeElement).toBe(close);
    key(close, "Tab");
    expect(document.activeElement).toBe(input());
    key(input(), "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(close);
  });

  it("an empty query lists Pinned, then Recent, then all tools; a click opens", async () => {
    localStorage.setItem("mantis:pinned", JSON.stringify(["sign"]));
    localStorage.setItem("mantis:recent", JSON.stringify(["merge", "ocr"]));
    resetToolPrefsCache();
    await renderAt("/");
    key(window, "k", { ctrlKey: true });
    const groups = [...dialog()!.querySelectorAll('[role="group"]')].map((g) => document.getElementById(g.getAttribute("aria-labelledby")!)!.textContent);
    expect(groups).toEqual(["Pinned", "Recent", "All tools"]);
    expect(options().slice(0, 3).map((o) => o.textContent)).toEqual([
      expect.stringContaining("Sign PDF"),
      expect.stringContaining("Merge PDF"),
      expect.stringContaining("OCR PDF"),
    ]);
    act(() => options()[1].click());
    expect(where()).toBe("/merge");
  });

  it("a row's pin button pins without opening the tool", async () => {
    await renderAt("/");
    key(window, "k", { ctrlKey: true });
    await type("compress");
    const pins = () => dialog()!.querySelectorAll<HTMLButtonElement>('[data-testid="search-pins"] [data-testid="pin-toggle"]');
    const pin = pins()[0];
    expect(pin.getAttribute("aria-label")).toBe("Pin Compress PDF to home");
    expect(pin.getAttribute("aria-pressed")).toBe("false");
    expect(pin.tabIndex).toBe(-1);
    act(() => pin.click());
    expect(where()).toBe("/");
    expect(JSON.parse(localStorage.getItem("mantis:pinned")!)).toEqual(["compress"]);
    expect(pins()[0].getAttribute("aria-pressed")).toBe("true");
  });
});

describe("tool page pin toggle and recents", () => {
  const shell = <ToolShell tool="sign" title="t" description="d" path="/sign" heading="Sign" intro="i">{null}</ToolShell>;

  it("a pressed toggle next to the eyebrow pins and unpins", async () => {
    await renderAt("/sign", shell);
    const pin = host.querySelector<HTMLButtonElement>('[data-testid="pin-toggle"]')!;
    expect(pin.getAttribute("aria-label")).toBe("Pin to home");
    expect(pin.getAttribute("aria-pressed")).toBe("false");
    act(() => pin.click());
    expect(pin.getAttribute("aria-pressed")).toBe("true");
    expect(pin.getAttribute("title")).toBe("Unpin");
    expect(JSON.parse(localStorage.getItem("mantis:pinned")!)).toEqual(["sign"]);
    act(() => pin.click());
    expect(JSON.parse(localStorage.getItem("mantis:pinned")!)).toEqual([]);
  });

  it("opening a tool page records it as recent (its id only)", async () => {
    await renderAt("/sign", shell);
    expect(localStorage.getItem("mantis:recent")).toBe('["sign"]');
  });
});
