import { useState } from "react";
import { useT, type UiError } from "../i18n";
import DropZone from "../components/common/DropZone";
import ErrorAlert from "../components/common/ErrorAlert";
import OfficeWorkspace, { type Note } from "../components/office/OfficeWorkspace";
import { PRESENTATION_ACCEPT } from "../lib/fileKind";
import type { ConversionFailure } from "../lib/office/client";
import { someChars } from "../lib/office/notes";
import { convertPptx } from "../lib/pptx/client";
import type { PptxReport } from "../lib/pptx/convert";
import ToolShell from "./ToolShell";

const MAX_MB = 200;

interface WorkspaceProps {
  file: File;
  setError: (error: UiError | null) => void;
  onStartOver: () => void;
}

/** One presentation, converted again when its hidden slides are asked for. */
function Workspace(props: WorkspaceProps) {
  const t = useT("powerpointToPdf");
  const [includeHidden, setIncludeHidden] = useState(false);
  const { file } = props;
  const describe = (r: PptxReport) => {
    const notes: Note[] = [];
    if (r.hidden > 0) notes.push({ text: t("hidden", { count: r.hidden }), warn: false, action: { label: t("addHidden", { count: r.hidden }), run: () => setIncludeHidden(true) } });
    if (r.unreadable > 0) notes.push({ text: t("unreadable", { count: r.unreadable }), warn: true });
    if (r.fonts.length > 0) notes.push({ text: t("fonts", { count: r.fonts.length, names: r.fonts.join(", ") }), warn: true });
    if (r.missing.length > 0) notes.push({ text: t("missing", { count: r.missing.length, chars: someChars(r.missing) }), warn: true });
    if (r.pictures > 0) notes.push({ text: t("pictures", { count: r.pictures }), warn: true });
    if (r.shapes > 0) notes.push({ text: t("shapes", { count: r.shapes }), warn: true });
    return { ratios: new Array<number>(r.slides).fill(r.ratio), count: t("slides", { count: r.slides }), done: t("done", { count: r.slides }), notes, alt: (n: number) => t("slideAlt", { n }) };
  };
  return (
    <OfficeWorkspace
      {...props}
      id="pptx"
      variant={includeHidden ? "all" : "shown"}
      convert={(bytes, options) => convertPptx(bytes, { ...options, includeHidden })}
      labels={{ convert: t("convert"), cancelled: t("cancelled"), progress: t("progressLabel"), preview: t("previewLabel") }}
      progressText={(done, total) => (total === 0 ? t("start") : done >= total ? t("writing") : t("converting", { done: done + 1, total }))}
      explain={(problem: ConversionFailure, details) => (problem === "fonts" ? t("fontsFailed") : problem === "failed" ? { message: t("failed"), details } : t(problem, { name: file.name }))}
      remedy={(problem) => (problem === "onlyHidden" ? { label: t("convertHidden"), run: () => setIncludeHidden(true) } : undefined)}
      describe={describe}
    />
  );
}

export default function PowerpointToPdfPage() {
  const t = useT("powerpointToPdf");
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
    <ToolShell tool="powerpointToPdf" title={t("seoTitle")} description={t("seoDescription")} path="/powerpoint-to-pdf" heading={t("heading")} intro={t("intro")}>
      <div className="mt-8">
        <DropZone kind="presentation" accept={`${PRESENTATION_ACCEPT},.ppt`} onFile={onFile} error={picked ? null : error} maxMb={MAX_MB} compact={!!picked} />
      </div>
      {picked && <Workspace key={picked.key} file={picked.file} setError={setError} onStartOver={reset} />}
      {picked && <ErrorAlert error={error} onDismiss={() => setError(null)} className="mt-4" />}
    </ToolShell>
  );
}
