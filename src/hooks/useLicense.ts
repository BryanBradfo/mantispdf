import { useCallback, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

/** Mirrors the Rust `LicenseStatus` (ADR 03). */
export interface LicenseStatus {
  tier: "pro" | "free";
  status: string;
  key_masked?: string | null;
}

/** Checkout page for Pro, set at build time (`VITE_MANTIS_CHECKOUT_URL`); empty while Pro is not sold. */
export const CHECKOUT_URL: string = import.meta.env.VITE_MANTIS_CHECKOUT_URL?.trim() ?? "";

/**
 * Pro is on sale only when a real checkout page is configured. Until then the desktop app shows no
 * Pro button and no license form: offering something that cannot be bought would mislead.
 */
export const PRO_ON_SALE: boolean = CHECKOUT_URL.startsWith("https://");

// The web build has no backend, so it's treated as a marketing demo: license
// state is irrelevant there (the desktop app is the paid product).
const WEB_STATUS: LicenseStatus = { tier: "free", status: "web" };

/** Fired after an activation or deactivation, so every `useLicense` (home button, settings dialog) refreshes. */
const LICENSE_CHANGED = "mantispdf:license-changed";

/**
 * Frontend view of the backend-enforced license. The backend is the source of
 * truth (ADR 03); this hook only reflects it so the UI can show/hide Pro
 * features. On the web (non-Tauri) it reports a demo "free" status.
 */
export function useLicense() {
  const [status, setStatus] = useState<LicenseStatus>(WEB_STATUS);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!isTauri()) {
      setStatus(WEB_STATUS);
      setLoading(false);
      return;
    }
    try {
      setStatus(await invoke<LicenseStatus>("get_license_status"));
    } catch {
      setStatus({ tier: "free", status: "error" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onChange = () => void refresh();
    window.addEventListener(LICENSE_CHANGED, onChange);
    return () => window.removeEventListener(LICENSE_CHANGED, onChange);
  }, [refresh]);

  /** Activate a key; throws (with the backend's message) on failure. */
  const activate = useCallback(async (key: string): Promise<LicenseStatus> => {
    const s = await invoke<LicenseStatus>("activate_license", { key: key.trim() });
    setStatus(s);
    window.dispatchEvent(new Event(LICENSE_CHANGED));
    return s;
  }, []);

  const deactivate = useCallback(async () => {
    await invoke("deactivate_license");
    window.dispatchEvent(new Event(LICENSE_CHANGED));
  }, [refresh]);

  return {
    status,
    isPro: status.tier === "pro",
    // The Pro button and license form: shown while Pro is on sale, and always to a licensed user.
    offerVisible: PRO_ON_SALE || status.tier === "pro",
    // Pro features are shown on the web demo (showcase) and for licensed desktop
    // users; gated only for an unlicensed desktop app.
    locked: isTauri() && status.tier !== "pro",
    onDesktop: isTauri(),
    loading,
    activate,
    deactivate,
    refresh,
  };
}
