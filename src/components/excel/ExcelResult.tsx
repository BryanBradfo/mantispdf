import type { ReactNode } from "react";
import { useT } from "../../i18n";
import { buildZip } from "../../lib/downloadZip";
import { downloadBlob } from "../../lib/fileHelpers";
import type { XlsxResult } from "../../lib/xlsx/convert";
import { looksNumeric } from "../../lib/xlsx/values";
import MetaItems from "../common/MetaItems";
import { monoLabel, primaryButton, secondaryButton } from "../../styles/ui";

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

interface Props {
  result: XlsxResult;
  /** File name without its .pdf extension. */
  baseName: string;
  /** Extra buttons after the downloads (Choose another file). */
  children?: ReactNode;
}

/** Stats (pages, tables, rows), a preview of the first table, Download .xlsx and Download .csv. */
export default function ExcelResult({ result, baseName, children }: Props) {
  const t = useT("pdfToExcel");
  const csv = new TextEncoder();
  const several = result.csv.length > 1;

  const downloadCsv = async () => {
    if (!several) {
      downloadBlob(csv.encode(result.csv[0].text), `${baseName}.csv`, "text/csv;charset=utf-8");
      return;
    }
    const zip = await buildZip(result.csv.map((c) => ({ name: `${c.name}.csv`, bytes: csv.encode(c.text) })));
    downloadBlob(zip, `${baseName}-csv.zip`, "application/zip");
  };

  const preview = result.preview;
  const width = preview ? Math.max(...preview.rows.map((r) => r.length)) : 0;
  return (
    <div className="mt-6" data-testid="excel-result">
      <p className={monoLabel} data-testid="excel-stats">
        <MetaItems className="!justify-start">
          {t("statPages", { count: result.pages })}
          {t("statTables", { count: result.tables })}
          {t("statRows", { count: result.rows })}
        </MetaItems>
      </p>

      {preview && (
        <>
          <div
            tabIndex={0}
            role="region"
            aria-label={t("previewLabel")}
            data-testid="excel-preview"
            className="mt-5 max-h-[28rem] overflow-auto border border-line bg-paper focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink"
          >
            <table className="border-collapse font-mono text-xs text-ink">
              <tbody>
                {preview.rows.map((row, i) => {
                  const head = preview.header && i === 0;
                  return (
                    <tr key={i} className={head ? "border-b border-line-strong" : "border-b border-line last:border-b-0"}>
                      {Array.from({ length: width }, (_, k) => {
                        const text = row[k] ?? "";
                        const Cell = head ? "th" : "td";
                        return (
                          <Cell
                            key={k}
                            scope={head ? "col" : undefined}
                            title={text.length > 40 ? text : undefined}
                            className={`max-w-[22rem] overflow-hidden text-ellipsis whitespace-nowrap border-r border-line px-3 py-1.5 last:border-r-0 ${
                              head ? "text-left font-semibold" : looksNumeric(text) ? "text-right tabular-nums" : "text-left"
                            }`}
                          >
                            {text}
                          </Cell>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {preview.total > preview.rows.length && (
            <p className="mt-2 text-xs text-ink-2">{t("previewMore", { shown: preview.rows.length, total: preview.total })}</p>
          )}
        </>
      )}

      <p className="mt-4 text-sm text-ink-2">{t("opensIn")}</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <button type="button" onClick={() => downloadBlob(result.bytes, `${baseName}.xlsx`, XLSX_TYPE)} className={primaryButton}>
          {t("download")}
        </button>
        <button type="button" onClick={() => void downloadCsv()} className={secondaryButton}>
          {several ? t("downloadCsvZip") : t("downloadCsv")}
        </button>
        {children}
      </div>
    </div>
  );
}
