import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { Link, Trans, UserError, useDescribeError, useT, type UiError } from "../i18n";
import { usePdfWorker } from "../hooks/usePdfWorker";
import { pdfjs } from "../lib/pdf";
import { pdfToDocx, type DocxDocLike, type DocxResult } from "../lib/docx/convert";
import { encodeBitmap, regionRenderer } from "../lib/docx/browser";
import DropZone from "../components/common/DropZone";
import ErrorAlert from "../components/common/ErrorAlert";
import WordOptions, { DEFAULT_WORD_OPTIONS, type WordOptionsValue } from "../components/word/WordOptions";
import WordResult from "../components/word/WordResult";
import ToolShell from "./ToolShell";
import { fileMeta, linkClass, monoLabel, noticeClass, panelClass, primaryButton, secondaryButton } from "../styles/ui";
import { baseName, usePdfInput, type PdfInput } from "./usePdfInput";

/** Limits per document, as for the other text tools (PDF to Markdown, Compare). */
const MAX_PAGES = 500;
const MAX_MB = 64;

const optionsKey = (o: WordOptionsValue) => `${+o.pageBreaks}${+o.images}${+o.tables}`;

type Phase =
  | { kind: "running"; done: number; total: number }
  | { kind: "cancelled" }
  | { kind: "failed" }
  | { kind: "done"; result: DocxResult };

/** A link to OCR in a new tab: leaving would lose the file picked here. */
const ocrLink = (children: ReactNode) => (
  <Link to="/ocr" target="_blank" rel="noopener" className={linkClass}>
    {children}
  </Link>
);

interface WorkspaceProps {
  input: PdfInput<number>;
  options: WordOptionsValue;
  setError: (error: UiError | null) => void;
  onStartOver: () => void;
}

/**
 * One file with one set of options: converts it on mount and on Convert after a cancel; unmounting
 * cancels the run (the page mounts a new workspace when the file or an option changes).
 */
function Workspace({ input, options, setError, onStartOver }: WorkspaceProps) {
  const t = useT("pdfToWord");
  const tc = useT("common");
  const describe = useDescribeError();
  const pages = input.data;
  const [run, setRun] = useState(0);
  const [phase, setPhase] = useState<Phase>({ kind: "running", done: 0, total: pages });
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setPhase({ kind: "running", done: 0, total: pages });
    setError(null);
    void (async () => {
      let doc: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]> | null = null;
      try {
        doc = await pdfjs.getDocument({ data: input.bytes.slice() }).promise;
        const result = await pdfToDocx(doc as unknown as DocxDocLike, {
          OPS: pdfjs.OPS as unknown as Record<string, number>,
          pageBreaks: options.pageBreaks,
          images: options.images,
          tables: options.tables,
          encodeBitmap,
          ...regionRenderer(pdfjs.AnnotationMode.DISABLE),
          signal: ctrl.signal,
          onProgress: (done, total) => {
            if (!ctrl.signal.aborted) setPhase({ kind: "running", done, total });
          },
        });
        if (!ctrl.signal.aborted) setPhase({ kind: "done", result });
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setPhase({ kind: "failed" });
        setError(describe(e));
      } finally {
        void doc?.destroy();
      }
    })();
    return () => ctrl.abort();
    // One run per mount and per Convert click.
  }, [input, run]); // eslint-disable-line react-hooks/exhaustive-deps

  const cancel = () => {
    abortRef.current?.abort();
    setPhase({ kind: "cancelled" });
  };

  const startOver = (
    <button type="button" onClick={onStartOver} className={secondaryButton}>
      {tc("chooseAnother")}
    </button>
  );
  const percent = phase.kind === "running" && phase.total > 0 ? Math.round((phase.done / phase.total) * 100) : 0;
  const label =
    phase.kind !== "running"
      ? ""
      : phase.done === 0
        ? t("readingStart")
        : phase.done >= phase.total
          ? t("writing")
          : t("reading", { done: phase.done, total: phase.total });

  return (
    <div className={panelClass}>
      <p className={fileMeta}>{tc("fileWithPagesParen", { name: input.file.name, count: pages })}</p>

      {phase.kind === "running" && (
        <div className="mt-6" data-testid="word-progress">
          <p className={monoLabel} aria-hidden="true">
            {label}
          </p>
          <div
            role="progressbar"
            aria-label={t("progressLabel")}
            aria-valuemin={0}
            aria-valuemax={phase.total}
            aria-valuenow={phase.done}
            className="mt-2 h-0.5 overflow-hidden bg-line"
          >
            <div className="h-full bg-ink transition-[width] motion-reduce:transition-none" style={{ width: `${percent}%` }} />
          </div>
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" onClick={cancel} className={secondaryButton}>
              {tc("cancel")}
            </button>
          </div>
        </div>
      )}

      {(phase.kind === "cancelled" || phase.kind === "failed") && (
        <div className="mt-6">
          {phase.kind === "cancelled" && <p className="text-sm text-ink-2">{t("cancelled")}</p>}
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" onClick={() => setRun((n) => n + 1)} className={primaryButton}>
              {t("convert")}
            </button>
            {startOver}
          </div>
        </div>
      )}

      {phase.kind === "done" && phase.result.empty && (
        <>
          <p className={`mt-6 flex gap-2 ${noticeClass}`} data-testid="word-no-text" role="status">
            <TriangleAlert aria-hidden="true" strokeWidth={1.5} className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <Trans ns="pdfToWord" k="noText" components={{ link: ocrLink }} />
            </span>
          </p>
          <div className="mt-6 flex flex-wrap gap-3">{startOver}</div>
        </>
      )}

      {phase.kind === "done" && !phase.result.empty && (
        <>
          <p className="sr-only" role="status">
            {t("done", {
              pages: t("statPages", { count: phase.result.pages }),
              paragraphs: t("statParagraphs", { count: phase.result.paragraphs }),
              tables: t("statTables", { count: phase.result.tables }),
              images: t("statImages", { count: phase.result.images }),
            })}
          </p>
          <WordResult result={phase.result} baseName={baseName(input.file)}>
            {startOver}
          </WordResult>
        </>
      )}
    </div>
  );
}

export default function PdfToWordPage() {
  const t = useT("pdfToWord");
  const worker = usePdfWorker();
  const { pageSizes } = worker;
  const [options, setOptions] = useState<WordOptionsValue>(DEFAULT_WORD_OPTIONS);
  // The name of the file being read, for the page-limit message.
  const nameRef = useRef("");
  const prepare = useCallback(
    async (bytes: Uint8Array): Promise<number> => {
      const count = (await pageSizes(bytes)).length;
      if (count > MAX_PAGES) throw new UserError(t("tooManyPages", { name: nameRef.current, count, max: MAX_PAGES }));
      return count;
    },
    [pageSizes, t],
  );
  const { input, error, setError, pick, reset } = usePdfInput(worker, prepare);
  // Each picked file and each set of options gets its own workspace: it never shows an older output.
  const keys = useMemo(() => new WeakMap<object, number>(), []);
  const nextKey = useRef(0);
  const keyOf = (i: object) => {
    if (!keys.has(i)) keys.set(i, ++nextKey.current);
    return keys.get(i);
  };

  const onFile = (file: File) => {
    if (file.size > MAX_MB * 1024 * 1024) {
      reset();
      setError(t("tooLarge", { name: file.name, max: MAX_MB }));
      return;
    }
    nameRef.current = file.name;
    void pick(file);
  };

  return (
    <ToolShell tool="pdfToWord" title={t("seoTitle")} description={t("seoDescription")} path="/pdf-to-word" heading={t("heading")} intro={t("intro")}>
      <ErrorAlert error={worker.initProblem} className="mt-6" />

      <div className="mt-8">
        <DropZone onFile={onFile} error={input ? null : error} engineReady={worker.ready} maxMb={MAX_MB} compact={!!input} />
      </div>
      <WordOptions value={options} onChange={setOptions} />

      {input && <Workspace key={`${keyOf(input)}/${optionsKey(options)}`} input={input} options={options} setError={setError} onStartOver={reset} />}
      {input && <ErrorAlert error={error} onDismiss={() => setError(null)} className="mt-4" />}
    </ToolShell>
  );
}
