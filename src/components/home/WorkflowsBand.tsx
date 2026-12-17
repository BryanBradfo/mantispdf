import { Fragment, useId } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { Link, useT } from "../../i18n";
import PixelIcon from "../brand/PixelIcon";
import DecodeText from "../common/DecodeText";
import { PAGE_ICONS } from "../../lib/pixelIcons";
import { toolById } from "../../lib/tools";
import { CATALOG, PRESET_IDS, presetStepIds } from "../../lib/workflows/catalog";

const tile =
  "group relative flex w-full flex-col border border-line px-4 py-5 text-ink hover:z-10 hover:border-ink hover:bg-ink hover:text-paper focus-visible:z-10 focus-visible:border-ink focus-visible:bg-ink focus-visible:text-paper focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper sm:min-h-[11rem] sm:p-6";

/**
 * The home "workflows" band, under the hero: eyebrow, Oswald title and subtitle, then one tile per
 * ready-made workflow (its steps' pixel icons in order, its name decoding on hover) opening it on
 * /workflows, and a last tile for the page itself (custom chains, saved ones).
 */
export default function WorkflowsBand() {
  const t = useT("workflows");
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-testid="workflows-band" className="py-10 lg:py-16">
      <p className="eyebrow flex items-center gap-2.5">
        <PixelIcon icon={PAGE_ICONS.workflows} className="h-4 w-4 text-ink" />
        <span>{t("band.eyebrow")}</span>
      </p>
      <h2 id={headingId} className="mt-5 font-display text-[2.75rem] font-light leading-[0.95] tracking-[-0.02em] text-ink sm:text-6xl lg:text-7xl">
        {t("band.title")}
      </h2>
      <p className="mt-4 max-w-2xl text-base leading-relaxed text-ink-2 sm:text-lg">{t("band.subtitle")}</p>

      <ul className="mt-10 grid grid-cols-1 pl-px pt-px sm:grid-cols-2 lg:grid-cols-3">
        {PRESET_IDS.map((id) => {
          const steps = presetStepIds(id);
          return (
            <li key={id} className="-ml-px -mt-px flex">
              <Link to={{ pathname: "/workflows", search: `?preset=${id}` }} className={tile}>
                <span className="flex items-start justify-between">
                  <span className="flex items-center gap-1.5" aria-hidden="true">
                    {steps.map((s, i) => (
                      <Fragment key={`${s}-${i}`}>
                        {i > 0 && <ChevronRight strokeWidth={1.5} className="h-3.5 w-3.5 text-ink-2 group-hover:text-paper group-focus-visible:text-paper" />}
                        <PixelIcon icon={toolById(CATALOG[s].tool).pixel} className="h-4 w-4 shrink-0" />
                      </Fragment>
                    ))}
                  </span>
                  <ArrowUpRight aria-hidden="true" strokeWidth={1.5} className="h-4 w-4 shrink-0 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none" />
                </span>
                <span className="mt-8 block font-mono text-[11px] uppercase tracking-[0.08em] text-ink-2 group-hover:text-paper group-focus-visible:text-paper sm:mt-auto sm:pt-10">
                  {t("stepsCount", { count: steps.length })}
                </span>
                <span className="mt-1.5 block font-display text-2xl font-light leading-tight tracking-[-0.005em]">
                  <DecodeText text={t(`preset.${id}`)} trigger="hover" />
                </span>
              </Link>
            </li>
          );
        })}
        <li className="-ml-px -mt-px flex">
          <Link to="/workflows" data-testid="workflows-band-open" className={tile}>
            <span className="flex items-start justify-between">
              <PixelIcon icon={PAGE_ICONS.workflows} className="h-8 w-8 shrink-0" />
              <ArrowUpRight aria-hidden="true" strokeWidth={1.5} className="h-4 w-4 shrink-0 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none" />
            </span>
            <span className="mt-8 block font-mono text-[11px] uppercase tracking-[0.08em] text-ink-2 group-hover:text-paper group-focus-visible:text-paper sm:mt-auto sm:pt-10">
              {t("custom")}
            </span>
            <span className="mt-1.5 block font-display text-2xl font-light leading-tight tracking-[-0.005em]">
              <DecodeText text={t("band.open")} trigger="hover" />
            </span>
          </Link>
        </li>
      </ul>
    </section>
  );
}
