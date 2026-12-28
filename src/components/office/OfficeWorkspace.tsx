import { useEffect, useRef, useState } from "react";
import { Info, TriangleAlert } from "lucide-react";
import { formatBytes, useLocale, useT, type UiError } from "../../i18n";
import { downloadBlob, readFileAsUint8Array } from "../../lib/fileHelpers";
import { ConversionError, type ConversionFailure, type ConversionOptions } from "../../lib/office/client";
import { fileMeta, monoLabel, noticeClass, panelClass, primaryButton, secondaryButton, smallButton } from "../../styles/ui";
import MetaItems from "../common/MetaItems";
import PageImage from "../common/PageImage";

/** Width the previews are drawn at. */
const PREVIEW_WIDTH = 360;

export interface Action {
  label: string;
  run: () => void;
}
/** A line under the result: what was replaced or left out (`warn`), or something to know. */
export interface Note {
  text: string;
  warn: boolean;
  action?: Action;
}

type Phase<R> =
  | { kind: "running"; done: number; total: number }
  | { kind: "cancelled" }
  | { kind: "failed"; problem: ConversionFailure }
  | { kind: "done"; pdf: Uint8Array; report: R };

interface OfficeWorkspaceProps<R> {
  file: File;
  /** Prefix of the test ids. */
  id: string;
  convert: (bytes: Uint8Array, options: ConversionOptions) => Promise<{ pdf: Uint8Array; report: R }>;
  /** Converts again when it changes (a setting of `convert`). */
  variant?: string;
  labels: { convert: string; cancelled: string; progress: string; preview: string };
  /** What is being done; `total` is 0 until it is known. */
  progressText: (done: number, total: number) => string;
  explain: (problem: ConversionFailure, details: string) => UiError;
  /** What to offer instead of converting again after this problem. */
  remedy?: (problem: ConversionFailure) => Action | undefined;
  describe: (report: R) => { ratios: number[]; count: string; done: string; notes: Note[]; alt: (page: number) => string };
  setError: (error: UiError | null) => void;
  onStartOver: () => void;
}

/** One Office document: converted to PDF on mount, again on Convert after a cancel; unmounting cancels. */
export default function OfficeWorkspace<R>({ file, id, convert, variant, labels, progressText, explain, remedy, describe, setError, onStartOver }: OfficeWorkspaceProps<R>) {
  const tc = useT("common");
  const locale = useLocale();
  const [run, setRun] = useState(0);
  const [phase, setPhase] = useState<Phase<R>>({ kind: "running", done: 0, total: 0 });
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
        const result = await convert(bytes, { signal: ctrl.signal, onProgress: (done, total) => setPhase({ kind: "running", done, total }) });
        if (!ctrl.signal.aborted) setPhase({ kind: "done", ...result });
      } catch (e) {
        if (ctrl.signal.aborted) return;
        const problem = e instanceof ConversionError ? e.problem : "failed";
        setPhase({ kind: "failed", problem });
        setError(explain(problem, e instanceof Error ? e.message : String(e)));
      }
    })();
    return () => ctrl.abort();
    // One run per mount, per button and per variant.
  }, [file, run, variant]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cancel takes its own button away: the keyboard goes on from Convert.
  useEffect(() => {
    if (phase.kind === "cancelled") convertRef.current?.focus();
  }, [phase.kind]);

  const cancel = () => {
    abortRef.current?.abort();
    setPhase({ kind: "cancelled" });
  };
  const startOver = (
    <button type="button" onClick={onStartOver} className={secondaryButton}>
      {tc("chooseAnother")}
    </button>
  );
  const offered = (phase.kind === "failed" ? remedy?.(phase.problem) : undefined) ?? { label: labels.convert, run: () => setRun((n) => n + 1) };
  const result = phase.kind === "done" ? describe(phase.report) : null;

  return (
    <div className={panelClass}>
      <p className={`break-words ${fileMeta}`}>{file.name}</p>

      {phase.kind === "running" && (
        <div className="mt-6" data-testid={`${id}-progress`}>
          <p className={monoLabel} aria-hidden="true">
            {progressText(phase.done, phase.total)}
          </p>
          <div
            role="progressbar"
            aria-label={labels.progress}
            aria-valuemin={0}
            aria-valuemax={phase.total || 1}
            aria-valuenow={phase.total > 0 ? phase.done : 0}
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
          {phase.kind === "cancelled" && <p role="status" className="text-sm text-ink-2">{labels.cancelled}</p>}
          <div className="mt-4 flex flex-wrap gap-3">
            <button ref={convertRef} type="button" onClick={offered.run} className={primaryButton}>
              {offered.label}
            </button>
            {startOver}
          </div>
        </div>
      )}

      {phase.kind === "done" && result && (
        <div className="mt-6" data-testid={`${id}-result`}>
          <p className="sr-only" role="status">
            {result.done}
          </p>
          <p className={monoLabel} data-testid={`${id}-stats`}>
            <MetaItems className="!justify-start">
              {result.count}
              {formatBytes(phase.pdf.length, locale)}
            </MetaItems>
          </p>
          {result.notes.length > 0 && (
            <ul className="mt-5 space-y-2" data-testid={`${id}-notes`}>
              {result.notes.map(({ text, warn, action }) => {
                const Icon = warn ? TriangleAlert : Info;
                return action ? (
                  <li key={text} className={`flex flex-wrap items-center justify-between gap-3 ${noticeClass}`}>
                    <span>{text}</span>
                    <button type="button" onClick={action.run} className={smallButton}>
                      {action.label}
                    </button>
                  </li>
                ) : (
                  <li key={text} className={`flex gap-3 ${noticeClass}`}>
                    <Icon aria-hidden="true" strokeWidth={1.5} className="mt-0.5 h-4 w-4 shrink-0" />
                    <span className="min-w-0 break-words">{text}</span>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" onClick={() => downloadBlob(phase.pdf, `${file.name.replace(/\.[a-z]{3,4}$/i, "")}.pdf`)} className={primaryButton}>
              {tc("downloadPdf")}
            </button>
            {startOver}
          </div>
          <div
            tabIndex={0}
            role="region"
            aria-label={labels.preview}
            data-testid={`${id}-preview`}
            className="mt-6 max-h-[36rem] overflow-auto border border-line bg-paper p-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink"
          >
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {result.ratios.map((ratio, i) => (
                <li key={i}>
                  <div className="border border-line" style={{ aspectRatio: ratio }}>
                    <PageImage source={phase.pdf} page={i + 1} width={PREVIEW_WIDTH} alt={result.alt(i + 1)} className="!aspect-auto h-full" />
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
