import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePdfWorker } from "../hooks/usePdfWorker";
import { downloadBlob } from "../lib/fileHelpers";
import { useLatestRef } from "../hooks/useLatestRef";
import {
  BudgetError,
  decodeToRgba,
  isJpeg,
  jpegPassthrough,
  orientationToTransform,
  readJpegFrame,
  readExifOrientation,
  type ImageInputSpec,
  type ImageLayoutSpec,
} from "../lib/imageInput";
import { mmToPt } from "../lib/geometryJob";
import {
  MAX_IMAGES,
  composeTransform,
  imagesPdfName,
  imagesProblem,
  inputBytesProblem,
  layoutSummary,
  marginProblem,
  pixelBudgetProblem,
  sniffImageType,
  totalSizeProblem,
  turn,
  type Quarter,
} from "../lib/imagesToPdf";
import { HEAD_BYTES, IMAGE_ACCEPT, acceptsImageFile, formatLabel } from "../lib/heic/detect";
import { HeicUnreadableError } from "../lib/heic/client";
import DropZone from "../components/common/DropZone";
import ErrorAlert from "../components/common/ErrorAlert";
import ProgressOverlay from "../components/common/ProgressOverlay";
import SortableGrid from "../components/common/SortableGrid";
import LiveSummary from "../components/stamp/LiveSummary";
import PaperSizeFields, { CUSTOM_PAPER, paperToPt, type PaperChoice } from "../components/geometry/PaperSizeFields";
import { mmSizeLabel } from "../lib/geometryLayout";
import { createUploadQueue } from "./uploadQueue";
import ToolShell from "./ToolShell";
import { ChevronLeft, ChevronRight, RotateCcw, RotateCw, TriangleAlert, X } from "lucide-react";
import { cellButton, focusRing, inputClass, monoLabel, noticeClass, panelClass, primaryButton, secondaryButton } from "../styles/ui";
import { UserError, formatNumber, joinList, useDescribeError, useLocale, useT, type UiError } from "../i18n";

interface ImageItem {
  id: string;
  file: File;
  /** Extra clockwise rotation chosen on the card. */
  rotate: Quarter;
  /** Shown on the card when the browser cannot preview the file ("HEIC"), from its name or its bytes. */
  format: string;
}

type Orientation = ImageLayoutSpec["orientation"];

let nextId = 0;

/** Object URL for a file, revoked when the file changes or the card unmounts. */
function useObjectUrl(file: File): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url;
}

const iconBtn = cellButton;
const icon = { "aria-hidden": true, strokeWidth: 1.5, className: "h-4 w-4" } as const;

const ImageCard = memo(function ImageCard({
  item,
  index,
  total,
  onRotate,
  onMove,
  onRemove,
  locked,
}: {
  item: ImageItem;
  index: number;
  total: number;
  onRotate: (id: string, dir: -1 | 1) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (id: string) => void;
  locked: boolean;
}) {
  const t = useT("imagesToPdf");
  const locale = useLocale();
  const url = useObjectUrl(item.file);
  const name = item.file.name;
  // Most browsers cannot show a HEIC: the card names the format instead (the PDF is still built).
  const [broken, setBroken] = useState(false);
  return (
    <div
      data-testid="image-card"
      className="border border-line bg-surface"
    >
      <div className="relative flex aspect-square items-center justify-center overflow-hidden bg-paper">
        {url && !broken && (
          <img
            src={url}
            alt={item.file.name}
            draggable={false}
            decoding="async"
            loading="lazy"
            onError={() => setBroken(true)}
            className="h-full w-full object-contain transition-transform duration-150"
            style={{ transform: `rotate(${item.rotate}deg)` }}
          />
        )}
        {broken && (
          <span data-testid="image-card-format" className="font-mono text-[11px] uppercase tracking-[0.08em] text-ink-2">
            {item.format}
          </span>
        )}
        <button
          data-no-dnd
          type="button"
          disabled={locked}
          onClick={() => onRemove(item.id)}
          className={`absolute right-2 top-2 z-10 flex h-7 w-7 items-center justify-center border border-line bg-paper text-ink-2 hover:border-danger hover:text-danger disabled:pointer-events-none disabled:opacity-40 ${focusRing}`}
          title={t("removeImage")}
          aria-label={t("removeNamed", { name })}
        >
          <X {...icon} />
        </button>
      </div>
      <div className="flex items-baseline gap-2 border-t border-line px-3 py-2.5">
        <span className="font-mono text-[11px] tracking-[0.08em] text-ink-2">{formatNumber(index + 1, locale, { minimumIntegerDigits: 2 })}</span>
        <p className="truncate text-xs font-medium text-ink">{item.file.name}</p>
      </div>
      <div className="flex h-9 divide-x divide-line border-t border-line">
        <button data-no-dnd type="button" className={iconBtn} onClick={() => onMove(index, index - 1)} disabled={locked || index === 0} aria-label={t("moveEarlierNamed", { name })} title={t("moveEarlier")}>
          <ChevronLeft {...icon} />
        </button>
        <button data-no-dnd type="button" className={iconBtn} disabled={locked} onClick={() => onRotate(item.id, -1)} aria-label={t("rotateLeftNamed", { name })} title={t("rotateLeft")}>
          <RotateCcw {...icon} />
        </button>
        <button data-no-dnd type="button" className={iconBtn} disabled={locked} onClick={() => onRotate(item.id, 1)} aria-label={t("rotateRightNamed", { name })} title={t("rotateRight")}>
          <RotateCw {...icon} />
        </button>
        <button data-no-dnd type="button" className={iconBtn} onClick={() => onMove(index, index + 1)} disabled={locked || index === total - 1} aria-label={t("moveLaterNamed", { name })} title={t("moveLater")}>
          <ChevronRight {...icon} />
        </button>
      </div>
    </div>
  );
});

/** The page tool: Images to PDF, or HEIC to PDF (the same tool with its own title, intro and guide). */
export type ImagesTool = "imagesToPdf" | "heicToPdf";

const PATHS: Record<ImagesTool, string> = { imagesToPdf: "/images-to-pdf", heicToPdf: "/heic-to-pdf" };

export default function ImagesToPdfPage({ tool = "imagesToPdf" }: { tool?: ImagesTool }) {
  const t = useT("imagesToPdf");
  const tHeic = useT("heicToPdf");
  // The page's own title, intro and hint; everything else is shared.
  const page = tool === "heicToPdf" ? tHeic : t;
  const tg = useT("geometry");
  const describe = useDescribeError();
  // Read by the upload queue, which is built once: a language switch must not cancel pending uploads.
  const tRef = useLatestRef(t);
  const describeRef = useLatestRef(describe);
  const worker = usePdfWorker();
  const [items, setItems] = useState<ImageItem[]>([]);
  const [uploadError, setUploadError] = useState<UiError | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  /** HEIC photos left out of the last PDF because they could not be read. */
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const [paper, setPaper] = useState<Exclude<PaperChoice, "same">>("A4");
  const [fit, setFit] = useState(false);
  const [customMm, setCustomMm] = useState<[number, number]>([210, 297]);
  const [orientation, setOrientation] = useState<Orientation>("auto");
  const [marginMm, setMarginMm] = useState(10);
  const [busy, setBusy] = useState(false);
  const [prep, setPrep] = useState<{ progress: number; message: string }>({ progress: 0, message: "" });
  const genRef = useRef(0);
  const busyRef = useRef(false);
  busyRef.current = busy;
  // Leaving the page mid-build supersedes it: no download after unmount.
  useEffect(
    () => () => {
      genRef.current++;
    },
    [],
  );

  const queue = useMemo(
    () =>
      createUploadQueue<{ images: ImageItem[]; skipped: number }>({
        onResult: ({ images, skipped }) => {
          const skippedNote = skipped > 0 ? tRef.current("skipped", { count: skipped }) : "";
          // The room is computed from the latest list; the note is derived from the same pure result.
          setItems((prev) => {
            const room = Math.max(0, MAX_IMAGES - prev.length);
            const over = images.length > room ? tRef.current("onlyFirst", { max: MAX_IMAGES }) : "";
            setUploadError([skippedNote, over].filter(Boolean).join(" ") || null);
            return [...prev, ...images.slice(0, room)];
          });
        },
        onError: (err) => setUploadError(describeRef.current(err)),
        onPending: () => undefined,
      }),
    [tRef, describeRef],
  );
  useEffect(() => () => queue.cancel(), [queue]);

  const handleFiles = useCallback(
    (files: File[]) => {
      if (busyRef.current) {
        setUploadError(t("busyAdding"));
        return;
      }
      queue.enqueue(async () => {
        const images: ImageItem[] = [];
        let skipped = 0;
        for (const file of files) {
          // By MIME type, by .heic/.heif name, else by the leading bytes (HEIC often comes without a type or name).
          const sniffed = sniffImageType(new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer()));
          if (acceptsImageFile(file, sniffed)) {
            images.push({ id: String(++nextId), file, rotate: 0 as Quarter, format: formatLabel(file.name, sniffed) });
          } else skipped++;
        }
        return { images, skipped };
      });
    },
    [queue, t],
  );

  const onRotate = useCallback(
    (id: string, dir: -1 | 1) => setItems((prev) => prev.map((it) => (it.id === id ? { ...it, rotate: turn(it.rotate, dir) } : it))),
    [],
  );
  const onMove = useCallback((from: number, to: number) => {
    setItems((prev) => {
      if (to < 0 || to >= prev.length || from === to) return prev;
      const next = prev.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }, []);
  const onRemove = useCallback((id: string) => setItems((prev) => prev.filter((it) => it.id !== id)), []);

  const clear = () => {
    if (busy) return;
    genRef.current++;
    queue.cancel();
    setItems([]);
    setError(null);
    setUploadError(null);
    setUnreadable([]);
  };

  const pagePt = fit ? "fit" : paperToPt(paper, customMm);
  const problem =
    imagesProblem(items.length, marginMm, t) ??
    (pagePt === null ? t("customSizeHint") : marginProblem(marginMm, pagePt, t));
  const paperLabel = fit ? t("fitToImage") : paper === CUSTOM_PAPER ? mmSizeLabel(customMm, tg) : paper;
  const orientationWord = { auto: tg("wordAuto"), portrait: tg("wordPortrait"), landscape: tg("wordLandscape") };
  const summary = layoutSummary(items.length, paperLabel, orientationWord[fit ? "auto" : orientation], marginMm, t);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || problem || pagePt === null || items.length === 0) return;
    setError(null);
    setUnreadable([]);
    setBusy(true);
    const gen = ++genRef.current;
    try {
      // The files alone must fit the engine's input budget: checked before any is read.
      const sizeProblem = totalSizeProblem(items.map((it) => ({ name: it.file.name, size: it.file.size })), t);
      if (sizeProblem) throw new UserError(sizeProblem);
      const specs: ImageInputSpec[] = [];
      /** Names of the HEIC photos libheif could not read: left out, the other images still make the PDF. */
      const skipped: string[] = [];
      // Bytes handed to the engine so far: JPEG files plus 4 per decoded pixel.
      let usedBytes = 0;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const name = it.file.name;
        // 1-based, as numbered on the cards.
        const label = t("imageLabel", { n: i + 1, name });
        setPrep({ progress: (i / items.length) * 0.8, message: t("reading", { n: i + 1, total: items.length }) });
        let passthrough = false;
        if (isJpeg(new Uint8Array(await it.file.slice(0, 3).arrayBuffer()))) {
          const tooMuch = inputBytesProblem(name, it.file.size, usedBytes, t);
          if (tooMuch) throw new UserError(tooMuch);
          const bytes = new Uint8Array(await it.file.arrayBuffer());
          const frame = readJpegFrame(bytes);
          const tooBig = frame && pixelBudgetProblem(label, frame.width, frame.height, t);
          if (tooBig) throw new UserError(tooBig);
          // 12-bit, lossless and arithmetic-coded JPEGs are decoded below instead.
          if (jpegPassthrough(bytes)) {
            const tf = composeTransform(orientationToTransform(readExifOrientation(bytes)), it.rotate);
            usedBytes += bytes.length;
            specs.push({ kind: "jpeg", bytes, rotate: tf.rotate, flipX: tf.flipX });
            passthrough = true;
          }
        }
        if (!passthrough) {
          let decoded: Awaited<ReturnType<typeof decodeToRgba>>;
          try {
            // Refused before the pixel buffer is allocated.
            decoded = await decodeToRgba(
              it.file,
              (w, h) => pixelBudgetProblem(label, w, h, t) ?? inputBytesProblem(name, w * h * 4, usedBytes, t),
            );
          } catch (err) {
            // A budget refusal carries our own (translated) message.
            if (err instanceof BudgetError) throw new UserError(err.message);
            // A broken HEIC fails alone, unless it was the only image.
            if (err instanceof HeicUnreadableError && items.length > 1) {
              skipped.push(name);
              if (gen !== genRef.current) return;
              continue;
            }
            throw new UserError(t("couldNotRead", { name, error: describeRef.current(err).message }));
          }
          const { width, height, pixels } = decoded;
          const tf = composeTransform({ rotate: 0, flipX: false }, it.rotate);
          usedBytes += pixels.length;
          specs.push({ kind: "rgba", width, height, pixels, rotate: tf.rotate, flipX: tf.flipX });
        }
        if (gen !== genRef.current) return;
      }
      if (specs.length === 0) throw new UserError(t("noneReadable"));
      setPrep({ progress: 0.9, message: t("buildingPdf") });
      const layout: ImageLayoutSpec = { page: pagePt, orientation: fit ? "auto" : orientation, margin: mmToPt(marginMm) };
      const out = await worker.imagesToPdf(specs, layout);
      if (gen !== genRef.current) return;
      downloadBlob(out, imagesPdfName(items.map((it) => it.file.name)));
      setUnreadable(skipped);
    } catch (err) {
      if (gen === genRef.current) setError(describe(err));
    } finally {
      if (gen === genRef.current) setBusy(false);
    }
  };

  return (
    <ToolShell
      tool={tool}
      title={page("seoTitle")}
      description={page("seoDescription")}
      path={PATHS[tool]}
      heading={page("heading")}
      intro={page("intro")}
    >
      <ErrorAlert error={worker.initProblem} className="mt-6" />

      <div className="mt-8">
        <DropZone compact={items.length > 0} multiple onFiles={handleFiles} error={uploadError} accept={IMAGE_ACCEPT} kind="image" hint={page("hint")} />
      </div>

      {items.length > 0 && (
        <form className={panelClass} onSubmit={(e) => void submit(e)}>
          <p className={monoLabel}>
            {t("count", { count: items.length })}
          </p>
          <div className="mt-4">
            <SortableGrid
              items={items}
              onReorder={(from, to) => { if (!busy) onMove(from, to); }}
              label={(it) => it.file.name}
              className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))]"
              renderItem={(it, index) => (
                <ImageCard item={it} index={index} total={items.length} onRotate={onRotate} onMove={onMove} onRemove={onRemove} locked={busy} />
              )}
            />
          </div>

          <div className="mt-6 space-y-4">
            <PaperSizeFields paper={paper} onPaper={(p) => { if (p !== "same") setPaper(p); }} customMm={customMm} onCustomMm={setCustomMm} fit={fit} onFit={setFit} />
            {!fit && (
              <label className="block text-sm text-ink">
                {tg("orientation")}
                <select value={orientation} onChange={(e) => setOrientation(e.target.value as Orientation)} className={inputClass}>
                  <option value="auto">{t("orientationAuto")}</option>
                  <option value="portrait">{tg("portrait")}</option>
                  <option value="landscape">{tg("landscape")}</option>
                </select>
              </label>
            )}
            <label className="block text-sm text-ink">
              {tg("margin")}
              <input type="number" min={0} max={200} value={Number.isFinite(marginMm) ? marginMm : ""}
                onChange={(e) => setMarginMm(e.target.value === "" ? NaN : Number(e.target.value))} className={inputClass} />
            </label>
          </div>

          <LiveSummary text={summary} className="mt-4 text-sm text-ink-2" />
          <ErrorAlert error={problem} className="mt-4" />
          <ErrorAlert error={error} onDismiss={() => setError(null)} className="mt-4" />
          {unreadable.length > 0 && (
            <p role="status" data-testid="heic-skipped" className={`mt-4 flex items-start gap-3 ${noticeClass}`}>
              <TriangleAlert aria-hidden strokeWidth={1.5} className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{t("heicSkipped", { count: unreadable.length, names: joinList(unreadable, ", ", t("listLast")) })}</span>
            </p>
          )}
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="submit" disabled={busy || problem !== null || !worker.ready} className={`flex-1 ${primaryButton}`}>
              {busy ? t("building") : t("create")}
            </button>
            <button type="button" disabled={busy} onClick={clear} className={secondaryButton}>{t("clearAll")}</button>
          </div>
        </form>
      )}

      {busy && (
        <ProgressOverlay progress={prep.progress} message={prep.message} error={null} onDismissError={() => undefined} />
      )}
    </ToolShell>
  );
}
