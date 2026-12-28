import { useEffect, useRef, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { formatBytes, useLocale, useT, type UiError } from "../i18n";
import DropZone from "../components/common/DropZone";
import ErrorAlert from "../components/common/ErrorAlert";
import MetaItems from "../components/common/MetaItems";
import PageImage from "../components/common/PageImage";
import { downloadBlob, readFileAsUint8Array } from "../lib/fileHelpers";
import { PRESENTATION_ACCEPT } from "../lib/fileKind";
import { convertPptx, PptxConversionError } from "../lib/pptx/client";
import type { PptxReport } from "../lib/pptx/convert";
import { fileMeta, monoLabel, noticeClass, panelClass, primaryButton, secondaryButton, smallButton } from "../styles/ui";
import ToolShell from "./ToolShell";

const MAX_MB = 200;
/** Missing characters named in the notice. */
const SHOWN_CHARS = 20;
/** Width the previews are drawn at. */
const PREVIEW_WIDTH = 360;

const baseName = (file: File) => file.name.replace(/\.(ppt|pps|pot)[xm]?$/i, "");

type Phase =
  | { kind: "running"; done: number; total: number }
  | { kind: "cancelled" }
  | { kind: "failed"; onlyHidden: boolean }
  | { kind: "done"; pdf: Uint8Array; report: PptxReport };

interface WorkspaceProps {
  file: File;
  setError: (error: UiError | null) => void;
  onStartOver: () => void;
}

/** One presentation: converted on mount, again on Convert after a cancel or with its hidden slides; unmounting cancels. */
function Workspace({ file, setError, onStartOver }: WorkspaceProps) {
  const t = useT("powerpointToPdf");
  const tc = useT("common");
  const locale = useLocale();
  const [run, setRun] = useState({ n: 0, includeHidden: false });
  const [phase, setPhase] = useState<Phase>({ kind: "running", done: 0, total: 0 });
  const convertRef = useRef<HTMLButtonElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setPhase({ kind: "running", done: 0, total: 0 });
    setError(null);
    void (async () => {
      try {
        const bytes = await readFileAsUint8Array(file);
        const result = await convertPptx(bytes, {
          includeHidden: run.includeHidden,
          signal: ctrl.signal,
          onProgress: (done, total) => setPhase({ kind: "running", done, total }),
        });
        if (!ctrl.signal.aborted) setPhase({ kind: "done", ...result });
      } catch (e) {
        if (ctrl.signal.aborted) return;
        const problem = e instanceof PptxConversionError ? e.problem : "failed";
        setPhase({ kind: "failed", onlyHidden: problem === "onlyHidden" });
        if (problem === "fonts") setError(t("fontsFailed"));
        else if (problem === "failed") setError({ message: t("failed"), details: e instanceof Error ? e.message : String(e) });
        else setError(t(problem, { name: file.name }));
      }
    })();
    return () => ctrl.abort();
    // One run per mount and per button.
  }, [file, run]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cancel takes its own button away: the keyboard goes on from Convert.
  useEffect(() => {
    if (phase.kind === "cancelled") convertRef.current?.focus();
  }, [phase.kind]);

  const start = (includeHidden: boolean) => setRun((r) => ({ n: r.n + 1, includeHidden }));
  const cancel = () => {
    abortRef.current?.abort();
    setPhase({ kind: "cancelled" });
  };
  const startOver = (
    <button type="button" onClick={onStartOver} className={secondaryButton}>
      {tc("chooseAnother")}
    </button>
  );

  const report = phase.kind === "done" ? phase.report : null;
  const notes: string[] = [];
  if (report) {
    if (report.unreadable > 0) notes.push(t("unreadable", { count: report.unreadable }));
    if (report.fonts.length > 0) notes.push(t("fonts", { count: report.fonts.length, names: report.fonts.join(", ") }));
    if (report.missing.length > 0) {
      const chars = report.missing.slice(0, SHOWN_CHARS).join(" ") + (report.missing.length > SHOWN_CHARS ? " …" : "");
      notes.push(t("missing", { count: report.missing.length, chars }));
    }
    if (report.pictures > 0) notes.push(t("pictures", { count: report.pictures }));
    if (report.shapes > 0) notes.push(t("shapes", { count: report.shapes }));
  }

  return (
    <div className={panelClass}>
      <p className={`break-words ${fileMeta}`}>{file.name}</p>

      {phase.kind === "running" && (
        <div className="mt-6" data-testid="pptx-progress">
          <p className={monoLabel} aria-hidden="true">
            {phase.total === 0 ? t("start") : phase.done >= phase.total ? t("writing") : t("converting", { done: phase.done + 1, total: phase.total })}
          </p>
          <div
            role="progressbar"
            aria-label={t("progressLabel")}
            aria-valuemin={0}
            aria-valuemax={phase.total || 1}
            aria-valuenow={phase.done}
            className="mt-2 h-0.5 overflow-hidden bg-line"
          >
            <div
              className="h-full bg-ink transition-[width] motion-reduce:transition-none"
              style={{ width: `${phase.total > 0 ? Math.round((phase.done / phase.total) * 100) : 0}%` }}
            />
          </div>
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" onClick={cancel} className={secondaryButton}>
              {tc("cancel")}
            </button>
          </div>
        </div>
      )}

      {(phase.kind === "cancelled" || phase.kind === "failed") && (
        <div className="mt-6">
          {phase.kind === "cancelled" && <p role="status" className="text-sm text-ink-2">{t("cancelled")}</p>}
          <div className="mt-4 flex flex-wrap gap-3">
            <button
              ref={convertRef}
              type="button"
              onClick={() => start(phase.kind === "failed" && phase.onlyHidden ? true : run.includeHidden)}
              className={primaryButton}
            >
              {phase.kind === "failed" && phase.onlyHidden ? t("convertHidden") : t("convert")}
            </button>
            {startOver}
          </div>
        </div>
      )}

      {phase.kind === "done" && report && (
        <div className="mt-6" data-testid="pptx-result">
          <p className="sr-only" role="status">
            {t("done", { count: report.slides })}
          </p>
          <p className={monoLabel} data-testid="pptx-stats">
            <MetaItems className="!justify-start">
              {t("slides", { count: report.slides })}
              {formatBytes(phase.pdf.length, locale)}
            </MetaItems>
          </p>
          {(report.hidden > 0 || notes.length > 0) && (
            <ul className="mt-5 space-y-2" data-testid="pptx-notes">
              {report.hidden > 0 && (
                <li className={`flex flex-wrap items-center justify-between gap-3 ${noticeClass}`}>
                  <span>{t("hidden", { count: report.hidden })}</span>
                  <button type="button" onClick={() => start(true)} className={smallButton}>
                    {t("addHidden", { count: report.hidden })}
                  </button>
                </li>
              )}
              {notes.map((text) => (
                <li key={text} className={`flex gap-3 ${noticeClass}`}>
                  <TriangleAlert aria-hidden="true" strokeWidth={1.5} className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0 break-words">{text}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" onClick={() => downloadBlob(phase.pdf, `${baseName(file)}.pdf`)} className={primaryButton}>
              {tc("downloadPdf")}
            </button>
            {startOver}
          </div>
          <div
            tabIndex={0}
            role="region"
            aria-label={t("previewLabel")}
            data-testid="pptx-preview"
            className="mt-6 max-h-[36rem] overflow-auto border border-line bg-paper p-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink"
          >
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: report.slides }, (_, i) => (
                <li key={i}>
                  <div className="border border-line" style={{ aspectRatio: report.ratio }}>
                    <PageImage source={phase.pdf} page={i + 1} width={PREVIEW_WIDTH} alt={t("slideAlt", { n: i + 1 })} className="!aspect-auto h-full" />
                  </div>
                  <p aria-hidden="true" className={`mt-1 ${monoLabel}`}>
                    {i + 1}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

export default function PowerpointToPdfPage() {
  const t = useT("powerpointToPdf");
  const [picked, setPicked] = useState<{ file: File; key: number } | null>(null);
  const [error, setError] = useState<UiError | null>(null);

  const onFile = (file: File) => {
    const tooLarge = file.size > MAX_MB * 1024 * 1024;
    setPicked(tooLarge ? null : (p) => ({ file, key: (p?.key ?? 0) + 1 }));
    setError(tooLarge ? t("tooLarge", { name: file.name, max: MAX_MB }) : null);
  };
  const reset = () => {
    setPicked(null);
    setError(null);
  };

  return (
    <ToolShell tool="powerpointToPdf" title={t("seoTitle")} description={t("seoDescription")} path="/powerpoint-to-pdf" heading={t("heading")} intro={t("intro")}>
      <div className="mt-8">
        <DropZone kind="presentation" accept={`${PRESENTATION_ACCEPT},.ppt`} onFile={onFile} error={picked ? null : error} maxMb={MAX_MB} compact={!!picked} />
      </div>
      {picked && <Workspace key={picked.key} file={picked.file} setError={setError} onStartOver={reset} />}
      {picked && <ErrorAlert error={error} onDismiss={() => setError(null)} className="mt-4" />}
    </ToolShell>
  );
}
