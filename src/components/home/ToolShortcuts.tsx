import { useSyncExternalStore } from "react";
import { CompactToolCell } from "./ToolCell";
import { useT } from "../../i18n";
import { getServerToolPrefs, getToolPrefs, subscribeToolPrefs } from "../../lib/toolPrefs";
import { toolById, type ToolId } from "../../lib/tools";

/** Cells per row. */
const MAX_CELLS = 6;

function Row({ id, label, tools }: { id: string; label: string; tools: readonly ToolId[] }) {
  const t = useT("home");
  if (tools.length === 0) return null;
  return (
    <section aria-labelledby={id} data-testid={id} className="py-4 lg:grid lg:grid-cols-12 lg:gap-8">
      <h2 id={id} className="mb-3 font-mono text-xs uppercase tracking-[0.08em] text-ink lg:col-span-3 lg:mb-0 lg:pt-4">
        {label}
      </h2>
      <ul className="grid grid-cols-1 pl-px pt-px sm:grid-cols-2 lg:col-span-9 xl:grid-cols-3">
        {tools.slice(0, MAX_CELLS).map((tool) => {
          const { href, pixel } = toolById(tool);
          return <CompactToolCell key={tool} href={href} icon={pixel} title={t(`${tool}.title`)} />;
        })}
      </ul>
    </section>
  );
}

/**
 * The home's PINNED and RECENT rows (tool ids from localStorage, never file data). Hidden when both
 * are empty; the server snapshot is empty, so prerendered HTML never carries them.
 */
export default function ToolShortcuts() {
  const t = useT("search");
  const { pinned, recent } = useSyncExternalStore(subscribeToolPrefs, getToolPrefs, getServerToolPrefs);
  if (pinned.length === 0 && recent.length === 0) return null;
  return (
    <div data-testid="tool-shortcuts" className="pb-6 pt-2">
      <Row id="shortcuts-pinned" label={t("pinned")} tools={pinned} />
      <Row id="shortcuts-recent" label={t("recent")} tools={recent} />
    </div>
  );
}
