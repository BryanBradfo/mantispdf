import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { formatNumber, useLocale, useT } from "../../i18n";
import { downloadBlob } from "../../lib/fileHelpers";
import { toMarkdown, toPlainText } from "../../lib/markdown/render";
import type { Conversion } from "../../lib/markdown/types";
import MetaItems from "../common/MetaItems";
import ToggleChip from "../common/ToggleChip";
import { monoLabel, noticeClass, primaryButton, secondaryButton } from "../../styles/ui";

/** The preview shows this many characters at most; copy and download always hold the whole text. */
export const PREVIEW_CHARS = 200_000;

export type TextFormat = "markdown" | "text";

interface Props {
  conversion: Conversion;
  /** File name without its .pdf extension. */
  baseName: string;
  /** Extra buttons after Download and Copy (Choose another file). */
  children?: ReactNode;
}

/** Stats, the Markdown / Plain text switch, a read-only preview, Copy and Download. */
export default function MarkdownResult({ conversion, baseName, children }: Props) {
  const t = useT("pdfToMarkdown");
  const locale = useLocale();
  const [format, setFormat] = useState<TextFormat>("markdown");
  const [copied, setCopied] = useState<TextFormat | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const text = useMemo(
    () => (format === "markdown" ? toMarkdown(conversion.blocks) : toPlainText(conversion.blocks)),
    [conversion, format],
  );
  const truncated = text.length > PREVIEW_CHARS;

  const copy = () => {
    setCopyFailed(false);
    const done = navigator.clipboard?.writeText(text);
    if (!done) return setCopyFailed(true);
    done.then(
      () => {
        setCopied(format);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(null), 2000);
      },
      () => setCopyFailed(true),
    );
  };

  const download = () => {
    const ext = format === "markdown" ? "md" : "txt";
    const type = format === "markdown" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8";
    downloadBlob(new TextEncoder().encode(text), `${baseName}.${ext}`, type);
  };

  const pick = (next: TextFormat) => {
    setFormat(next);
    setCopied(null);
    setCopyFailed(false);
  };

  return (
    <div className="mt-6" data-testid="markdown-result">
      <p className={monoLabel} data-testid="markdown-stats">
        <MetaItems className="!justify-start">
          {t("statPages", { count: conversion.pages })}
          {t("statWords", { count: conversion.words })}
          {t("statHeadings", { count: conversion.headings })}
        </MetaItems>
      </p>

      <div className="mt-5 flex flex-wrap items-center gap-3" role="group" aria-labelledby="markdown-format-label">
        <span id="markdown-format-label" className={monoLabel}>
          {t("formatLabel")}
        </span>
        <ToggleChip on={format === "markdown"} onClick={() => pick("markdown")} className="!h-8 !px-3">
          {t("markdown")}
        </ToggleChip>
        <ToggleChip on={format === "text"} onClick={() => pick("text")} className="!h-8 !px-3">
          {t("plainText")}
        </ToggleChip>
      </div>

      <pre
        tabIndex={0}
        aria-label={t("previewLabel")}
        data-testid="markdown-preview"
        className="mt-4 max-h-[28rem] overflow-auto whitespace-pre-wrap break-words border border-line bg-paper p-4 font-mono text-xs leading-relaxed text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink"
      >
        {truncated ? text.slice(0, PREVIEW_CHARS) : text}
      </pre>
      {truncated && (
        <p className={`mt-3 ${noticeClass}`} data-testid="markdown-truncated">
          {t("truncated", { count: formatNumber(PREVIEW_CHARS, locale) })}
        </p>
      )}

      <div className="mt-6 flex flex-wrap gap-3">
        <button type="button" onClick={download} className={primaryButton}>
          {format === "markdown" ? t("downloadMd") : t("downloadTxt")}
        </button>
        <button type="button" onClick={copy} className={`${secondaryButton} gap-2`}>
          {copied === format ? (
            <Check aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
          ) : (
            <Copy aria-hidden="true" strokeWidth={1.5} className="h-4 w-4" />
          )}
          <span aria-live="polite">{copied === format ? t("copied") : t("copy")}</span>
        </button>
        {children}
      </div>
      {copyFailed && (
        <p role="alert" className="mt-3 text-sm text-ink-2">
          {t("copyFailed")}
        </p>
      )}
    </div>
  );
}
