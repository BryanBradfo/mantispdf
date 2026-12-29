import { useState } from "react";
import { useLocale, useT, type UiError } from "../i18n";
import DropZone from "../components/common/DropZone";
import ErrorAlert from "../components/common/ErrorAlert";
import OfficeWorkspace, { type Note } from "../components/office/OfficeWorkspace";
import { convertExcel } from "../lib/excel/client";
import type { ExcelReport } from "../lib/excel/convert";
import { SPREADSHEET_ACCEPT } from "../lib/fileKind";
import type { ConversionFailure } from "../lib/office/client";
import { someChars } from "../lib/office/notes";
import ToolShell from "./ToolShell";

const MAX_MB = 100;

interface WorkspaceProps {
  file: File;
  setError: (error: UiError | null) => void;
  onStartOver: () => void;
}

/** Numbers and dates follow the region of the browser when it speaks the language of the page. */
const region = (locale: string) => navigator.languages?.find((l) => l.toLowerCase().startsWith(`${locale}-`)) ?? (locale === "fr" ? "fr-FR" : "en-US");

/** One workbook. */
function Workspace(props: WorkspaceProps) {
  const t = useT("excelToPdf");
  const locale = useLocale();
  const [together, setTogether] = useState(true);
  const { file } = props;
  const describe = (r: ExcelReport) => {
    const notes: Note[] = [];
    if (r.shrunk > 0) notes.push({ text: t("shrunk", { count: r.shrunk }), warn: false, action: { label: t("actualSize"), run: () => setTogether(false) } });
    if (r.split > 0 && (!together || r.shrunk > 0)) notes.push({ text: t("split", { count: r.split }), warn: false, ...(together ? {} : { action: { label: t("fitWidth"), run: () => setTogether(true) } }) });
    if (r.hidden > 0) notes.push({ text: t("hidden", { count: r.hidden }), warn: false });
    if (r.damaged > 0) notes.push({ text: t("damaged", { count: r.damaged }), warn: true });
    if (r.uncalculated > 0) notes.push({ text: t("uncalculated", { count: r.uncalculated }), warn: true });
    if (r.narrow > 0) notes.push({ text: t("narrow", { count: r.narrow }), warn: true });
    if (r.rules > 0) notes.push({ text: t("rules", { count: r.rules }), warn: true });
    if (r.fonts.length > 0) notes.push({ text: t("fonts", { count: r.fonts.length, names: r.fonts.join(", ") }), warn: true });
    if (r.missing.length > 0) notes.push({ text: t("missing", { count: r.missing.length, chars: someChars(r.missing) }), warn: true });
    if (r.pictures > 0) notes.push({ text: t("pictures", { count: r.pictures }), warn: true });
    if (r.shapes > 0) notes.push({ text: t("shapes", { count: r.shapes }), warn: true });
    return { ratios: r.ratios, count: t("pages", { count: r.pages }), done: t("done", { count: r.pages }), notes, alt: (n: number) => t("pageAlt", { n }) };
  };
  const explain = (problem: ConversionFailure, details: string): UiError => {
    if (problem === "failed") return { message: t("failed"), details };
    if (problem === "fonts") return t("fontsFailed");
    return t(problem === "noSlides" ? "empty" : problem, { name: file.name });
  };
  return (
    <OfficeWorkspace
      {...props}
      id="xlsx"
      convert={(bytes, options) => convertExcel(bytes, { together, name: file.name, locale: region(locale) }, options)}
      variant={String(together)}
      labels={{ convert: t("convert"), cancelled: t("cancelled"), progress: t("progressLabel"), preview: t("previewLabel") }}
      progressText={(done, total) => (total > 0 ? (done >= total ? t("writing") : t("drawing", { done: done + 1, total })) : done > 0 ? t("layout", { sheet: done + 1 }) : t("start"))}
      explain={explain}
      describe={describe}
    />
  );
}

export default function ExcelToPdfPage() {
  const t = useT("excelToPdf");
  const [picked, setPicked] = useState<{ file: File; key: number } | null>(null);
  const [error, setError] = useState<UiError | null>(null);

  const onFile = (file: File) => {
    const tooLarge = file.size > MAX_MB * 1024 * 1024;
    setPicked(tooLarge ? null : (p) => ({ file, key: (p?.key ?? 0) + 1 }));
    setError(tooLarge ? t("tooLarge", { name: file.name, max: MAX_MB }) : null);
  };
  const reset = () => {
    setPicked(null);
    setError(null);
  };

  return (
    <ToolShell tool="excelToPdf" title={t("seoTitle")} description={t("seoDescription")} path="/excel-to-pdf" heading={t("heading")} intro={t("intro")}>
      <div className="mt-8">
        <DropZone kind="spreadsheet" accept={`${SPREADSHEET_ACCEPT},.xls`} onFile={onFile} error={picked ? null : error} maxMb={MAX_MB} compact={!!picked} />
      </div>
      {picked && <Workspace key={picked.key} file={picked.file} setError={setError} onStartOver={reset} />}
      {picked && <ErrorAlert error={error} onDismiss={() => setError(null)} className="mt-4" />}
    </ToolShell>
  );
}
