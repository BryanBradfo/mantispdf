import { useEffect, useMemo, useState, type ReactNode } from "react";
import { PageSEO } from "../components/seo/PageSEO";
import PixelIcon from "../components/brand/PixelIcon";
import DecodeText from "../components/common/DecodeText";
import ToolGuide from "../components/guide/ToolGuide";
import { useDictionary, useLocale, useT } from "../i18n";
import { toolJsonLd } from "../seo/structuredData";
import { sectionNumber, toolById, type ToolId } from "../lib/tools";
import PinToggle from "../components/common/PinToggle";
import { ToolPageContext, type ToolPage } from "../components/common/toolContext";
import { recordRecent } from "../lib/toolPrefs";
import { claimHandoff, clearHandoff, hasHandoff, releaseHandoff, subscribeEngineFailure } from "../lib/handoff";
import { noticeClass } from "../styles/ui";

interface Props {
  title: string;
  description: string;
  path: string;
  heading: string;
  intro: string;
  children: ReactNode;
  /** The tool this page is: shows its icon and `NN / SECTION` eyebrow above the title (from `lib/tools`). */
  tool: ToolId;
  /** Wider column for tools with a large workspace (the Edit PDF editor). */
  wide?: boolean;
}

/** The tool's pixel icon and `NN / SECTION` label, in mono, above the page title. */
function ToolEyebrow({ tool }: { tool: ToolId }) {
  const t = useT("home");
  const { section, pixel } = toolById(tool);
  return (
    <p data-testid="tool-eyebrow" className="eyebrow flex items-center gap-2.5">
      <PixelIcon icon={pixel} className="h-4 w-4 text-ink" />
      <span>
        {sectionNumber(section)} / {t(`sections.${section}`)}
      </span>
    </p>
  );
}

type HandoffNote = { kind: "firstOnly"; kept: string; dropped: number } | { kind: "failed" };

/** A one-line note about the files handed over from the home page: some left out, or none could open. */
function HandoffNoteLine({ note }: { note: HandoffNote }) {
  const t = useT("common");
  return (
    <p role="status" data-testid="handoff-note" className={`mt-6 ${noticeClass}`}>
      {note.kind === "failed" ? t("handoffFailed") : t("handoffFirstOnly", { count: note.dropped, name: note.kept })}
    </p>
  );
}

export default function ToolShell({ title, description, path, heading, intro, children, tool, wide = false }: Props) {
  const jsonLd = toolJsonLd(useDictionary(), useLocale(), tool);
  // Opening a tool page puts it first in the home's Recent row (its id only).
  useEffect(() => recordRecent(tool), [tool]);
  const [note, setNote] = useState<HandoffNote | null>(null);
  const page = useMemo<ToolPage>(() => ({ tool, onFirstOnly: (kept, dropped) => setNote({ kind: "firstOnly", kept, dropped }) }), [tool]);
  // Files handed over from the home page are held for this page while it loads and its engine starts;
  // if the engine cannot start they are dropped, with a note.
  useEffect(() => {
    claimHandoff(tool);
    const off = subscribeEngineFailure(() => {
      if (!hasHandoff(tool)) return;
      clearHandoff();
      setNote({ kind: "failed" });
    });
    return () => {
      off();
      releaseHandoff(tool);
    };
  }, [tool]);
  return (
    <ToolPageContext value={page}>
      <div className={`mx-auto px-4 pb-16 pt-8 sm:px-8 sm:pt-12 ${wide ? "max-w-6xl" : "max-w-2xl"}`}>
        <PageSEO title={title} description={description} path={path} jsonLd={jsonLd} />
        <div className="flex items-center gap-3">
          <ToolEyebrow tool={tool} />
          {/* Negative margins: the toggle does not make the eyebrow row taller (the page below keeps its place). */}
          <PinToggle tool={tool} className="-my-1.5" />
        </div>
        <h1 className="mt-5 font-display text-[2.75rem] font-light leading-[0.95] tracking-[-0.02em] text-ink sm:text-6xl">
          <DecodeText text={heading} trigger="mount" />
        </h1>
        <p className="mt-4 max-w-xl leading-relaxed text-ink-2">{intro}</p>
        {note && <HandoffNoteLine note={note} />}
        {children}
        <ToolGuide tool={tool} />
      </div>
    </ToolPageContext>
  );
}
