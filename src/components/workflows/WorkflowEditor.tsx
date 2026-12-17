import { useId, useState } from "react";
import { ChevronDown, ChevronUp, Settings2, X } from "lucide-react";
import PixelIcon from "../brand/PixelIcon";
import SortableGrid from "../common/SortableGrid";
import StepSettings from "./StepSettings";
import AddStepMenu from "./AddStepMenu";
import { useT } from "../../i18n";
import { toolById } from "../../lib/tools";
import { MAX_NAME } from "../../lib/workflows/saved";
import { addStep, makeStep, moveStep, removeStep, updateSettings, type WorkflowStep } from "../../lib/workflows/model";
import { stepDef, stepProblem, type Tr } from "../../lib/workflows/steps";
import { focusRing, inputClass, monoLabel, secondaryButton } from "../../styles/ui";

interface Props {
  steps: WorkflowStep[];
  onSteps: (steps: WorkflowStep[]) => void;
  tr: Tr;
  /** Steps whose settings start open (the ones that need something typed). */
  initiallyOpen: readonly string[];
  onSave: (name: string) => void;
  /** Locked while a run goes on. */
  disabled?: boolean;
}

const iconButton = `flex h-9 w-9 shrink-0 items-center justify-center text-ink-2 hover:text-ink disabled:pointer-events-none disabled:opacity-30 ${focusRing}`;

/** The chain being edited: ordered steps (drag, arrows, remove), each with its settings, the add menu and Save. */
export default function WorkflowEditor({ steps, onSteps, tr, initiallyOpen, onSave, disabled = false }: Props) {
  const t = useT("workflows");
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(initiallyOpen));
  const [name, setName] = useState("");
  const [saveNote, setSaveNote] = useState<{ text: string; error: boolean } | null>(null);
  const nameId = useId();

  const toggle = (key: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // A drag (mouse, touch or keyboard) to a place the order rules refuse is undone, and said.
  const [refused, setRefused] = useState<string | null>(null);
  const move = (from: number, to: number) => {
    const next = moveStep(steps, from, to);
    if (next) {
      setRefused(null);
      onSteps(next);
    } else if (from !== to && steps[from]) {
      setRefused(t("moveRefused", { name: t(`step.${steps[from].id}`) }));
    }
  };

  const add = (id: Parameters<typeof makeStep>[0]) => {
    const step = makeStep(id, tr);
    const next = addStep(steps, step);
    if (!next) return;
    onSteps(next);
    // A step with settings opens, so they are seen.
    if (stepDef(id).fields.length > 0) setOpen((cur) => new Set(cur).add(step.key));
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim() === "") {
      setSaveNote({ text: t("nameEmpty"), error: true });
      return;
    }
    onSave(name);
    setSaveNote({ text: t("savedDone", { name: name.trim().slice(0, MAX_NAME) }), error: false });
    setName("");
  };

  return (
    <div className="space-y-4">
      {steps.length === 0 ? (
        <p className="border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-2">{t("emptyChain")}</p>
      ) : (
        <>
          <p className="text-xs text-ink-2">{t("reorderHelp")}</p>
          <p role="status" aria-live="assertive" data-testid="move-refused" className="text-xs text-ink">
            {refused}
          </p>
          <SortableGrid
            items={steps.map((s) => ({ id: s.key, step: s.id }))}
            onReorder={(from, to) => {
              if (!disabled) move(from, to);
            }}
            label={(item) => t(`step.${item.step}`)}
            className="flex flex-col gap-2"
            renderItem={(item, index) => {
              const step = steps[index];
              const def = stepDef(step.id);
              const stepName = t(`step.${step.id}`);
              const problem = stepProblem(step.id, step.settings, tr);
              const isOpen = open.has(step.key);
              const panelId = `${nameId}-${item.id}`;
              const canUp = !disabled && moveStep(steps, index, index - 1) !== null;
              const canDown = !disabled && moveStep(steps, index, index + 1) !== null;
              const summary = def.summary(step.settings, tr);
              return (
                <div data-testid="workflow-step" className="border border-line bg-paper">
                  <div className="flex items-center gap-3 py-2 pl-3 pr-1">
                    <span aria-hidden="true" className="font-mono text-[11px] tracking-[0.08em] text-ink-2">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <PixelIcon icon={toolById(def.tool).pixel} className="h-4 w-4 shrink-0 text-ink" />
                    <div className="min-w-0 flex-1 py-1">
                      <p className="flex flex-wrap items-baseline gap-x-3 text-sm text-ink">
                        <span>{stepName}</span>
                        {def.role !== "transform" && <span className={monoLabel}>{def.role === "input" ? t("roleFirst") : t("roleLast")}</span>}
                      </p>
                      {problem ? (
                        <p className="mt-0.5 text-xs text-danger">{problem}</p>
                      ) : (
                        summary && <p className="mt-0.5 truncate text-xs text-ink-2">{summary}</p>
                      )}
                    </div>
                    <div data-no-dnd className="flex shrink-0 items-center">
                      <button type="button" onClick={() => move(index, index - 1)} disabled={!canUp} aria-label={t("moveUp", { name: stepName })} title={t("moveUp", { name: stepName })} className={iconButton}>
                        <ChevronUp aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
                      </button>
                      <button type="button" onClick={() => move(index, index + 1)} disabled={!canDown} aria-label={t("moveDown", { name: stepName })} title={t("moveDown", { name: stepName })} className={iconButton}>
                        <ChevronDown aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
                      </button>
                      {def.fields.length > 0 && (
                        <button
                          type="button"
                          onClick={() => toggle(step.key)}
                          aria-expanded={isOpen}
                          aria-controls={panelId}
                          aria-label={t("showSettings", { name: stepName })}
                          title={t("showSettings", { name: stepName })}
                          className={`${iconButton} ${isOpen ? "text-ink" : ""}`}
                        >
                          <Settings2 aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onSteps(removeStep(steps, step.key))}
                        disabled={disabled}
                        aria-label={t("removeStep", { name: stepName })}
                        title={t("removeStep", { name: stepName })}
                        className={iconButton}
                      >
                        <X aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  {isOpen && def.fields.length > 0 && (
                    <div id={panelId} data-no-dnd className="cursor-auto border-t border-line px-3 pb-4 pt-3 sm:pl-12">
                      <fieldset disabled={disabled}>
                        <legend className="sr-only">{t("showSettings", { name: stepName })}</legend>
                        <StepSettings step={step} tr={tr} onChange={(patch) => onSteps(updateSettings(steps, step.key, patch))} />
                      </fieldset>
                    </div>
                  )}
                </div>
              );
            }}
          />
        </>
      )}

      {!disabled && <AddStepMenu current={steps.map((s) => s.id)} onAdd={add} />}

      {steps.length > 0 && !disabled && (
        <form onSubmit={save} className="border-t border-line pt-4">
          <label htmlFor={nameId} className={monoLabel}>
            {t("saveTitle")}
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              id={nameId}
              type="text"
              value={name}
              maxLength={MAX_NAME}
              onChange={(e) => {
                setName(e.target.value);
                setSaveNote(null);
              }}
              placeholder={t("namePlaceholder")}
              aria-label={t("nameLabel")}
              className={`${inputClass} !mt-0 min-w-0 flex-1 basis-48`}
            />
            <button type="submit" className={secondaryButton}>
              {t("save")}
            </button>
          </div>
          <p role="status" className={`mt-2 text-xs ${saveNote?.error ? "text-danger" : "text-ink-2"}`}>
            {saveNote?.text ?? t("savedNote")}
          </p>
        </form>
      )}
    </div>
  );
}
