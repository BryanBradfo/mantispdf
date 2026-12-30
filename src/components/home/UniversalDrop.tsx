import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Info, TriangleAlert } from "lucide-react";
import DropZone from "../common/DropZone";
import LoadingRow from "../common/LoadingRow";
import MetaItems from "../common/MetaItems";
import { CompactToolCell } from "./ToolCell";
import { formatBytes, useLocale, useT } from "../../i18n";
import { classify, classifyFiles, DOCUMENT_ACCEPT, PRESENTATION_ACCEPT, SPREADSHEET_ACCEPT, shortName, suggestTools, type Classification } from "../../lib/fileKind";
import { setHandoff } from "../../lib/handoff";
import { IMAGE_ACCEPT } from "../../lib/heic/detect";
import { PAGE_ICONS } from "../../lib/pixelIcons";
import { toolById } from "../../lib/tools";
import { fileMeta, monoLabel, noticeClass, secondaryButton } from "../../styles/ui";

/** Everything the zone takes: PDFs, images, HEIC, Word documents, workbooks, presentations (other files are listed as left out). */
const ACCEPT = `.pdf,application/pdf,${IMAGE_ACCEPT},${DOCUMENT_ACCEPT},${SPREADSHEET_ACCEPT},${PRESENTATION_ACCEPT}`;
/** Names shown in the summary before "and N more". */
const SHOWN_NAMES = 3;
type State =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "result"; files: File[]; result: Classification<File> };

/**
 * The home page's universal drop zone: drop (or paste, or choose) any files and see which tools
 * take them. Choosing a tool hands the files over in memory (`lib/handoff`); nothing is stored.
 */
export default function UniversalDrop() {
  const t = useT("home");
  const locale = useLocale();
  const [state, setState] = useState<State>({ kind: "idle" });
  const generation = useRef(0);
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const zoneRef = useRef<HTMLDivElement>(null);
  const backToZone = useRef(false);

  const onFiles = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    const current = ++generation.current;
    setState({ kind: "reading" });
    let result: Classification<File>;
    try {
      result = await classifyFiles(files);
    } catch {
      // A file that cannot be read at all is not something a tool could open either.
      result = classify(files.map((file) => ({ file, kind: "unsupported" as const, encrypted: false })));
    }
    if (current === generation.current) setState({ kind: "result", files, result });
  }, []);

  const reset = () => {
    generation.current++;
    backToZone.current = true;
    setState({ kind: "idle" });
  };

  // The panel takes focus when it appears (screen readers hear its heading); going back focuses the picker.
  useEffect(() => {
    if (state.kind === "result") panelHeading.current?.focus();
    if (state.kind === "idle" && backToZone.current) {
      backToZone.current = false;
      zoneRef.current?.querySelector<HTMLInputElement>('input[type="file"]')?.focus();
    }
  }, [state.kind]);

  if (state.kind !== "result") {
    return (
      <div ref={zoneRef} data-testid="universal-drop">
        {state.kind === "reading" ? (
          <div className="flex min-h-[220px] items-center justify-center border border-dashed border-line-strong sm:min-h-[320px]">
            <LoadingRow label={t("drop.reading")} />
          </div>
        ) : (
          <DropZone
            multiple
            onFiles={(files) => void onFiles(files)}
            error={null}
            accept={ACCEPT}
            chooseLabel={t("drop.choose")}
            promptLabel={t("drop.prompt")}
            hint={t("drop.hint")}
          />
        )}
      </div>
    );
  }

  const { files, result } = state;
  const suggestions = suggestTools(result);
  const total = files.reduce((sum, f) => sum + f.size, 0);
  const names = files.slice(0, SHOWN_NAMES).map((f) => shortName(f.name));
  const rest = files.length - names.length;
  // Warnings (a locked PDF, files left out) and plain information (who gets which files).
  const notes: { text: string; warn: boolean }[] = [];
  if (result.encrypted) notes.push({ text: t("drop.encrypted"), warn: true });
  if (result.unsupported.length > 0 && result.group !== "unsupported") {
    const names = result.unsupported.map((f) => shortName(f.name)).join(", ");
    notes.push({ text: t("drop.ignored", { count: result.unsupported.length, names }), warn: true });
  }
  if (result.group === "mixed") notes.push({ text: t("drop.mixed"), warn: false });
  if (result.pdfs.length > 1) notes.push({ text: t("drop.firstOnly"), warn: false });

  return (
    <section data-testid="drop-result" aria-labelledby="drop-result-heading" className="border border-line bg-paper p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className={monoLabel}>
            <MetaItems className="!justify-start">
              {t("drop.files", { count: files.length })}
              {formatBytes(total, locale)}
            </MetaItems>
          </p>
          <p data-testid="drop-names" className={`mt-2 break-words ${fileMeta}`}>
            {names.join(", ")}
            {rest > 0 && ` ${t("drop.more", { count: rest })}`}
          </p>
        </div>
        <button type="button" onClick={reset} className={`${secondaryButton} shrink-0 gap-2`}>
          <ArrowLeft aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
          {t("drop.chooseOther")}
        </button>
      </div>

      <h2
        id="drop-result-heading"
        ref={panelHeading}
        tabIndex={-1}
        className="mt-6 font-display text-3xl font-light leading-tight tracking-[-0.01em] text-ink focus:outline-none sm:text-4xl"
      >
        {t("drop.heading")}
      </h2>

      {suggestions.length === 0 ? (
        <p role="status" data-testid="drop-unsupported" className={`mt-5 flex gap-3 ${noticeClass}`}>
          <TriangleAlert aria-hidden="true" strokeWidth={1.5} className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{t("drop.unsupported")}</span>
        </p>
      ) : (
        <>
          {notes.length > 0 && (
            <ul className="mt-5 space-y-2">
              {notes.map(({ text, warn }) => {
                const Icon = warn ? TriangleAlert : Info;
                return (
                  <li key={text} className={`flex gap-3 ${noticeClass}`}>
                    <Icon aria-hidden="true" strokeWidth={1.5} className="mt-0.5 h-4 w-4 shrink-0" />
                    <span className="min-w-0 break-words">{text}</span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className={`mt-6 ${monoLabel}`}>{t("drop.tools", { count: suggestions.length })}</p>
          <ul data-testid="drop-tools" className="mt-3 grid grid-cols-1 pl-px pt-px sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {suggestions.map(({ tool, files: handed }) => {
              const { href, pixel } = toolById(tool);
              return (
                <CompactToolCell
                  key={tool}
                  href={href}
                  icon={pixel}
                  title={t(`${tool}.title`)}
                  note={tool === "compare" && handed.length < 2 ? t("drop.needsTwo") : undefined}
                  onClick={(e) => {
                    // Only a plain click opens the tool here; a new tab or window would leave the files behind.
                    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    setHandoff(tool, handed);
                  }}
                />
              );
            })}
          </ul>
          {result.pdfs.length + result.images.length > 0 && <ul data-testid="drop-workflows" className="mt-4 grid grid-cols-1 pl-px pt-px sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {/* Several tools in one run: the workflows take the PDFs and the images (each workflow keeps what its first step reads). */}
            <CompactToolCell
              href="/workflows"
              icon={PAGE_ICONS.workflows}
              title={t("drop.workflow")}
              note={t("drop.workflowNote")}
              testId="drop-workflow"
              onClick={(e) => {
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                setHandoff("workflows", [...result.pdfs, ...result.images]);
              }}
            />
          </ul>}
        </>
      )}
      <p className="mt-5 text-sm leading-relaxed text-ink-2">{t("drop.local")}</p>
    </section>
  );
}
