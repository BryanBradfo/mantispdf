import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { ChevronDown, Menu, Moon, Search, Sun, X } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { Link, useT } from "../../i18n";
import { MantisHead } from "../brand/MantisHead";
import { GithubMark } from "../brand/GithubMark";
import LanguageSwitcher from "./LanguageSwitcher";
import ToolsMenu from "./ToolsMenu";
import { useTheme } from "../../hooks/useTheme";
import { focusRing } from "../../styles/ui";
import SearchDialog from "../search/SearchDialog";
import { isMacLike, isSearchOpen, isSearchShortcut, openSearch, closeSearch } from "../../lib/searchDialog";

const GITHUB_URL = "https://github.com/BryanBradfo/mantispdf";

/** Small uppercase, widely tracked header text (Oswald). */
const navText = "font-display text-[13px] font-normal uppercase tracking-[0.14em]";
/** The boxed DOWNLOAD button (Hermes' "INSTALL HERMES"): a square hairline box that fills with ink on hover. */
const boxedButton = `inline-flex h-9 items-center border border-line-strong px-4 text-ink hover:border-ink hover:bg-ink hover:text-paper ${navText} ${focusRing}`;

export default function Header() {
  const t = useT("common");
  const [dark, setDark] = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();
  // Inside the desktop app there is nothing to download.
  const onDesktop = isTauri();
  const menuId = useId();
  const headerRef = useRef<HTMLElement>(null);
  /** The button that opened the menu (TOOLS on desktop, MENU on phones): focus goes back to it on Escape. */
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // A followed link closes the menu.
  useEffect(() => setMenuOpen(false), [pathname]);

  const closeMenu = useCallback((returnFocus: boolean) => {
    setMenuOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }, []);

  // Escape closes and returns focus to the trigger; a click outside the header closes.
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu(true);
    };
    const onPointer = (e: PointerEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) closeMenu(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [menuOpen, closeMenu]);

  // Ctrl+K / Cmd+K anywhere, or "/" outside text fields, opens the tool search (again: closes it).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isSearchShortcut(e)) return;
      if (e.key === "/" && isSearchOpen()) return;
      e.preventDefault();
      if (isSearchOpen()) closeSearch();
      else {
        setMenuOpen(false);
        openSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMacLike()), []);
  const shortcut = mac ? t("searchShortcutMac") : t("searchShortcutCtrl");

  const search = (withText: boolean) => (
    <button
      type="button"
      onClick={() => {
        setMenuOpen(false);
        openSearch();
      }}
      aria-haspopup="dialog"
      aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}
      aria-label={withText ? undefined : t("searchLabel")}
      data-testid={withText ? "header-search" : "header-search-icon"}
      className={withText ? `inline-flex items-center gap-2 py-1 text-ink-2 hover:text-ink ${navText} ${focusRing}` : `flex h-9 w-9 items-center justify-center text-ink-2 hover:text-ink ${focusRing}`}
    >
      <Search aria-hidden="true" strokeWidth={1.5} className={withText ? "h-3.5 w-3.5" : "h-[18px] w-[18px]"} />
      {withText && (
        <>
          {t("search")}
          <kbd aria-hidden="true" className="hidden border border-line px-1.5 py-0.5 font-mono text-[10px] uppercase leading-none tracking-[0.08em] text-ink-2 xl:inline">
            {shortcut}
          </kbd>
        </>
      )}
    </button>
  );

  const toggleMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    triggerRef.current = e.currentTarget;
    setMenuOpen((open) => !open);
  };

  const github = (
    <a
      href={GITHUB_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-2 py-1 text-ink-2 hover:text-ink ${navText} ${focusRing}`}
    >
      <GithubMark className="h-3.5 w-3.5" />
      {t("headerGithub")}
    </a>
  );

  const onWorkflows = /^\/(fr\/)?workflows\/?$/.test(pathname);
  const workflows = (className: string) => (
    <Link
      to="/workflows"
      // Already on /workflows the route does not change: close the menu here.
      onClick={() => setMenuOpen(false)}
      data-testid="header-workflows"
      aria-current={onWorkflows ? "page" : undefined}
      className={`${className} items-center py-1 ${navText} ${onWorkflows ? "text-ink" : "text-ink-2 hover:text-ink"} ${focusRing}`}
    >
      {t("headerWorkflows")}
    </Link>
  );

  const download = onDesktop ? null : (
    <Link to="/download" data-testid="header-download" className={boxedButton}>
      {t("headerDownload")}
    </Link>
  );

  return (
    <header
      ref={headerRef}
      // Focus leaving the header and its panel (Tab past the last tool) closes the menu. A null
      // relatedTarget (a click on plain text inside the panel) is ignored; outside clicks close via pointerdown.
      onBlur={(e) => {
        const next = e.relatedTarget;
        if (menuOpen && next instanceof Node && !e.currentTarget.contains(next)) setMenuOpen(false);
      }}
      className="relative z-40 bg-paper"
    >
      <div className="mx-auto grid h-16 max-w-[1440px] grid-cols-[1fr_auto] items-center gap-4 px-4 sm:grid-cols-[1fr_auto_1fr] sm:px-8 lg:px-12">
        <div className="hidden items-center gap-6 sm:flex">
          <button
            type="button"
            onClick={toggleMenu}
            aria-expanded={menuOpen}
            aria-controls={menuId}
            className={`inline-flex items-center gap-1.5 py-1 ${navText} ${menuOpen ? "text-ink" : "text-ink-2 hover:text-ink"} ${focusRing}`}
          >
            {t("headerTools")}
            <ChevronDown
              aria-hidden="true"
              strokeWidth={1.5}
              className={`h-3.5 w-3.5 transition-transform duration-150 ${menuOpen ? "rotate-180" : ""}`}
            />
          </button>
          {workflows("hidden md:inline-flex")}
        </div>

        <Link to="/" className={`flex items-center gap-2.5 justify-self-start text-ink sm:justify-self-center ${focusRing}`}>
          <MantisHead className="h-9 w-auto" />
          <span className="font-display text-[22px] font-light leading-none tracking-[-0.01em]">MantisPDF</span>
        </Link>

        <div className="flex items-center justify-end gap-1 sm:gap-6">
          <span className="hidden lg:inline-flex">{search(true)}</span>
          <span className="hidden sm:inline-flex lg:hidden">{search(false)}</span>
          <span className="hidden sm:inline-flex">{github}</span>
          <span className="hidden sm:flex">
            <LanguageSwitcher />
          </span>
          <button
            type="button"
            onClick={() => setDark(!dark)}
            aria-label={t("toggleDarkMode")}
            aria-pressed={dark}
            className={`flex h-9 w-9 items-center justify-center text-ink-2 hover:text-ink ${focusRing}`}
          >
            {dark ? (
              <Sun aria-hidden="true" strokeWidth={1.5} className="h-[18px] w-[18px]" />
            ) : (
              <Moon aria-hidden="true" strokeWidth={1.5} className="h-[18px] w-[18px]" />
            )}
          </button>
          <button
            type="button"
            onClick={toggleMenu}
            aria-expanded={menuOpen}
            aria-controls={menuId}
            aria-label={t("headerMenu")}
            className={`flex h-9 w-9 items-center justify-center text-ink sm:hidden ${focusRing}`}
          >
            {menuOpen ? (
              <X aria-hidden="true" strokeWidth={1.5} className="h-5 w-5" />
            ) : (
              <Menu aria-hidden="true" strokeWidth={1.5} className="h-5 w-5" />
            )}
          </button>
          {download && <span className="hidden lg:inline-flex">{download}</span>}
        </div>
      </div>

      {menuOpen && (
        <ToolsMenu
          id={menuId}
          onNavigate={() => closeMenu(false)}
          extrasUntil={download ? "lg" : "md"}
          mobileExtras={
            <>
              <span className="flex flex-wrap items-center gap-x-6 gap-y-3 md:hidden">
                {workflows("inline-flex")}
                <span className="contents sm:hidden">{search(true)}</span>
                <span className="contents sm:hidden">
                  <LanguageSwitcher />
                  {github}
                </span>
              </span>
              {download && <span className="ml-auto flex">{download}</span>}
            </>
          }
        />
      )}
      <SearchDialog />
    </header>
  );
}
