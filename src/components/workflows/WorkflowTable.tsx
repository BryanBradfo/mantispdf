import { useState, type ReactNode } from "react";
import { ArrowRight, Check, Trash2 } from "lucide-react";
import StepChip from "./StepChip";
import { useT } from "../../i18n";
import { MAX_STEPS, columns } from "../../lib/workflows/model";
import type { StepId } from "../../lib/workflows/steps";
import { focusRing, monoLabel, primaryButton, secondaryButton } from "../../styles/ui";

export interface WorkflowRow {
  key: string;
  name: string;
  /** Empty for Custom (the chain is built after Start). */
  steps: readonly StepId[];
  /** This row's workflow is open below the table. */
  current: boolean;
  onStart: () => void;
  /** Saved workflows only. */
  onDelete?: () => void;
}

interface Props {
  presets: WorkflowRow[];
  saved: WorkflowRow[];
  custom: WorkflowRow;
}

/** The grid columns, shared by the header and every row (one column on phones). */
const GRID = "md:grid md:grid-cols-[minmax(11rem,1.15fr)_minmax(8rem,0.9fr)_minmax(10rem,1.5fr)_minmax(8rem,0.9fr)_12rem] md:items-center md:gap-x-5";

/** A column's chips; an empty column shows nothing (on phones the labelled line is left out, wide screens keep the cell for alignment). */
function Cell({ label, children }: { label: string; children: ReactNode }) {
  const empty = children === null || (Array.isArray(children) && children.length === 0);
  return (
    <div data-testid="workflow-cell" data-empty={empty || undefined} className={`mt-3 items-baseline gap-3 md:mt-0 md:block ${empty ? "hidden" : "flex"}`}>
      {/* The column header says it on wide screens; phones show it in the row. */}
      <span className={`${monoLabel} w-20 shrink-0 md:sr-only`}>{label}</span>
      <div className="flex min-w-0 flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

function Row({ row, custom }: { row: WorkflowRow; custom?: string }) {
  const t = useT("workflows");
  const [confirming, setConfirming] = useState(false);
  const { first, then, last } = columns(row.steps);
  return (
    <li data-testid="workflow-row" className={`border-t border-line py-5 ${GRID}`}>
      <div className={`min-w-0 ${custom === undefined ? "" : "md:col-span-4"}`}>
        <p className="font-display text-xl font-light leading-tight tracking-[-0.005em] text-ink sm:text-2xl">{row.name}</p>
        <p className={`mt-1 ${monoLabel}`}>{custom ?? t("stepsCount", { count: row.steps.length })}</p>
      </div>
      {custom === undefined ? (
        <>
          <Cell label={t("colFirst")}>{first ? <StepChip id={first} /> : null}</Cell>
          <Cell label={t("colThen")}>{then.map((id, i) => <StepChip key={`${id}-${i}`} id={id} />)}</Cell>
          <Cell label={t("colFinally")}>{last ? <StepChip id={last} /> : null}</Cell>
        </>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2 md:mt-0">
        {row.onDelete &&
          (confirming ? (
            <span role="group" aria-label={t("deleteConfirm", { name: row.name })} className="flex items-center gap-2">
              <span className="text-sm text-ink">{t("deleteConfirm", { name: row.name })}</span>
              <button type="button" onClick={row.onDelete} className={`${secondaryButton} h-9 border-danger px-3 text-danger hover:bg-danger hover:text-paper`}>
                {t("deleteYes")}
              </button>
              <button type="button" onClick={() => setConfirming(false)} className={`${secondaryButton} h-9 px-3`}>
                {t("deleteNo")}
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              aria-label={t("deleteNamed", { name: row.name })}
              title={t("deleteNamed", { name: row.name })}
              className={`flex h-10 w-10 items-center justify-center text-ink-2 hover:text-ink ${focusRing}`}
            >
              <Trash2 aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
            </button>
          ))}
        <button
          type="button"
          onClick={row.onStart}
          aria-label={t("startNamed", { name: row.name })}
          aria-pressed={row.current}
          className={`${row.current ? primaryButton : `${secondaryButton} hover:bg-ink hover:text-paper`} gap-2`}
        >
          {t("start")}
          {row.current ? <Check aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" /> : <ArrowRight aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />}
        </button>
      </div>
    </li>
  );
}

/**
 * The workflows as a recipe table: one row per workflow (ready-made, then saved, then Custom),
 * columns First, Then, Finally with the step chips, and Start. On phones each row stacks, with the
 * column names in the row.
 */
export default function WorkflowTable({ presets, saved, custom }: Props) {
  const t = useT("workflows");
  const group = (label: string, rows: WorkflowRow[]) => (
    <section aria-label={label} className="mt-8 first:mt-0">
      <h2 className={`${monoLabel} pb-3`}>{label}</h2>
      <ul data-testid={`workflow-group`}>
        {rows.map((r) => (
          <Row key={r.key} row={r} />
        ))}
      </ul>
    </section>
  );
  return (
    <div data-testid="workflow-table">
      <div aria-hidden="true" className={`hidden border-b border-line pb-3 ${GRID}`}>
        {[t("colWorkflow"), t("colFirst"), t("colThen"), t("colFinally")].map((label) => (
          <span key={label} className={monoLabel}>
            {label}
          </span>
        ))}
        <span />
      </div>
      <div className="mt-6">
        {group(t("presets"), presets)}
        {saved.length > 0 && group(t("saved"), saved)}
        <section aria-label={t("custom")} className="mt-8">
          <ul>
            <Row row={custom} custom={t("customDesc", { max: MAX_STEPS })} />
          </ul>
        </section>
      </div>
    </div>
  );
}
