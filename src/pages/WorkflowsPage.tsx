import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowLeft, Info } from "lucide-react";
import { PageSEO } from "../components/seo/PageSEO";
import PixelIcon from "../components/brand/PixelIcon";
import DecodeText from "../components/common/DecodeText";
import DropZone from "../components/common/DropZone";
import ErrorAlert from "../components/common/ErrorAlert";
import ToolGuide from "../components/guide/ToolGuide";
import WorkflowTable, { type WorkflowRow } from "../components/workflows/WorkflowTable";
import WorkflowEditor from "../components/workflows/WorkflowEditor";
import { RunProgress, RunResult, type ProgressState, type ResultSummary } from "../components/workflows/RunPanels";
import { formatBytes, useDescribeError, useDictionary, useLocale, useT, type UiError } from "../i18n";
import { usePdfWorker } from "../hooks/usePdfWorker";
import { downloadBlob } from "../lib/fileHelpers";
import { buildZip } from "../lib/downloadZip";
import { IMAGE_ACCEPT, hasHeicExtension } from "../lib/heic/detect";
import { claimHandoff, releaseHandoff, takeHandoff } from "../lib/handoff";
import { PAGE_ICONS } from "../lib/pixelIcons";
import { accepts, firstStepProblem, type WorkflowStep } from "../lib/workflows/model";
import { PRESET_IDS, isPresetId, presetStepIds, presetSteps, presetTools, type PresetId } from "../lib/workflows/presets";
import { StepFailed, WorkflowCancelled, baseNameOf, runWorkflow, type RunOutput } from "../lib/workflows/runner";
import { addSaved, browserStore, deleteSaved, loadSaved, type SavedWorkflow } from "../lib/workflows/saved";
import { stepDef, stepProblem, type StepServices, type Tr } from "../lib/workflows/steps";
import { workflowsJsonLd } from "../seo/structuredData";
import { fileMeta, monoLabel, noticeClass, primaryButtonLarge, secondaryButton } from "../styles/ui";

type Opened = { kind: "preset"; id: PresetId } | { kind: "saved"; id: string } | { kind: "custom" };

type Phase =
  | { kind: "edit" }
  | { kind: "running"; progress: ProgressState }
  | { kind: "done"; summary: ResultSummary; output: RunOutput; fileName: string; zip: Uint8Array | null };

const isPdfName = (f: File) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
const isImageName = (f: File) => f.type.startsWith("image/") || hasHeicExtension(f.name) || /\.(jpe?g|png|webp|gif|bmp|tiff?)$/i.test(f.name);

/** Browser services of the steps: OCR and pdf.js load only when a step needs them. */
const services = (describe: (err: unknown) => string): StepServices => ({
  recognise: async (o) => {
    const { recogniseDocument } = await import("../lib/ocr/document");
    // A cancel stops the OCR workers at once (a page in flight too).
    let engine: { terminate: () => Promise<void> | void } | null = null;
    const stop = () => void engine?.terminate();
    o.signal?.addEventListener("abort", stop);
    try {
      return await recogniseDocument({
        ...o,
        onEngine: (e) => {
          engine = e;
          if (o.signal?.aborted) stop();
        },
      });
    } finally {
      o.signal?.removeEventListener("abort", stop);
    }
  },
  openPdf: async (bytes) => {
    const { pdfjs } = await import("../lib/pdf");
    const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    return { doc, close: () => void doc.destroy() };
  },
  describe,
});

export default function WorkflowsPage() {
  const t = useT("workflows");
  const locale = useLocale();
  const dict = useDictionary();
  const tr: Tr = {
    locale,
    wf: t,
    stamp: useT("stamp"),
    watermark: useT("watermark"),
    images: useT("imagesToPdf"),
    pages: useT("pages"),
    ocr: useT("ocr"),
    bates: useT("bates"),
  };
  const trRef = useRef(tr);
  trRef.current = tr;
  const describe = useDescribeError();
  const worker = usePdfWorker();
  const [params] = useSearchParams();

  const [saved, setSaved] = useState<SavedWorkflow[]>([]);
  const [opened, setOpened] = useState<{ which: Opened; name: string; steps: WorkflowStep[]; open: string[]; seq: number } | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [handed, setHanded] = useState(0);
  const [fileError, setFileError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "edit" });
  const [runError, setRunError] = useState<{ title: string; error: UiError } | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const panelHeading = useRef<HTMLHeadingElement>(null);

  // Saved workflows live in this browser only (read after mount: nothing on the server render).
  useEffect(() => setSaved(loadSaved(browserStore(), trRef.current)), []);

  const open = useCallback((which: Opened, name: string, steps: WorkflowStep[]) => {
    abortRef.current?.abort();
    abortRef.current = null;
    const tr = trRef.current;
    setOpened((cur) => ({
      which,
      name,
      steps,
      // Steps that need something typed (a password, the words to redact) start open.
      open: steps.filter((s) => stepProblem(s.id, s.settings, tr) !== null).map((s) => s.key),
      seq: (cur?.seq ?? 0) + 1,
    }));
    setPhase({ kind: "edit" });
    setRunError(null);
    setCancelled(false);
  }, []);

  const openPreset = useCallback((id: PresetId) => open({ kind: "preset", id }, trRef.current.wf(`preset.${id}`), presetSteps(id, trRef.current)), [open]);

  // Files handed over from the home page's drop zone (in memory), and a preset named in the URL.
  useEffect(() => {
    claimHandoff("workflows");
    const handedFiles = takeHandoff("workflows");
    if (handedFiles) {
      setFiles(handedFiles);
      setHanded(handedFiles.length);
    }
    return () => releaseHandoff("workflows");
  }, []);
  const presetParam = params.get("preset");
  useEffect(() => {
    if (isPresetId(presetParam)) openPreset(presetParam);
  }, [presetParam, openPreset]);

  // The panel takes focus when a workflow opens.
  useEffect(() => {
    if (!opened) return;
    panelHeading.current?.focus();
    panelHeading.current?.scrollIntoView?.({ block: "start" });
  }, [opened?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // A run in progress stops with the page; leaving mid-run warns first.
  useEffect(() => () => abortRef.current?.abort(), []);
  const running = phase.kind === "running";
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const steps = opened?.steps ?? [];
  const accept = accepts(steps);
  const usable = files.filter(accept === "images" ? isImageName : isPdfName);
  const stepIssue = firstStepProblem(steps, tr);
  const problem =
    steps.length === 0 ? t("emptyChain")
    : stepIssue ? t("fixStep", { n: stepIssue.index + 1, name: t(`step.${steps[stepIssue.index].id}`), problem: stepIssue.problem })
    : usable.length === 0 ? t("needFiles")
    : accept === "pdf" && usable.length > 1 ? t("onlyOnePdf")
    : null;

  const addFiles = (picked: File[]) => {
    const ok = accept === "images" ? isImageName : isPdfName;
    const bad = picked.filter((f) => !ok(f));
    setFileError(bad.length > 0 ? bad.map((f) => (accept === "images" ? t("notImage", { name: f.name }) : t("notPdf", { name: f.name }))).join(" ") : null);
    const good = picked.filter(ok);
    setHanded(0);
    setFiles((cur) => (accept === "pdf" ? good.slice(0, 1) : [...cur.filter(ok), ...good]));
  };

  const run = async () => {
    if (!opened || problem || phase.kind === "running") return;
    const abort = new AbortController();
    abortRef.current = abort;
    const runFiles = [...usable];
    const which = opened;
    // Opening another workflow, going back or deleting this one detaches the run (abortRef moves on):
    // from then on it must not touch the page. Cancel keeps it attached, to say it was cancelled.
    const attached = () => abortRef.current === abort;
    /** False when the run must stop here (detached, or cancelled: then it says so). */
    const goOn = () => {
      if (!attached()) return false;
      if (!abort.signal.aborted) return true;
      setCancelled(true);
      setPhase({ kind: "edit" });
      return false;
    };
    setRunError(null);
    setCancelled(false);
    setPhase({ kind: "running", progress: { current: 0, fraction: null } });
    try {
      const result = await runWorkflow(which.steps, runFiles, {
        engine: worker,
        tr: trRef.current,
        services: services((err) => describe(err).message),
        signal: abort.signal,
        onEvent: (e) => {
          if (!attached()) return;
          if (e.type === "step-start") setPhase({ kind: "running", progress: { current: e.index, fraction: null } });
          else if (e.type === "step-progress") setPhase((p) => (p.kind === "running" && p.progress.current === e.index ? { kind: "running", progress: { current: e.index, fraction: e.fraction } } : p));
        },
      });
      if (!goOn()) return;
      const base = baseNameOf(runFiles);
      const before = runFiles.reduce((sum, f) => sum + f.size, 0);
      const notes = result.warnings.map((w) => t("fixStep", { n: w.index + 1, name: t(`step.${which.steps[w.index].id}`), problem: w.text }));
      if (result.output.kind === "pdf") {
        const bytes = result.output.bytes;
        // An encrypted result cannot be opened here without its password: no page count then.
        const pages = await worker.countPages(bytes).catch(() => null);
        if (!goOn()) return;
        setPhase({
          kind: "done",
          output: result.output,
          fileName: `${base}_workflow.pdf`,
          zip: null,
          summary: { name: which.name, before, after: bytes.length, pages, parts: null, notes },
        });
      } else {
        const zip = await buildZip(result.output.parts);
        if (!goOn()) return;
        setPhase({
          kind: "done",
          output: result.output,
          fileName: `${base}_workflow.zip`,
          zip,
          summary: { name: which.name, before, after: zip.length, pages: null, parts: result.output.parts.length, notes },
        });
      }
    } catch (err) {
      if (!goOn()) return;
      if (err instanceof StepFailed) {
        setRunError({ title: t("failed", { n: err.index + 1, name: t(`step.${err.step}`) }), error: describe(err.cause) });
      } else if (!(err instanceof WorkflowCancelled)) {
        setRunError({ title: "", error: describe(err) });
      }
      setPhase({ kind: "edit" });
    } finally {
      if (abortRef.current === abort) abortRef.current = null;
    }
  };

  /** Stops the run (if any) and detaches it: it will not touch the page again. */
  const detachRun = () => {
    abortRef.current?.abort();
    abortRef.current = null;
  };

  const cancel = () => abortRef.current?.abort();

  const download = () => {
    if (phase.kind !== "done") return;
    if (phase.zip) downloadBlob(phase.zip, phase.fileName, "application/zip");
    else if (phase.output.kind === "pdf") downloadBlob(phase.output.bytes, phase.fileName);
  };

  const again = () => {
    setFiles([]);
    setHanded(0);
    setFileError(null);
    setPhase({ kind: "edit" });
  };

  const back = () => {
    detachRun();
    setOpened(null);
    setPhase({ kind: "edit" });
    setRunError(null);
    setCancelled(false);
    document.getElementById("workflows-heading")?.focus();
  };

  const save = (name: string) => {
    if (!opened) return;
    setSaved((list) => addSaved(browserStore(), list, name, opened.steps));
  };

  const isOpen = (which: Opened) =>
    opened !== null && opened.which.kind === which.kind && ("id" in which ? "id" in opened.which && opened.which.id === which.id : true);

  const presetRows: WorkflowRow[] = PRESET_IDS.map((id) => ({
    key: id,
    name: t(`preset.${id}`),
    steps: presetStepIds(id),
    current: isOpen({ kind: "preset", id }),
    onStart: () => openPreset(id),
  }));
  const savedRows: WorkflowRow[] = saved.map((w) => ({
    key: w.id,
    name: w.name,
    steps: w.steps.map((s) => s.id),
    current: isOpen({ kind: "saved", id: w.id }),
    onStart: () => open({ kind: "saved", id: w.id }, w.name, w.steps.map((s) => ({ ...s, key: `${s.key}-${Date.now()}` }))),
    onDelete: () => {
      setSaved((list) => deleteSaved(browserStore(), list, w.id));
      // Deleting the open workflow closes it like "All workflows" (a run in progress stops).
      if (isOpen({ kind: "saved", id: w.id })) back();
    },
  }));
  const customRow: WorkflowRow = {
    key: "custom",
    name: t("custom"),
    steps: [],
    current: isOpen({ kind: "custom" }),
    onStart: () => open({ kind: "custom" }, t("custom"), []),
  };

  const jsonLd = useMemo(() => workflowsJsonLd(dict, locale), [dict, locale]);
  const related = useMemo(() => presetTools(), []);
  const firstRole = steps[0] ? stepDef(steps[0].id).role : null;

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16 pt-8 sm:px-8 sm:pt-12">
      <PageSEO title={t("seoTitle")} description={t("seoDescription")} path="/workflows" jsonLd={jsonLd} />
      <p data-testid="workflows-eyebrow" className="eyebrow flex items-center gap-2.5">
        <PixelIcon icon={PAGE_ICONS.workflows} className="h-4 w-4 text-ink" />
        <span>{t("eyebrow")}</span>
      </p>
      <h1 id="workflows-heading" tabIndex={-1} className="mt-5 font-display text-[2.75rem] font-light leading-[0.95] tracking-[-0.02em] text-ink focus:outline-none sm:text-6xl">
        <DecodeText text={t("heading")} trigger="mount" />
      </h1>
      <p className="mt-4 max-w-2xl leading-relaxed text-ink-2">{t("intro")}</p>
      <ErrorAlert error={worker.initProblem} className="mt-6" />
      {handed > 0 && !opened && (
        <p role="status" data-testid="workflows-handed" className={`mt-6 flex gap-3 ${noticeClass}`}>
          <Info aria-hidden="true" strokeWidth={1.5} className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{t("handed", { count: handed })}</span>
        </p>
      )}

      <div className="mt-12">
        <WorkflowTable presets={presetRows} saved={savedRows} custom={customRow} />
      </div>

      {opened && (
        <section data-testid="workflow-panel" aria-labelledby="workflow-panel-title" className="mt-12 scroll-mt-6 border-t border-line-strong pt-10">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className={monoLabel}>{opened.which.kind === "custom" ? t("editing") : opened.which.kind === "saved" ? t("saved") : t("presets")}</p>
              <h2
                id="workflow-panel-title"
                ref={panelHeading}
                tabIndex={-1}
                className="mt-2 scroll-mt-6 break-words font-display text-4xl font-light leading-tight tracking-[-0.01em] text-ink focus:outline-none sm:text-5xl"
              >
                {opened.name}
              </h2>
            </div>
            <button type="button" onClick={back} className={`${secondaryButton} shrink-0 gap-2`}>
              <ArrowLeft aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
              {t("back")}
            </button>
          </div>

          {phase.kind === "running" && (
            <RunProgress name={opened.name} steps={opened.steps.map((s) => s.id)} progress={phase.progress} onCancel={cancel} />
          )}
          {phase.kind === "done" && <RunResult result={phase.summary} onDownload={download} onAgain={again} onBack={back} />}

          {phase.kind === "edit" && (
            <>
              <p className="mt-3 max-w-2xl text-sm text-ink-2">{t("editHint")}</p>
              {cancelled && (
                <p role="status" className={`mt-6 ${noticeClass}`}>
                  {t("cancelled")}
                </p>
              )}
              {runError && (
                <div role="alert" data-testid="workflow-error" className="mt-6">
                  {runError.title && <p className="mb-2 text-sm text-danger">{runError.title}</p>}
                  <ErrorAlert error={runError.error} onDismiss={() => setRunError(null)} />
                </div>
              )}
              <div className="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-12">
                <div className="min-w-0 lg:col-span-7">
                  <WorkflowEditor
                    key={opened.seq}
                    steps={opened.steps}
                    onSteps={(next) => setOpened((cur) => (cur ? { ...cur, steps: next } : cur))}
                    tr={tr}
                    initiallyOpen={opened.open}
                    onSave={save}
                  />
                </div>
                <div className="min-w-0 lg:col-span-5">
                  <p className={monoLabel}>{t("filesTitle")}</p>
                  <div className="mt-3">
                    <DropZone
                      key={accept}
                      engineReady={worker.ready}
                      multiple={accept !== "pdf"}
                      onFiles={addFiles}
                      onFile={(f) => addFiles([f])}
                      error={fileError}
                      accept={accept === "images" ? IMAGE_ACCEPT : ".pdf,application/pdf"}
                      kind={accept === "images" ? "image" : "pdf"}
                      compact={usable.length > 0}
                    />
                  </div>
                  {usable.length > 0 && (
                    <div className="mt-4">
                      <ul data-testid="workflow-files" className="divide-y divide-line border border-line">
                        {usable.map((f, i) => (
                          <li key={`${f.name}-${i}`} className="flex items-center justify-between gap-3 px-3 py-2">
                            <span className="min-w-0 truncate text-sm text-ink">{f.name}</span>
                            <span className={`shrink-0 ${fileMeta}`}>{formatBytes(f.size, locale)}</span>
                          </li>
                        ))}
                      </ul>
                      <button
                        type="button"
                        onClick={() => {
                          setFiles([]);
                          setHanded(0);
                          setFileError(null);
                        }}
                        className={`mt-3 ${secondaryButton}`}
                      >
                        {t("chooseOther")}
                      </button>
                    </div>
                  )}
                  {firstRole === "input" && <p className="mt-3 text-xs text-ink-2">{t(`about.${steps[0].id}`)}</p>}
                  <button type="button" onClick={() => void run()} disabled={problem !== null || !worker.ready} className={`mt-6 w-full ${primaryButtonLarge()}`}>
                    {t("run")}
                  </button>
                  {problem && (
                    <p data-testid="workflow-problem" className="mt-2 text-sm text-ink-2">
                      {problem}
                    </p>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      )}

      <ToolGuide tool="workflows" related={related} />
    </div>
  );
}
