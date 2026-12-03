import type { ReactNode } from "react";
import { useT } from "../../i18n";
import { downloadBlob } from "../../lib/fileHelpers";
import type { DocxResult } from "../../lib/docx/convert";
import MetaItems from "../common/MetaItems";
import { monoLabel, primaryButton } from "../../styles/ui";

export const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

interface Props {
  result: DocxResult;
  /** File name without its .pdf extension. */
  baseName: string;
  /** Extra buttons after Download (Choose another file). */
  children?: ReactNode;
}

/** Stats (pages, paragraphs, tables, images), what the file opens in, and Download .docx. */
export default function WordResult({ result, baseName, children }: Props) {
  const t = useT("pdfToWord");
  return (
    <div className="mt-6" data-testid="word-result">
      <p className={monoLabel} data-testid="word-stats">
        <MetaItems className="!justify-start">
          {t("statPages", { count: result.pages })}
          {t("statParagraphs", { count: result.paragraphs })}
          {t("statTables", { count: result.tables })}
          {t("statImages", { count: result.images })}
        </MetaItems>
      </p>
      <p className="mt-4 text-sm text-ink-2">{t("opensIn")}</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <button type="button" onClick={() => downloadBlob(result.bytes, `${baseName}.docx`, DOCX_TYPE)} className={primaryButton}>
          {t("download")}
        </button>
        {children}
      </div>
    </div>
  );
}
