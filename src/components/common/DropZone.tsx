import MetaItems from "./MetaItems";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Trans, useT, type UiError } from "../../i18n";
import { FileUp } from "lucide-react";
import ErrorText from "./ErrorText";
import PixelIcon from "../brand/PixelIcon";
import PageDropOverlay from "./PageDropOverlay";
import { PAGE_ICONS } from "../../lib/pixelIcons";
import {
  pageDragActive,
  pageDropLeader,
  pageHasSeveralDropTargets,
  registerPageDropTarget,
  subscribePageDrop,
  type PageDropTarget,
} from "./pageDrop";
import { primaryButtonLarge } from "../../styles/ui";
import { hasHandoff, takeHandoff } from "../../lib/handoff";
import { useToolPage } from "./toolContext";

interface DropZoneProps {
  onFile?: (file: File) => void;
  onFiles?: (files: File[]) => void;
  multiple?: boolean;
  error: UiError | null;
  /** File input accept filter; defaults to PDFs. */
  accept?: string;
  /** What the prompt asks for (default PDFs); `hint` overrides the line under it ("PDF files"). */
  kind?: "pdf" | "image" | "document" | "spreadsheet" | "presentation";
  hint?: string;
  /** The tool's real size limit in MB, shown in the default PDF hint ("PDF files", "up to 64 MB" as separate items). */
  maxMb?: number;
  /**
   * The PDF engine can take the file now. Exposed as `data-engine-ready="true"` on the file input
   * (tests wait for it instead of retrying the upload); undefined when the page does not say.
   * While `false`, files dropped or pasted anywhere on the page are held and opened once it is ready,
   * and files handed over from the home page wait for it too.
   */
  engineReady?: boolean;
  /** A slim one-line frame, for adding more files once some are loaded. */
  compact?: boolean;
  /** Overrides the button face and the line under it (the home page's universal zone). */
  chooseLabel?: string;
  promptLabel?: string;
  /**
   * Which of the files handed over from the home page this zone takes (Compare: 0 = Original,
   * 1 = Modified). Without it the zone takes them all (a single-file zone keeps the first).
   */
  handoffSlot?: number;
}

/** The home's white primary button, drawn on a span (the zone is the one control); paper on ink while dragging. */
const buttonFace = (dragging: boolean) => `${primaryButtonLarge(dragging)} pointer-events-none group-hover:opacity-85`;

export default function DropZone({
  onFile,
  onFiles,
  multiple,
  error,
  accept = ".pdf,application/pdf",
  kind = "pdf",
  hint,
  maxMb,
  engineReady,
  compact = false,
  chooseLabel,
  promptLabel,
  handoffSlot,
}: DropZoneProps) {
  const t = useT("common");
  const [over, setOver] = useState(false);
  const labelRef = useRef<HTMLLabelElement>(null);

  const deliver = useCallback(
    (files: File[]) => {
      if (multiple && onFiles) {
        if (files.length > 0) onFiles(files);
      } else if (onFile) {
        const file = files[0];
        if (file) onFile(file);
      }
    },
    [onFile, onFiles, multiple],
  );

  const deliverRef = useRef(deliver);
  useEffect(() => {
    deliverRef.current = deliver;
  }, [deliver]);
  const ready = engineReady !== false;
  const readyRef = useRef(ready);
  /** Files dropped or pasted on the page before the engine was ready: opened as soon as it is. */
  const held = useRef<File[] | null>(null);
  useEffect(() => {
    readyRef.current = ready;
    if (!ready || !held.current) return;
    const files = held.current;
    held.current = null;
    deliverRef.current(files);
  }, [ready]);
  // Page drops and pastes: always taken (never left to the browser, which would open the file in place
  // of the app), held while the engine starts.
  const pageDeliver = useCallback((files: File[]) => {
    if (readyRef.current) deliverRef.current(files);
    else held.current = files;
  }, []);

  // Drop anywhere: every mounted zone registers; the first one on the page shows the overlay.
  const [target] = useState<PageDropTarget>(() => ({ el: null, deliver: (files) => pageDeliver(files) }));
  useEffect(() => {
    target.el = labelRef.current;
    return registerPageDropTarget(target);
  }, [target]);

  // Files handed over from the home page: taken once the engine can read them and delivered exactly
  // like a drop (same checks, same errors). Taken a tick later, so a component remount in between
  // (React StrictMode in development) cannot cancel the work started for them.
  const toolPage = useToolPage();
  useEffect(() => {
    if (!ready || !toolPage || !hasHandoff(toolPage.tool, handoffSlot)) return;
    const timer = setTimeout(() => {
      const files = takeHandoff(toolPage.tool, handoffSlot);
      if (!files) return;
      const single = !multiple || !onFiles;
      if (single && files.length > 1) toolPage.onFirstOnly(files[0].name, files.length - 1);
      deliverRef.current(single ? files.slice(0, 1) : files);
    }, 0);
    return () => clearTimeout(timer);
    // Once per mount and engine start: the props are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, toolPage, handoffSlot]);

  const leads = useSyncExternalStore(subscribePageDrop, () => pageDropLeader() === target, () => false);
  const several = useSyncExternalStore(subscribePageDrop, pageHasSeveralDropTargets, () => false);
  const pageDrag = useSyncExternalStore(subscribePageDrop, pageDragActive, () => false);
  // Files over this zone, or (several zones, no overlay) files anywhere over the page: show it as a target.
  const dragging = over || (several && pageDrag);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setOver(false);
      deliver(Array.from(e.dataTransfer.files));
    },
    [deliver],
  );

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      deliver(Array.from(e.target.files ?? []));
      // Reset so the same file(s) can be re-selected
      e.target.value = "";
    },
    [deliver],
  );

  const image = kind === "image";
  const office = kind === "document" ? "Document" : kind === "spreadsheet" ? "Spreadsheet" : kind === "presentation" ? "Presentation" : undefined;
  const kindHint = t(office ? `dropHint${office}` : "dropHintPdf");
  const hintText = hint ?? (maxMb ? (
    <MetaItems>
      {kindHint}
      {t("dropHintMax", { max: maxMb })}
    </MetaItems>
  ) : kindHint);

  return (
    <div>
      <label
        ref={labelRef}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={handleDrop}
        data-dragging={dragging ? "true" : undefined}
        className={`group flex cursor-pointer items-center justify-center border border-dashed px-6 text-center has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ink has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-paper ${
          compact ? "flex-wrap gap-x-4 gap-y-1 py-5" : "min-h-[220px] flex-col py-10 sm:min-h-[320px]"
        } ${
          dragging ? "border-ink bg-ink text-paper" : "border-line-strong bg-paper text-ink hover:border-ink"
        }`}
      >
        {compact ? (
          <>
            <FileUp aria-hidden="true" strokeWidth={1.5} className="h-5 w-5" />
            <p className="text-sm">
              <Trans
                ns="common"
                k={office ? `drop${office}` : image ? (multiple ? "dropImages" : "dropImage") : multiple ? "dropPdfs" : "dropPdf"}
                components={{ browse: (c) => <span className="underline decoration-1 underline-offset-4">{c}</span> }}
              />
            </p>
          </>
        ) : (
          <>
            <PixelIcon icon={PAGE_ICONS.fileUp} className="mb-6 h-12 w-12 sm:h-16 sm:w-16" />
            <span data-testid="drop-button" className={buttonFace(dragging)}>
              {chooseLabel ?? t(office ? `dropChoose${office}` : image ? (multiple ? "dropChooseImages" : "dropChooseImage") : multiple ? "dropChoosePdfs" : "dropChoosePdf")}
            </span>
            <span className={`mt-3 block text-sm ${dragging ? "text-paper" : "text-ink-2"}`}>
              {promptLabel ?? t(office ? `dropOr${office}` : multiple ? "dropOrMany" : image ? "dropOrImage" : "dropOrPdf")}
            </span>
          </>
        )}
        <p className={`${compact ? "" : "mt-5 "}font-mono text-[11px] uppercase tracking-[0.08em] ${dragging ? "text-paper" : "text-ink-2"}`}>
          {hintText}
        </p>
        <input
          data-engine-ready={engineReady ? "true" : undefined}
          type="file"
          accept={accept}
          multiple={multiple}
          onChange={handleChange}
          onKeyDown={(e) => {
            // Space opens the picker natively; make Enter do the same in every browser.
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.click();
            }
          }}
          className="sr-only"
        />
      </label>
      {leads && <PageDropOverlay onFiles={pageDeliver} overlay={!several} />}
      {error && (
        <div className="mt-3 text-center text-sm font-medium text-danger">
          <ErrorText error={error} />
        </div>
      )}
    </div>
  );
}
