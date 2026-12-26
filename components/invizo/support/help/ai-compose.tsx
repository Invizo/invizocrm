"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";

type Article = { title: string; body: string };

/** Asks the AI for a draft and writes it into the editor. What was there before can be brought back. */
export function AiCompose({
  websiteId,
  title,
  body,
  writing,
  onWrite,
  locked = false,
}: {
  websiteId: number;
  /** The plan has no AI-assisted support. */ locked?: boolean;
  title: string;
  body: string;
  /** The draft is still being written into the editor. */ writing: boolean;
  onWrite: (article: Article, stream: boolean) => void;
}) {
  const t = useT("supportAdmin");
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [last, setLast] = useState<{ before: Article; written: Article } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The article as it is when the draft arrives, not as it was when the draft was asked for.
  const now = useRef({ title, body });
  useEffect(() => {
    now.current = { title, body };
  });
  const written = Boolean(body.trim());
  // Once the author has edited the draft, going back would throw that work away.
  const canUndo = last !== null && last.written.body === body && last.written.title === title;

  async function write() {
    if (!instruction.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/support/help/compose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ websiteId, instruction, title, body }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return setError(data.error ?? t("composeFailed"));
      const before = now.current;
      // A title the author chose is kept.
      const next = { title: before.title.trim() ? before.title : data.title, body: data.body };
      setLast({ before, written: next });
      setInstruction("");
      onWrite(next, true);
    } catch {
      setError(t("composeFailed"));
    } finally {
      setBusy(false);
    }
  }

  function undo() {
    if (!last) return;
    onWrite(last.before, false);
    setLast(null);
  }

  if (locked) {
    return (
      <div className="support-btn-row">
        <button type="button" className="shell-btn" disabled aria-describedby="ai-compose-locked">
          {t("composeButton")}
        </button>
        <span className="support-chip" data-tone="info">
          Starter
        </span>
        <span id="ai-compose-locked" className="support-muted">
          {rich(t("composeLocked"), {
            link: (words) => (
              <Link href="/settings/billing" className="support-link">
                {words}
              </Link>
            ),
          })}
        </span>
      </div>
    );
  }
  if (!open) {
    return (
      <div className="support-btn-row">
        <button type="button" className="shell-btn" onClick={() => setOpen(true)}>
          {t("composeButton")}
        </button>
      </div>
    );
  }
  return (
    <div className="support-compose">
      <label className="support-field">
        {written ? t("composeAskChange") : t("composeAskCover")}
        <textarea
          className="support-input"
          rows={3}
          maxLength={1000}
          autoFocus
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder={written ? t("composePhChange") : t("composePhCover")}
        />
      </label>
      <p className="support-muted">
        {written ? t("composeReplaces") : ""}
        {t("composeSentToAi")}
      </p>
      <div className="support-btn-row">
        <button
          type="button"
          className="shell-btn"
          data-variant="primary"
          disabled={busy || writing || !instruction.trim()}
          onClick={() => void write()}
        >
          {busy || writing ? t("composeWriting") : written ? t("composeRewrite") : t("composeWrite")}
        </button>
        {canUndo ? (
          <button type="button" className="shell-btn" disabled={busy || writing} onClick={undo}>
            {t("composeUndo")}
          </button>
        ) : null}
        <button
          type="button"
          className="shell-btn"
          onClick={() => {
            setOpen(false);
            setError(null);
            setLast(null);
          }}
        >
          {t("composeClose")}
        </button>
      </div>
      {error ? (
        <p role="alert" className="support-error">
          {error}
        </p>
      ) : null}
      {canUndo ? (
        <p role="status" className="support-muted">
          {writing ? t("composeWritingEditor") : t("composeDone")}
        </p>
      ) : null}
    </div>
  );
}
