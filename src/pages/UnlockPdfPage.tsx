import { useState } from "react";
import { usePdfWorker } from "../hooks/usePdfWorker";
import { downloadBlob } from "../lib/fileHelpers";
import DropZone from "../components/common/DropZone";
import ErrorAlert from "../components/common/ErrorAlert";
import ToolShell from "./ToolShell";
import { fileMeta, inputClass, panelClass, primaryButton, secondaryButton } from "../styles/ui";
import { baseName, usePdfInput } from "./usePdfInput";
import { useT } from "../i18n";

export default function UnlockPdfPage() {
  const t = useT("unlock");
  const tc = useT("common");
  const worker = usePdfWorker();
  const { input, error, setError, busy, pick, reset, run } = usePdfInput(worker);
  const [password, setPassword] = useState("");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input || busy) return;
    void run(
      () => worker.unlockPdf(input.bytes, password),
      (out) => {
        downloadBlob(out, `${baseName(input.file)}_unlocked.pdf`);
        setPassword("");
      },
    );
  };

  return (
    <ToolShell
      tool="unlock"
      title={t("seoTitle")}
      description={t("seoDescription")}
      path="/unlock"
      heading={t("heading")}
      intro={t("intro")}
    >
      <ErrorAlert error={worker.initProblem} className="mt-6" />

      {!input && (
        <div className="mt-8">
          <DropZone engineReady={worker.ready} onFile={(f) => { setPassword(""); void pick(f); }} error={error} />
        </div>
      )}

      {input && (
        <form className={panelClass} onSubmit={submit}>
          <p className={fileMeta}>{input.file.name}</p>
          <label className="mt-4 block text-sm text-ink">
            {t("password")}
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              className={inputClass}
            />
          </label>
          <ErrorAlert error={error} onDismiss={() => setError(null)} className="mt-4" />
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="submit" disabled={busy} className={`flex-1 ${primaryButton}`}>
              {busy ? t("unlocking") : t("submit")}
            </button>
            <button type="button" onClick={() => { reset(); setPassword(""); }} className={secondaryButton}>
              {tc("chooseAnother")}
            </button>
          </div>
        </form>
      )}
    </ToolShell>
  );
}
