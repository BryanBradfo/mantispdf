import { useId } from "react";
import ToggleChip from "../common/ToggleChip";
import { useT } from "../../i18n";
import { checkClass, inputClass } from "../../styles/ui";
import { fieldProblem, stepDef, type FieldSpec, type Settings, type Tr } from "../../lib/workflows/steps";
import type { WorkflowStep } from "../../lib/workflows/model";

interface Props {
  step: WorkflowStep;
  tr: Tr;
  onChange: (patch: Settings) => void;
}

/** Choices with this many options or fewer are chips; more make a select. */
const MAX_CHIPS = 3;

/** A step's settings, drawn from its field schema; a field's problem shows under it (the step row shows the first one). */
export default function StepSettings({ step, tr, onChange }: Props) {
  const t = useT("workflows");
  const base = useId();
  const def = stepDef(step.id);
  const fieldErrors = def.fields.map((f) => fieldProblem(f, step.settings[f.key], tr));

  const field = (f: FieldSpec, i: number) => {
    const id = `${base}-${f.key}`;
    const error = fieldErrors[i];
    const errorId = `${id}-error`;
    const helpId = `${id}-help`;
    const value = step.settings[f.key];
    const help = f.kind === "text" ? f.help?.(tr) : f.kind === "secret" ? t("field.secretNote") : undefined;
    const described = [error ? errorId : null, help ? helpId : null].filter(Boolean).join(" ") || undefined;
    const label = t(f.label);
    let control;
    switch (f.kind) {
      case "choice":
        control =
          f.options.length <= MAX_CHIPS ? (
            <div role="group" aria-labelledby={`${id}-label`} className="mt-1.5 flex flex-wrap gap-2">
              {f.options.map((o) => (
                <ToggleChip key={o} on={value === o} onClick={() => onChange({ [f.key]: o })}>
                  {f.optionLabel(o, tr)}
                </ToggleChip>
              ))}
            </div>
          ) : (
            <select
              id={id}
              value={String(value)}
              onChange={(e) => {
                const picked = f.options.find((o) => String(o) === e.target.value);
                if (picked !== undefined) onChange({ [f.key]: picked });
              }}
              className={inputClass}
            >
              {f.options.map((o) => (
                <option key={o} value={String(o)}>
                  {f.optionLabel(o, tr)}
                </option>
              ))}
            </select>
          );
        break;
      case "text":
        control = f.multiline ? (
          <textarea
            id={id}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onChange({ [f.key]: e.target.value })}
            rows={3}
            maxLength={f.maxLength}
            aria-invalid={error !== null}
            aria-describedby={described}
            className={`${inputClass} resize-y ${error ? "!border-danger" : ""}`}
          />
        ) : (
          <input
            id={id}
            type="text"
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onChange({ [f.key]: e.target.value })}
            maxLength={f.maxLength}
            aria-invalid={error !== null}
            aria-describedby={described}
            className={`${inputClass} ${error ? "!border-danger" : ""}`}
          />
        );
        break;
      case "secret":
        control = (
          <input
            id={id}
            type="password"
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onChange({ [f.key]: e.target.value })}
            autoComplete="new-password"
            aria-describedby={described}
            className={inputClass}
          />
        );
        break;
      case "number":
        control = (
          <input
            id={id}
            type="number"
            inputMode="numeric"
            min={f.min}
            max={f.max}
            step={1}
            value={typeof value === "number" && Number.isFinite(value) ? value : ""}
            onChange={(e) => onChange({ [f.key]: e.target.value === "" ? NaN : Number(e.target.value) })}
            aria-invalid={error !== null}
            aria-describedby={described}
            className={`${inputClass} max-w-[10rem] ${error ? "!border-danger" : ""}`}
          />
        );
        break;
      case "toggle":
        return (
          <label key={f.key} className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={value === true} onChange={(e) => onChange({ [f.key]: e.target.checked })} className={checkClass} />
            {label}
          </label>
        );
    }
    return (
      <div key={f.key}>
        {f.kind === "choice" && f.options.length <= MAX_CHIPS ? (
          <p id={`${id}-label`} className="text-sm text-ink">
            {label}
          </p>
        ) : (
          <label htmlFor={id} className="block text-sm text-ink">
            {label}
          </label>
        )}
        {control}
        {help && !error && (
          <p id={helpId} className="mt-1.5 text-xs text-ink-2">
            {help}
          </p>
        )}
        {error && (
          <p id={errorId} className="mt-1.5 text-xs text-danger">
            {error}
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {def.fields.map(field)}
    </div>
  );
}
