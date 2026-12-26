"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import styles from "./help.module.css";

type Props = { workspaceSlug: string; websiteSlug: string; websiteName: string; articleId: string };

export function ArticleFeedback({ workspaceSlug, websiteSlug, websiteName, articleId }: Props) {
  const t = useT("help");
  const [state, setState] = useState<"idle" | "sending" | "done" | "failed">("idle");

  async function send(helpful: boolean) {
    setState("sending");
    const response = await fetch("/api/help/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceSlug, websiteSlug, articleId, helpful }),
    }).catch(() => null);
    setState(response?.ok ? "done" : "failed");
  }

  if (state === "done")
    return (
      <div className={styles.feedback}>
        <p role="status">{t("thanks", { name: websiteName })}</p>
      </div>
    );
  return (
    <div className={styles.feedback}>
      <p>{t("helpful")}</p>
      <div className={styles.feedbackAnswers}>
        <button type="button" disabled={state === "sending"} onClick={() => send(true)}>
          {t("yes")}
        </button>
        <button type="button" disabled={state === "sending"} onClick={() => send(false)}>
          {t("no")}
        </button>
      </div>
      {state === "failed" ? (
        <span role="alert" className={styles.muted}>
          {t("notSent")}
        </span>
      ) : null}
    </div>
  );
}
