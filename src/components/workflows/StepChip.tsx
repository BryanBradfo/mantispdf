import PixelIcon from "../brand/PixelIcon";
import { useT } from "../../i18n";
import { toolById } from "../../lib/tools";
import { CATALOG, type StepId } from "../../lib/workflows/catalog";

/** One step of a chain: its tool's pixel icon and its name, in a hairline box. */
export default function StepChip({ id }: { id: StepId }) {
  const t = useT("workflows");
  return (
    <span data-testid="step-chip" className="inline-flex max-w-full items-center gap-2 border border-line bg-paper px-2 py-1 text-sm leading-tight text-ink">
      <PixelIcon icon={toolById(CATALOG[id].tool).pixel} className="h-4 w-4 shrink-0" />
      <span className="min-w-0 break-words">{t(`step.${id}`)}</span>
    </span>
  );
}
