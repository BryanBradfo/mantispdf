import { useState } from "react";
import { useT, type UiError } from "../i18n";
import DropZone from "../components/common/DropZone";
import ErrorAlert from "../components/common/ErrorAlert";
import OfficeWorkspace, { type Note } from "../components/office/OfficeWorkspace";
import { DOCUMENT_ACCEPT } from "../lib/fileKind";
import type { ConversionFailure } from "../lib/office/client";
import { someChars } from "../lib/office/notes";
import { convertWord } from "../lib/word/client";
import type { WordReport } from "../lib/word/convert";
import ToolShell from "./ToolShell";

const MAX_MB = 200;

interface WorkspaceProps {
  file: File;
  setError: (error: UiError | null) => void;
  onStartOver: () => void;
}

/** One Word document. */
function Workspace(props: WorkspaceProps) {
  const t = useT("wordToPdf");
  const { file } = props;
  const describe = (r: WordReport) => {
    const notes: Note[] = [];
    if (r.changes) notes.push({ text: t("changes"), warn: false });
    if (r.fonts.length > 0) notes.push({ text: t("fonts", { count: r.fonts.length, names: r.fonts.join(", ") }), warn: true });
    if (r.missing.length > 0) notes.push({ text: t("missing", { count: r.missing.length, chars: someChars(r.missing) }), warn: true });
    if (r.pictures > 0) notes.push({ text: t("pictures", { count: r.pictures }), warn: true });
    if (r.shapes > 0) notes.push({ text: t("shapes", { count: r.shapes }), warn: true });
    return { ratios: r.ratios, count: t("pages", { count: r.pages }), done: t("done", { count: r.pages }), notes, alt: (n: number) => t("pageAlt", { n }) };
  };
  const explain = (problem: ConversionFailure, details: string): UiError => {
    if (problem === "legacy" || problem === "encrypted" || problem === "wrongType" || problem === "tooBig") return t(problem, { name: file.name });
    return problem === "fonts" ? t("fontsFailed") : { message: t("failed"), details };
  };
  return (
    <OfficeWorkspace
      {...props}
      id="docx"
      convert={convertWord}
      labels={{ convert: t("convert"), cancelled: t("cancelled"), progress: t("progressLabel"), preview: t("previewLabel") }}
      progressText={(done, total) => (total > 0 ? (done >= total ? t("writing") : t("drawing", { done: done + 1, total })) : done > 0 ? t("layout", { page: done }) : t("start"))}
      explain={explain}
      describe={describe}
    />
  );
}

export default function WordToPdfPage() {
  const t = useT("wordToPdf");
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
    <ToolShell tool="wordToPdf" title={t("seoTitle")} description={t("seoDescription")} path="/word-to-pdf" heading={t("heading")} intro={t("intro")}>
      <div className="mt-8">
        <DropZone kind="document" accept={`${DOCUMENT_ACCEPT},.doc`} onFile={onFile} error={picked ? null : error} maxMb={MAX_MB} compact={!!picked} />
      </div>
      {picked && <Workspace key={picked.key} file={picked.file} setError={setError} onStartOver={reset} />}
      {picked && <ErrorAlert error={error} onDismiss={() => setError(null)} className="mt-4" />}
    </ToolShell>
  );
}
