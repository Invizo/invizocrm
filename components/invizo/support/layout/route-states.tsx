"use client";

import { useT } from "@/lib/i18n/client";

/** The two states a support page has besides its content: still loading, and failed to load. */
export function PageLoading({ label }: { label: string }) {
  const t = useT("support");
  return (
    <p role="status" className="support-muted">
      {t("layoutLoading", { label })}
    </p>
  );
}

export function PageFailed({ label, onRetry }: { label: string; onRetry: () => void }) {
  const t = useT("support");
  const c = useT("common");
  return (
    <div role="alert" className="support-card">
      <p className="support-muted">{t("layoutLoadFailed", { label })}</p>
      <div className="support-btn-row">
        <button type="button" className="shell-btn" onClick={onRetry}>
          {c("retry")}
        </button>
      </div>
    </div>
  );
}
