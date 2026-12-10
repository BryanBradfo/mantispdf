import { useEffect, useRef } from "react";
import { ArrowRight, Check, TriangleAlert } from "lucide-react";
import PixelIcon from "../brand/PixelIcon";
import { formatBytes, formatNumber, useLocale, useT } from "../../i18n";
import { toolById } from "../../lib/tools";
import { stepDef, type StepId } from "../../lib/workflows/steps";
import { monoLabel, noticeClass, panelClass, primaryButton, secondaryButton } from "../../styles/ui";

export interface ProgressState {
  /** Index of the step running now. */
  current: number;
  /** Its own progress, 0..1, or null when it gives none. */
  fraction: number | null;
}

/** The run, step by step: done, working (with its progress when known), waiting; and Cancel. */
export function RunProgress({ name, steps, progress, onCancel }: { name: string; steps: readonly StepId[]; progress: ProgressState; onCancel: () => void }) {
  const t = useT("workflows");
  const locale = useLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section data-testid="workflow-progress" aria-labelledby="workflow-progress-title" className={panelClass}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className={monoLabel} role="status">
            {t("stepOf", { n: progress.current + 1, total: steps.length })}
          </p>
          <h2 id="workflow-progress-title" ref={heading} tabIndex={-1} className="mt-2 font-display text-3xl font-light leading-tight text-ink focus:outline-none">
            {t("progressTitle", { name })}
          </h2>
        </div>
        <button type="button" onClick={onCancel} className={secondaryButton}>
          {t("cancel")}
        </button>
      </div>
      <ol className="mt-6 border-t border-line">
        {steps.map((id, i) => {
          const state = i < progress.current ? "done" : i === progress.current ? "working" : "waiting";
          const fraction = state === "working" ? progress.fraction : state === "done" ? 1 : 0;
          return (
            <li key={`${id}-${i}`} data-testid="progress-step" data-state={state} className="border-b border-line py-3">
              <div className="flex items-center gap-3">
                <span aria-hidden="true" className="font-mono text-[11px] tracking-[0.08em] text-ink-2">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <PixelIcon icon={toolById(stepDef(id).tool).pixel} className={`h-4 w-4 shrink-0 ${state === "waiting" ? "text-ink-3" : "text-ink"}`} />
                <span className={`min-w-0 flex-1 text-sm ${state === "waiting" ? "text-ink-2" : "text-ink"}`}>{t(`step.${id}`)}</span>
                <span className={`flex items-center gap-1.5 ${monoLabel} ${state === "working" ? "text-ink" : ""}`}>
                  {state === "done" && <Check aria-hidden="true" strokeWidth={1.5} className="h-3.5 w-3.5" />}
                  {state === "done" ? t("stateDone") : state === "working" ? (fraction === null ? t("stateWorking") : formatNumber(fraction, locale, { style: "percent" })) : t("stateWaiting")}
                </span>
              </div>
              {state === "working" && (
                <div className="mt-2 h-px w-full bg-line" aria-hidden="true">
                  {/* A known figure fills the line; without one the line stays a hairline (no looping motion). */}
                  <div
                    className="h-px origin-left bg-ink transition-transform duration-150 motion-reduce:transition-none"
                    style={{ transform: `scaleX(${fraction ?? 0})` }}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export interface ResultSummary {
  name: string;
  before: number;
  after: number;
  /** Pages of the PDF, or null (an encrypted result cannot be counted here). */
  pages: number | null;
  /** Files in the ZIP, when the last step split the document. */
  parts: number | null;
  notes: string[];
}

/** The finished run: sizes before and after, pages, notes, Download and Run again. */
export function RunResult({ result, onDownload, onAgain, onBack }: { result: ResultSummary; onDownload: () => void; onAgain: () => void; onBack: () => void }) {
  const t = useT("workflows");
  const locale = useLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section data-testid="workflow-result" aria-labelledby="workflow-result-title" className={panelClass}>
      <p className={monoLabel}>{result.name}</p>
      <h2 id="workflow-result-title" ref={heading} tabIndex={-1} className="mt-2 font-display text-4xl font-light leading-tight text-ink focus:outline-none">
        {t("resultTitle")}
      </h2>
      <div className="mt-6 grid grid-cols-[1fr_auto_1fr] items-end gap-4 sm:grid-cols-[1fr_auto_1fr_auto]">
        <div>
          <p className={monoLabel}>{t("before")}</p>
          <p className="mt-2 font-display text-2xl font-light text-ink">{formatBytes(result.before, locale)}</p>
        </div>
        <ArrowRight aria-hidden="true" strokeWidth={1.5} className="mb-1.5 h-5 w-5 text-ink-2" />
        <div>
          <p className={monoLabel}>{t("after")}</p>
          <p data-testid="result-size" className="mt-2 font-display text-2xl font-light text-ink">
            {formatBytes(result.after, locale)}
          </p>
        </div>
        {(result.pages !== null || result.parts !== null) && (
          <div className="col-span-3 border-t border-line pt-4 sm:col-span-1 sm:border-l sm:border-t-0 sm:pl-6 sm:pt-0">
            <p data-testid="result-count" className="font-display text-2xl font-light text-ink">
              {result.parts !== null ? t("files", { count: result.parts }) : t("pages", { count: result.pages ?? 0 })}
            </p>
          </div>
        )}
      </div>
      {result.notes.length > 0 && (
        <div className="mt-6">
          <p className={monoLabel}>{t("notes")}</p>
          <ul data-testid="result-notes" className="mt-2 space-y-2">
            {result.notes.map((n) => (
              <li key={n} className={`flex gap-3 ${noticeClass}`}>
                <TriangleAlert aria-hidden="true" strokeWidth={1.5} className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="min-w-0 break-words">{n}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-6 flex flex-wrap gap-3">
        <button type="button" onClick={onDownload} className={`flex-1 ${primaryButton}`}>
          {t("download")}
        </button>
        <button type="button" onClick={onAgain} className={secondaryButton}>
          {t("runAgain")}
        </button>
        <button type="button" onClick={onBack} className={secondaryButton}>
          {t("back")}
        </button>
      </div>
    </section>
  );
}
