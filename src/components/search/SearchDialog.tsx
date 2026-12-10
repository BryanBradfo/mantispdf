import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import { loadLocale, useDictionary, useLocale, useLocaleNavigate, useT } from "../../i18n";
import { en } from "../../i18n/locales/en";
import type { Dictionary } from "../../i18n/types";
import type { EnDictionary } from "../../i18n/locales/en";
import PixelIcon from "../brand/PixelIcon";
import PinToggle from "../common/PinToggle";
import { closeSearch, isSearchOpen, subscribeSearch } from "../../lib/searchDialog";
import { searchTools, type SearchEntry } from "../../lib/toolSearch";
import { getServerToolPrefs, getToolPrefs, subscribeToolPrefs } from "../../lib/toolPrefs";
import { TOOLS, toolById, type ToolId } from "../../lib/tools";
import { PAGE_ICONS } from "../../lib/pixelIcons";
import { PRESET_IDS, presetStepIds, type PresetId } from "../../lib/workflows/catalog";
import { focusRing } from "../../styles/ui";

type AppDictionary = Dictionary<EnDictionary>;

type GroupId = "pinned" | "recent" | "all" | "results" | "workflows";

/** A workflows entry: the page itself, or one ready-made workflow (opened on the page). */
type WorkflowTarget = "page" | PresetId;

type Row = { key: string; kind: "tool"; tool: ToolId } | { key: string; kind: "workflow"; target: WorkflowTarget };

interface Group {
  id: GroupId;
  rows: Row[];
}

/** The other language's dictionary, so a search also matches it (French loads on first open, English is bundled). */
function useOtherDictionary(): AppDictionary | null {
  const locale = useLocale();
  const [other, setOther] = useState<AppDictionary | null>(locale === "en" ? null : en);
  useEffect(() => {
    if (locale !== "en") {
      setOther(en);
      return;
    }
    let live = true;
    loadLocale("fr").then(
      (dict) => live && setOther(dict),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [locale]);
  return other;
}

function entriesFor(dicts: AppDictionary[]): SearchEntry[] {
  return TOOLS.map(({ id }) => ({
    id,
    titles: dicts.map((d) => d.home[`${id}.title`]),
    keywords: dicts.map((d) => d.search[`kw.${id}`]),
  }));
}

/** The Workflows page and each ready-made workflow (matched on its name, its steps and the workflow words). */
function workflowEntriesFor(dicts: AppDictionary[]): SearchEntry<WorkflowTarget>[] {
  return [
    { id: "page" as const, titles: dicts.map((d) => d.workflows.heading), keywords: dicts.map((d) => d.search["kw.workflows"]) },
    ...PRESET_IDS.map((id) => ({
      id,
      titles: dicts.map((d) => d.workflows[`preset.${id}`]),
      keywords: dicts.map((d) => `${d.search["kw.workflows"]} ${presetStepIds(id).map((s) => d.workflows[`step.${s}`]).join(" ")}`),
    })),
  ];
}

/** Fixed row heights, shared by the option and pin columns so they line up. */
const OPTION_ROW = "flex h-11 items-center";
const GROUP_ROW = "flex h-8 items-end pb-1.5";

/** The header's visible SEARCH control (text or icon, depending on the width). */
function headerSearchButton(): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>('[data-testid="header-search"], [data-testid="header-search-icon"]')];
  return all.find((el) => el.getClientRects().length > 0) ?? all[0] ?? null;
}

/** The dialog body, mounted while open: an input (combobox) over a listbox of tools. */
function SearchPanel() {
  const t = useT("search");
  const th = useT("home");
  const tw = useT("workflows");
  const dict = useDictionary();
  const other = useOtherDictionary();
  const navigate = useLocaleNavigate();
  const prefs = useSyncExternalStore(subscribeToolPrefs, getToolPrefs, getServerToolPrefs);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const base = useId();
  const listId = `${base}-list`;

  const entries = useMemo(() => entriesFor(other ? [dict, other] : [dict]), [dict, other]);
  const workflowEntries = useMemo(() => workflowEntriesFor(other ? [dict, other] : [dict]), [dict, other]);

  const groups = useMemo<Group[]>(() => {
    const rows = (group: GroupId, ids: readonly ToolId[]): Row[] => ids.map((tool) => ({ key: `${group}-${tool}`, kind: "tool", tool }));
    const workflowRows = (targets: readonly WorkflowTarget[]): Row[] => targets.map((target) => ({ key: `workflows-${target}`, kind: "workflow", target }));
    if (query.trim()) {
      return [
        { id: "results" as const, rows: rows("results", searchTools(entries, query)) },
        { id: "workflows" as const, rows: workflowRows(searchTools(workflowEntries, query)) },
      ].filter((g) => g.rows.length > 0 || g.id === "results");
    }
    return [
      { id: "pinned" as const, rows: rows("pinned", prefs.pinned) },
      { id: "recent" as const, rows: rows("recent", prefs.recent) },
      { id: "all" as const, rows: rows("all", TOOLS.map((tool) => tool.id)) },
    ].filter((g) => g.rows.length > 0);
  }, [query, entries, workflowEntries, prefs]);

  const flat = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const current = flat[Math.min(active, flat.length - 1)];
  const optionId = (row: Row) => `${base}-${row.key}`;

  // A new query starts at the best match.
  useEffect(() => setActive(0), [query]);
  // Keep the active row in view while moving with the arrows.
  useEffect(() => {
    if (current) document.getElementById(optionId(current))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.key]);

  // A modal: focus moves to the input on open and back to the opener on close (or, when the opener is
  // gone, to the header's SEARCH button); the page behind does not scroll meanwhile.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    const html = document.documentElement;
    const overflow = html.style.overflow;
    html.style.overflow = "hidden";
    return () => {
      html.style.overflow = overflow;
      (opener?.isConnected ? opener : headerSearchButton())?.focus();
    };
  }, []);

  const hover = (row: Row) => {
    const i = flat.findIndex((r) => r.key === row.key);
    if (i !== active) setActive(i);
  };

  const open = (row: Row) => {
    closeSearch();
    if (row.kind === "tool") navigate(toolById(row.tool).href);
    else navigate(row.target === "page" ? "/workflows" : `/workflows?preset=${row.target}`);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeSearch();
      return;
    }
    if (e.key === "Tab") {
      // Focus stays inside: the input and the close button.
      const items = [...(panelRef.current?.querySelectorAll<HTMLElement>("input, button:not([tabindex='-1'])") ?? [])];
      if (items.length === 0) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      items[(i + (e.shiftKey ? items.length - 1 : 1)) % items.length]?.focus();
      return;
    }
    if (e.target !== inputRef.current || flat.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => (Math.min(a, flat.length - 1) + step + flat.length) % flat.length);
    } else if (e.key === "PageDown" || e.key === "PageUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, Math.min(flat.length - 1, a + (e.key === "PageDown" ? 8 : -8))));
    } else if (e.key === "Enter" && current) {
      e.preventDefault();
      open(current);
    }
  };

  const matches = query.trim() ? flat.length : null;
  const toolMatches = groups.find((g) => g.id === "results")?.rows.length ?? 0;
  const groupLabel = (id: GroupId) =>
    id === "pinned" ? t("pinned") : id === "recent" ? t("recent") : id === "all" ? t("all") : id === "workflows" ? t("workflows") : t("results", { count: toolMatches });

  return (
    <div className="fixed inset-0 z-[90] flex items-start justify-center px-4 pt-[10vh] sm:pt-[14vh]">
      <div aria-hidden="true" data-testid="search-scrim" className="absolute inset-0 bg-ink/50 dark:bg-ink/25" onClick={closeSearch} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("dialogLabel")}
        data-testid="search-dialog"
        onKeyDown={onKeyDown}
        className="relative flex max-h-[80vh] w-full max-w-xl flex-col border border-line-strong bg-paper text-ink"
      >
        <div className="flex items-center gap-3 border-b border-line pl-4 pr-2">
          <Search aria-hidden="true" strokeWidth={1.5} className="h-4 w-4 shrink-0 text-ink-2" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={current ? optionId(current) : undefined}
            aria-label={t("dialogLabel")}
            placeholder={t("placeholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            autoComplete="off"
            className="h-14 min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-ink-3 focus:outline-none"
          />
          <button
            type="button"
            onClick={closeSearch}
            aria-label={t("close")}
            title={t("close")}
            className={`flex h-9 w-9 shrink-0 items-center justify-center text-ink-2 hover:text-ink ${focusRing}`}
          >
            <X aria-hidden="true" strokeWidth={1.5} className="h-5 w-5" />
          </button>
        </div>

        {/* Two aligned columns in one scroller: the listbox (options only, as ARIA requires) and, beside
            it, each row's pin button. Rows and group labels have fixed heights so the columns line up. */}
        <div ref={listRef} className="max-h-[26rem] overflow-y-auto overscroll-contain py-2">
          <div className="flex">
            <div id={listId} role="listbox" aria-label={t("dialogLabel")} className="min-w-0 flex-1">
              {groups.map((group) => (
                <div key={group.id} role="group" aria-labelledby={`${base}-${group.id}`}>
                  <div id={`${base}-${group.id}`} role="presentation" className={`${GROUP_ROW} pl-4 font-mono text-[11px] uppercase tracking-[0.08em] text-ink-2`}>
                    {groupLabel(group.id)}
                  </div>
                  {group.rows.map((row) => {
                    const pixel = row.kind === "tool" ? toolById(row.tool).pixel : PAGE_ICONS.workflows;
                    const title = row.kind === "tool" ? th(`${row.tool}.title`) : row.target === "page" ? tw("heading") : tw(`preset.${row.target}`);
                    const side = row.kind === "tool" ? th(`sections.${toolById(row.tool).section}`) : t("workflowLabel");
                    const selected = current?.key === row.key;
                    return (
                      <div
                        key={row.key}
                        id={optionId(row)}
                        role="option"
                        aria-selected={selected}
                        data-testid="search-option"
                        onMouseMove={() => hover(row)}
                        // Keep focus in the input: the click opens the tool.
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => open(row)}
                        className={`${OPTION_ROW} cursor-pointer gap-3 pl-4 pr-2 ${selected ? "bg-ink text-paper" : "text-ink"}`}
                      >
                        <PixelIcon icon={pixel} className="h-4 w-4 shrink-0" />
                        <span className="min-w-0 flex-1 truncate text-sm">{title}</span>
                        <span className={`hidden shrink-0 font-mono text-[11px] uppercase tracking-[0.08em] sm:inline ${selected ? "text-paper" : "text-ink-2"}`}>
                          {side}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className="shrink-0" data-testid="search-pins">
              {groups.map((group) => (
                <div key={group.id}>
                  <div aria-hidden="true" className={GROUP_ROW} />
                  {group.rows.map((row) => {
                    const selected = current?.key === row.key;
                    return (
                      <div
                        key={row.key}
                        onMouseMove={() => hover(row)}
                        onMouseDown={(e) => e.preventDefault()}
                        className={`${OPTION_ROW} pr-4 ${selected ? "bg-ink" : ""}`}
                      >
                        {row.kind === "tool" ? (
                          <PinToggle tool={row.tool} toolName={th(`${row.tool}.title`)} onInk={selected} tabIndex={-1} />
                        ) : (
                          // Workflows are not pinned: an empty cell keeps the columns aligned.
                          <span aria-hidden="true" className="block h-9 w-9" />
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          {matches === 0 && (
            <p data-testid="search-empty" className="px-4 py-6 text-sm text-ink-2">
              {t("noMatch", { query: query.trim() })}
            </p>
          )}
        </div>

        <p className="hidden border-t border-line px-4 py-2.5 font-mono text-[11px] uppercase tracking-[0.08em] text-ink-2 sm:block">{t("keys")}</p>
        <p role="status" className="sr-only">
          {matches === null ? "" : matches === 0 ? t("noMatch", { query: query.trim() }) : t("results", { count: matches })}
        </p>
      </div>
    </div>
  );
}

/** The one Ctrl+K tool search; mounted by the header, opened with `openSearch()` or the shortcut. */
export default function SearchDialog() {
  const open = useSyncExternalStore(subscribeSearch, isSearchOpen, () => false);
  // On <body>: above the header and page stacking contexts.
  return open ? createPortal(<SearchPanel />, document.body) : null;
}
