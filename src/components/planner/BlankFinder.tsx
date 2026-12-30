import { useEffect, useRef, useState } from "react";
import ErrorAlert from "../common/ErrorAlert";
import { useLatestRef } from "../../hooks/useLatestRef";
import { useDescribeError, useT, type UiError } from "../../i18n";
import { BLANK_LEVELS, findBlankPages, noteChoices, pagesWith, withChoices, type BlankLevel, type Choices, type PageVerdicts } from "../../lib/blankPages";
import { formatPageRanges } from "../../lib/pagePlan";
import { chipClass, monoLabel, panelClass, secondaryButton } from "../../styles/ui";

interface Props {
  bytes: Uint8Array;
  selected: readonly number[];
  onPages: (pages: number[]) => void;
}

/** Looks for the blank pages of `bytes`, selects them, and says which pages deserve a look first. */
export default function BlankFinder({ bytes, selected, onPages }: Props) {
  const t = useT("removeBlankPages");
  const [level, setLevel] = useState<BlankLevel>("normal");
  const [verdicts, setVerdicts] = useState<ReadonlyMap<number, PageVerdicts> | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const choices = useRef<Choices>(new Map());
  const describe = useLatestRef(useDescribeError());
  const latest = useLatestRef({ level, selected, onPages });

  useEffect(() => {
    const ctrl = new AbortController();
    findBlankPages(bytes, {
      signal: ctrl.signal,
      onProgress: (done, total) => {
        if (!ctrl.signal.aborted) setProgress({ done, total });
      },
    }).then(
      (found) => {
        if (ctrl.signal.aborted) return;
        const now = latest.current;
        setVerdicts(found);
        // Pages clicked during the search stay selected.
        choices.current = noteChoices(choices.current, [], now.selected, found.size);
        now.onPages(withChoices(pagesWith(found, now.level, "blank"), choices.current));
      },
      (err) => {
        if (!ctrl.signal.aborted) setError(describe.current(err));
      },
    );
    return () => ctrl.abort();
  }, [bytes, describe, latest]);

  const choose = (next: BlankLevel) => {
    setLevel(next);
    if (!verdicts) return;
    choices.current = noteChoices(choices.current, pagesWith(verdicts, level, "blank"), selected, verdicts.size);
    onPages(withChoices(pagesWith(verdicts, next, "blank"), choices.current));
  };

  const blank = verdicts ? pagesWith(verdicts, level, "blank") : [];
  const check = verdicts ? pagesWith(verdicts, level, "check") : [];
  const checkLeft = check.some((p) => !selected.includes(p));

  return (
    <section className={panelClass}>
      <div role="group" aria-label={t("levelLabel")}>
        <p className="text-sm font-medium text-ink">{t("levelLabel")}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {BLANK_LEVELS.map((l) => (
            <button key={l} type="button" aria-pressed={l === level} onClick={() => choose(l)} className={chipClass(l === level)}>
              {t(`level.${l}`)}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink-2">{t(`levelHelp.${level}`)}</p>
      </div>

      {!verdicts && !error && (
        <div className="mt-4">
          <progress value={progress?.done ?? 0} max={progress?.total ?? 1} aria-label={t("searching")} className="h-1 w-full max-w-sm accent-ink" />
          <p className={`mt-2 ${monoLabel}`}>{progress ? t("searchingProgress", progress) : t("searching")}</p>
        </div>
      )}
      <div role="status">
        {verdicts && (
          <p className="mt-4 text-sm text-ink">
            {blank.length > 0 ? t("found", { count: blank.length, pages: formatPageRanges(blank) }) : t("none")}
          </p>
        )}
        {check.length > 0 && <p className="mt-2 text-sm text-ink">{t("check", { count: check.length, pages: formatPageRanges(check) })}</p>}
      </div>
      {checkLeft && (
        <button type="button" onClick={() => onPages([...new Set([...selected, ...check])].sort((a, b) => a - b))} className={`mt-3 ${secondaryButton}`}>
          {t("selectChecked", { count: check.length })}
        </button>
      )}
      <ErrorAlert error={error} className="mt-4" />
    </section>
  );
}
