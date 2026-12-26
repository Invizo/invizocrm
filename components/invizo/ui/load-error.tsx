"use client";

import { useT } from "@/lib/i18n/client";

/**
 * Stands in for a list or a set of figures whose request failed, so a failed load never reads as "you have none".
 * It replaces the content rather than sitting above it: old rows under new filters would be wrong too.
 */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const t = useT("common");
  return (
    <div role="alert" className="shell-load-error">
      <p>{message}</p>
      <button type="button" className="shell-btn" onClick={onRetry}>
        {t("retry")}
      </button>
    </div>
  );
}
