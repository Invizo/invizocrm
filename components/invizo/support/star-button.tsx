"use client";

import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/client";
import { useOptimistic, useState, useTransition } from "react";

/** Stars or unstars a conversation for this member only. The star changes at once and goes back if saving fails. */
export function StarButton({
  websiteId,
  ticketId,
  starred,
  subject,
  className,
}: {
  websiteId: number;
  ticketId: string;
  starred: boolean;
  subject: string;
  className?: string;
}) {
  const t = useT("support");
  const router = useRouter();
  const [shown, showStarred] = useOptimistic(starred);
  const [saving, startSaving] = useTransition();
  const [failed, setFailed] = useState(false);

  function toggle() {
    startSaving(async () => {
      showStarred(!starred);
      setFailed(false);
      const res = await fetch(`/api/support/tickets/${ticketId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ websiteId, starred: !starred }),
      }).catch(() => null);
      if (!res?.ok) return setFailed(true);
      startSaving(() => router.refresh());
    });
  }

  const label = shown ? t("starRemove") : t("starAdd");
  return (
    <>
      <button
        type="button"
        className={`support-star${className ? ` ${className}` : ""}`}
        aria-pressed={shown}
        aria-label={t("starLabel", { action: label, subject })}
        title={failed ? t("starFailed") : label}
        data-failed={failed || undefined}
        disabled={saving}
        onClick={toggle}
      >
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill={shown ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />
        </svg>
      </button>
      {failed ? (
        <span role="alert" className="sr-only">
          {t("starFailed")}
        </span>
      ) : null}
    </>
  );
}
