import { useSyncExternalStore } from "react";
import { Pin } from "lucide-react";
import { useT } from "../../i18n";
import { getServerToolPrefs, getToolPrefs, subscribeToolPrefs, togglePin } from "../../lib/toolPrefs";
import type { ToolId } from "../../lib/tools";
import { focusRing } from "../../styles/ui";

interface Props {
  tool: ToolId;
  /** The tool's name, for a label that says which tool (search rows); the tool page leaves it out. */
  toolName?: string;
  className?: string;
  /** Inside an inverted (ink) row: hairline and icon in paper. */
  onInk?: boolean;
  /** -1 in the search dialog rows (a mouse shortcut there; the tool page has the keyboard one). */
  tabIndex?: number;
}

/** A small square toggle that pins a tool to the home page (filled ink when pinned). */
export default function PinToggle({ tool, toolName, className = "", onInk = false, tabIndex }: Props) {
  const t = useT("search");
  const pinned = useSyncExternalStore(subscribeToolPrefs, getToolPrefs, getServerToolPrefs).pinned.includes(tool);
  const label = toolName ? t("pinNamed", { tool: toolName }) : t("pin");
  const hint = pinned ? (toolName ? t("unpinNamed", { tool: toolName }) : t("unpin")) : label;
  const idle = onInk ? "border-paper/40 text-paper hover:border-paper" : "border-line-strong text-ink-2 hover:border-ink hover:text-ink";
  const on = onInk ? "border-paper bg-paper text-ink" : "border-ink bg-ink text-paper";
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pinned}
      title={hint}
      data-testid="pin-toggle"
      tabIndex={tabIndex}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        togglePin(tool);
      }}
      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center border ${pinned ? on : idle} ${focusRing} ${className}`}
    >
      <Pin aria-hidden="true" strokeWidth={1.5} className="h-3.5 w-3.5" fill={pinned ? "currentColor" : "none"} />
    </button>
  );
}
