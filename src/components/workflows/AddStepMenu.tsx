import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Plus, Search } from "lucide-react";
import PixelIcon from "../brand/PixelIcon";
import { useT } from "../../i18n";
import { normalize } from "../../lib/toolSearch";
import { toolById } from "../../lib/tools";
import { MAX_STEPS, STEP_IDS, addBlock, type AddBlock } from "../../lib/workflows/model";
import { stepDef, type StepId } from "../../lib/workflows/steps";
import { secondaryButton } from "../../styles/ui";

interface Props {
  current: readonly StepId[];
  onAdd: (id: StepId) => void;
}

/**
 * "Add a step": a searchable menu of every step. Steps that cannot go in the chain now (a second
 * first or last step, a ninth step) are listed but disabled, with the reason, so an invalid order
 * can never be made.
 */
export default function AddStepMenu({ current, onAdd }: Props) {
  const t = useT("workflows");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const base = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const items = useMemo(() => {
    const q = normalize(query);
    return STEP_IDS.filter((id) => !q || normalize(`${t(`step.${id}`)} ${t(`about.${id}`)}`).includes(q)).map((id) => ({ id, block: addBlock(current, id) }));
  }, [query, current, t]);
  const enabled = items.filter((i) => i.block === null);
  const activeItem = enabled[Math.min(active, enabled.length - 1)];

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onPointer = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  const close = (focusButton: boolean) => {
    setOpen(false);
    setQuery("");
    if (focusButton) buttonRef.current?.focus();
  };

  const pick = (id: StepId) => {
    onAdd(id);
    close(true);
  };

  const blockText = (b: AddBlock) => (b === "full" ? t("full", { count: MAX_STEPS }) : b === "firstTaken" ? t("firstTaken") : t("lastTaken"));

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (enabled.length === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => (Math.min(a, enabled.length - 1) + step + enabled.length) % enabled.length);
    } else if (e.key === "Enter" && activeItem) {
      e.preventDefault();
      pick(activeItem.id);
    }
  };

  const optionId = (id: StepId) => `${base}-${id}`;

  return (
    <div
      ref={rootRef}
      // Focus leaving the button and the menu (Tab past it) closes the menu; a click outside closes it too.
      onBlur={(e) => {
        const next = e.relatedTarget;
        if (open && next instanceof Node && !e.currentTarget.contains(next)) close(false);
      }}
      className="relative"
    >
      <button
        ref={buttonRef}
        type="button"
        onClick={() => (open ? close(false) : setOpen(true))}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`${secondaryButton} w-full gap-2 border-dashed`}
      >
        <Plus aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
        {t("addStep")}
      </button>
      {open && (
        <div data-testid="add-step-menu" onKeyDown={onKeyDown} className="absolute inset-x-0 top-full z-30 mt-1 border border-line-strong bg-paper">
          <div className="flex items-center gap-3 border-b border-line px-3">
            <Search aria-hidden="true" strokeWidth={1.5} className="h-4 w-4 shrink-0 text-ink-2" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-controls={`${base}-list`}
              aria-autocomplete="list"
              aria-activedescendant={activeItem ? optionId(activeItem.id) : undefined}
              aria-label={t("addSearch")}
              placeholder={t("addSearch")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              className="h-11 min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-3 focus:outline-none"
            />
          </div>
          <div id={`${base}-list`} role="listbox" aria-label={t("addStep")} className="max-h-80 overflow-y-auto overscroll-contain py-1">
            {items.map(({ id, block }) => {
              const selected = activeItem?.id === id;
              const role = stepDef(id).role;
              return (
                <div
                  key={id}
                  id={optionId(id)}
                  role="option"
                  aria-selected={selected}
                  aria-disabled={block !== null}
                  data-testid="add-step-option"
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => {
                    const i = enabled.findIndex((x) => x.id === id);
                    if (i !== -1 && i !== active) setActive(i);
                  }}
                  onClick={() => block === null && pick(id)}
                  className={`flex items-start gap-3 px-3 py-2.5 ${block !== null ? "cursor-not-allowed text-ink-3" : selected ? "cursor-pointer bg-ink text-paper" : "cursor-pointer text-ink"}`}
                >
                  <PixelIcon icon={toolById(stepDef(id).tool).pixel} className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm">{t(`step.${id}`)}</span>
                    <span className={`block text-xs ${block !== null ? "" : selected ? "text-paper" : "text-ink-2"}`}>{t(`about.${id}`)}</span>
                  </span>
                  <span className={`shrink-0 pt-0.5 text-right font-mono text-[11px] uppercase tracking-[0.08em] ${selected ? "text-paper" : "text-ink-2"}`}>
                    {block !== null ? blockText(block) : role === "input" ? t("roleFirst") : role === "final" ? t("roleLast") : ""}
                  </span>
                </div>
              );
            })}
            {items.length === 0 && <p className="px-3 py-4 text-sm text-ink-2">{t("noStepMatch", { query: query.trim() })}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
