import { ChevronDown } from "lucide-react";
import { useT } from "../../i18n";
import { checkClass, focusRing, monoLabel } from "../../styles/ui";

export interface WordOptionsValue {
  pageBreaks: boolean;
  images: boolean;
  tables: boolean;
}

export const DEFAULT_WORD_OPTIONS: WordOptionsValue = { pageBreaks: false, images: true, tables: true };

interface Props {
  value: WordOptionsValue;
  onChange: (next: WordOptionsValue) => void;
}

/** The collapsed "Options" panel: page breaks, images, tables. A change converts the file again. */
export default function WordOptions({ value, onChange }: Props) {
  const t = useT("pdfToWord");
  const row = (key: keyof WordOptionsValue, label: string, hint: string) => (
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
    <details className="group mt-4 border border-line" data-testid="word-options">
      <summary className={`flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden ${focusRing}`}>
        <span className={monoLabel}>{t("options")}</span>
        <ChevronDown
          aria-hidden="true"
          strokeWidth={1.5}
          className="h-4 w-4 text-ink-2 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="border-t border-line px-4 py-2">
        {row("pageBreaks", t("pageBreaks"), t("pageBreaksHint"))}
        {row("images", t("images"), t("imagesHint"))}
        {row("tables", t("tables"), t("tablesHint"))}
      </div>
    </details>
  );
}
