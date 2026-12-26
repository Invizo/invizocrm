"use client";

import { Languages } from "lucide-react";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import type { InboxDetail, InboxMessage } from "@/lib/support/inbox-types";
import { baseOf, languageName } from "@/lib/support/languages";
import type { ReplyPreview } from "@/lib/support/ticket-translation";
import { useLocale, useT } from "@/lib/i18n/client";
import { languageChoices, type SupportT } from "@/components/invizo/support/inbox-text";

/** How long a translation may wait for the worker before the inbox offers to make it itself. */
const WAIT_MS = 60_000;
const POLL_MS = 4000;
const POLL_FOR_MS = 120_000;

async function post(t: SupportT, url: string, body: Record<string, unknown>) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  const data = await res?.json().catch(() => null);
  if (!res?.ok) throw new Error((data as { error?: string } | null)?.error ?? (res ? t("requestFailed") : t("requestOffline")));
  return data;
}

export function previewTranslation(t: SupportT, websiteId: number, ticketId: string, text: string, backCheck: boolean) {
  return post(t, `/api/support/tickets/${ticketId}/translate`, { websiteId, text, backCheck }) as Promise<ReplyPreview>;
}

/** Refreshes the page while a translation made in the background is expected. */
export function usePendingTranslations(messages: InboxMessage[]) {
  const router = useRouter();
  const newest = Math.max(0, ...messages.filter((m) => m.translation?.state === "pending").map((m) => Date.parse(m.at)));
  useEffect(() => {
    if (!newest) return;
    const timer = window.setInterval(() => {
      if (Date.now() - newest > POLL_FOR_MS) window.clearInterval(timer);
      else router.refresh();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [newest, router]);
}

function TranslateSwitch({ on, disabled, onChange }: { on: boolean; disabled: boolean; onChange: () => void }) {
  const t = useT("support");
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={t("translateSwitchLabel")}
      title={on ? t("translateOffTitle") : t("translateOnTitle")}
      className="support-email-switch support-translate-switch"
      disabled={disabled}
      onClick={onChange}
    >
      <span data-on={on}>
        <span />
      </span>
    </button>
  );
}

export function TranslationBar({
  detail,
  busy,
  patch,
}: {
  detail: InboxDetail;
  busy: boolean;
  patch: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  const t = useT("support");
  const locale = useLocale();
  const translation = detail.translation;
  if (!translation) return null;
  const { ready, off, visitorLanguage, teamLanguage, replyTo } = translation;
  const locked = busy;
  if (!ready) return <p className="support-translate-bar">{t("translatePaused")}</p>;
  if (off) {
    return (
      <p className="support-translate-bar">
        <Languages size={15} strokeWidth={1.8} aria-hidden />
        <span>{t("translateOff")}</span>
        <TranslateSwitch on={false} disabled={locked} onChange={() => void patch({ translateOff: false })} />
      </p>
    );
  }
  return (
    <div className="support-translate-bar">
      <Languages size={15} strokeWidth={1.8} aria-hidden />
      <label>
        {t("translateVisitorWrites")}
        <select
          className="shell-select"
          value={visitorLanguage ?? ""}
          disabled={locked}
          onChange={(e) => e.target.value && void patch({ visitorLanguage: e.target.value })}
        >
          {visitorLanguage ? null : <option value="">{t("translateNotDetected")}</option>}
          {languageChoices(locale, [visitorLanguage]).map((option) => (
            <option key={option.code} value={option.code}>
              {option.name}
            </option>
          ))}
        </select>
      </label>
      <span>
        {replyTo ? t("translateRepliesInto", { language: languageName(replyTo, locale) }) : t("translateRepliesPlain")}
        {visitorLanguage ? "" : ` ${t("translateYouRead", { language: languageName(teamLanguage, locale) })}`}
      </span>
      <TranslateSwitch on disabled={locked} onChange={() => void patch({ translateOff: true })} />
    </div>
  );
}

/** Under a message: where its translation stands, and the words that were really exchanged. */
export function MessageTranslation({
  websiteId,
  ticketId,
  message,
  canWrite,
}: {
  websiteId: number;
  ticketId: string;
  message: InboxMessage;
  canWrite: boolean;
}) {
  const t = useT("support");
  const c = useT("common");
  const locale = useLocale();
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.parse(message.at));
  const translation = message.translation;
  const pending = translation?.state === "pending";

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, Date.parse(message.at) + WAIT_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [pending, message.at]);

  if (!translation) return null;

  async function ask() {
    setBusy(true);
    setError(null);
    try {
      await post(t, `/api/support/tickets/${ticketId}/translate`, { websiteId, messageIds: [message.id] });
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("requestFailed"));
    } finally {
      setBusy(false);
    }
  }
  const action = (label: string) =>
    canWrite ? (
      <button type="button" disabled={busy} onClick={() => void ask()}>
        {busy ? t("translateBusy") : label}
      </button>
    ) : null;

  return (
    <span className="support-bubble-translation">
      {translation.state === "translated" ? (
        <>
          <span>
            {translation.direction === "out"
              ? t("translateSentIn", { language: languageName(translation.language, locale) })
              : t("translateFrom", { language: languageName(translation.language, locale) })}
          </span>
          <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
            {open ? t("translateHide") : translation.direction === "out" ? t("translateShowSent") : t("translateShowOriginal")}
          </button>
          <span
            id={id}
            className="support-bubble-original"
            lang={baseOf(translation.language) === "und" ? undefined : translation.language}
            hidden={!open}
            dir="auto"
          >
            {translation.other}
          </span>
        </>
      ) : translation.state === "pending" ? (
        <>
          <span role="status">{t("translateWaiting")}</span>
          {now - Date.parse(message.at) >= WAIT_MS ? action(t("translateNow")) : null}
        </>
      ) : translation.state === "failed" ? (
        <>
          <span>{t("translateFailed", { reason: translation.reason })}</span>
          {action(c("retry"))}
        </>
      ) : (
        action(t("translateAction"))
      )}
      {error ? <span role="alert">{error}</span> : null}
    </span>
  );
}

export function ReplyTranslation({
  preview,
  stale,
  busy,
  onCheck,
}: {
  preview: ReplyPreview;
  stale: boolean;
  busy: boolean;
  onCheck: () => void;
}) {
  const t = useT("support");
  const locale = useLocale();
  const name = languageName(preview.to, locale);
  if (stale)
    return (
      <p role="status" className="support-composer-hint">
        {t("translateStale")}
      </p>
    );
  if (preview.same)
    return (
      <p role="status" className="support-composer-hint">
        {t("translateSame", { language: name })}
      </p>
    );
  return (
    <section className="support-translate-preview" aria-label={t("translatePreviewLabel", { language: name })} aria-live="polite">
      <h3>{t("translateReceives", { language: name })}</h3>
      <p lang={preview.to} dir="auto">
        {preview.translation}
      </p>
      {preview.back ? (
        <>
          <h3>{t("translateBack")}</h3>
          <p>{preview.back}</p>
        </>
      ) : (
        <button type="button" className="support-link" disabled={busy} onClick={onCheck}>
          {t("translateCheck")}
        </button>
      )}
      {preview.missing.length ? (
        <p role="alert" className="support-error">
          {t("translateMissing", { items: preview.missing.join(", ") })}
        </p>
      ) : null}
    </section>
  );
}
