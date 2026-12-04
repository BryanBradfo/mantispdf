import { ChevronDown } from "lucide-react";
import { useT } from "../../i18n";
import type { SheetLayout } from "../../lib/xlsx/convert";
import { checkClass, focusRing, monoLabel } from "../../styles/ui";

export interface ExcelOptionsValue {
  layout: SheetLayout;
  includeText: boolean;
  numbers: boolean;
}

export const DEFAULT_EXCEL_OPTIONS: ExcelOptionsValue = { layout: "table", includeText: false, numbers: true };

interface Props {
  value: ExcelOptionsValue;
  onChange: (next: ExcelOptionsValue) => void;
}

const LAYOUTS: { id: SheetLayout; key: "layoutTable" | "layoutPage" | "layoutSingle" }[] = [
  { id: "table", key: "layoutTable" },
  { id: "page", key: "layoutPage" },
  { id: "single", key: "layoutSingle" },
];

/** The collapsed "Options" panel: how tables go into sheets, text outside tables, numbers and dates. A change converts the file again. */
export default function ExcelOptions({ value, onChange }: Props) {
  const t = useT("pdfToExcel");
  const check = (key: "includeText" | "numbers", label: string, hint: string) => (
    <label className="flex cursor-pointer items-start gap-3 py-2">
      <input
        type="checkbox"
        className={`mt-0.5 ${checkClass}`}
        checked={value[key]}
        onChange={(e) => onChange({ ...value, [key]: e.target.checked })}
      />
      <span className="min-w-0">
        <span className="block text-sm text-ink">{label}</span>
        <span className="block text-xs text-ink-2">{hint}</span>
      </span>
    </label>
  );
  return (
    <details className="group mt-4 border border-line" data-testid="excel-options">
      <summary className={`flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden ${focusRing}`}>
        <span className={monoLabel}>{t("options")}</span>
        <ChevronDown
          aria-hidden="true"
          strokeWidth={1.5}
          className="h-4 w-4 text-ink-2 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="border-t border-line px-4 py-2">
        <fieldset className="py-2">
          <legend className={monoLabel}>{t("layout")}</legend>
          <div className="mt-2 flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:gap-x-6">
            {LAYOUTS.map((l) => (
              <label key={l.id} className="flex cursor-pointer items-center gap-3 py-1 text-sm text-ink">
                <input
                  type="radio"
                  name="excel-layout"
                  className={checkClass}
                  checked={value.layout === l.id}
                  onChange={() => onChange({ ...value, layout: l.id })}
                />
                {t(l.key)}
              </label>
            ))}
          </div>
        </fieldset>
        {check("includeText", t("includeText"), t("includeTextHint"))}
        {check("numbers", t("numbers"), t("numbersHint"))}
      </div>
    </details>
  );
}
