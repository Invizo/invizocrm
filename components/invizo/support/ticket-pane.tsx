"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState } from "react";
import { House, ImagePlus, MessageSquareText, PanelRightClose, PanelRightOpen, X } from "lucide-react";
import { expandMacro, findUnfilled } from "@/lib/support/macros";
import { findPlaceholder } from "@/lib/support/placeholders";
import { ANONYMOUS_SENDER } from "@/lib/support/format";
import type { ReplyPreview } from "@/lib/support/ticket-translation";
import { languageName } from "@/lib/support/languages";
import { useLocale, useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import type { CardChoice } from "@/lib/properties/cards";
import {
  MessageTranslation,
  previewTranslation,
  ReplyTranslation,
  TranslationBar,
  usePendingTranslations,
} from "@/components/invizo/support/translation";
import type { InboxAi, InboxDetail, InboxHelp, InboxMacro } from "@/lib/support/inbox-types";
import type { Draft } from "@/lib/support-bot/assist";
import { ChosenHomes, HomePicker, SentHomes } from "@/components/invizo/support/inbox-homes";
import { ClosedLine, Delivery, LineBar, LineHint, useClosed } from "@/components/invizo/support/line";
import { ComposerFormat } from "@/components/invizo/support/composer-format";
import { SnoozeCustom, SnoozeSelect } from "@/components/invizo/support/snooze-control";
import { StarButton } from "@/components/invizo/support/star-button";
import { MessageBody } from "@/components/invizo/support/message-body";
import { InboxContext } from "@/components/invizo/support/inbox-context";
import { Avatar } from "@/components/invizo/support/layout";
import { signalAgentTyping } from "@/components/invizo/support/use-inbox-pulse";
import { askFirst } from "@/components/invizo/ui/confirm";

const STATUS_KEY = { OPEN: "statusOpen", PENDING: "statusPending", SOLVED: "statusSolved" } as const;
const STATUS_SHORT_KEY = { OPEN: "statusOpen", PENDING: "statusPendingShort", SOLVED: "statusSolved" } as const;
/** How the one email about replies the visitor has not seen is doing. */
const SENT_KEY = { WAITING: "thSentWaiting", SENT: "thSentDone", FAILED: "thSentFailed" } as const;
const HEAD_ICON = { size: 16, strokeWidth: 1.8, "aria-hidden": true } as const;
/** What the server keeps; anything else is refused there too. */
const PICTURES = "image/png,image/jpeg,image/gif,image/webp";

export type TicketActions = {
  busy: boolean;
  patch: (body: Record<string, unknown>) => Promise<boolean>;
  forward: (assigneeId: string) => Promise<void>;
  escalate: (level: "agent" | "manager", note: string) => Promise<boolean>;
  /** Adds an internal note to the conversation. */
  note: (body: string) => Promise<boolean>;
};

export function TicketPane({
  websiteId,
  agentName,
  detail,
  macros,
  help,
  ai,
  visitorTyping,
  colleagueTyping,
  backHref,
  detailsOpen,
  onToggleContext,
  onCloseContext,
}: {
  websiteId: number;
  agentName: string;
  detail: InboxDetail;
  macros: InboxMacro[];
  help: InboxHelp | null;
  ai: InboxAi;
  visitorTyping: boolean;
  /** The colleague who is writing a reply here right now. */
  colleagueTyping: string | null;
  backHref: string;
  /** The details are showing: beside the conversation on a wide screen, over it on a narrow one. */
  detailsOpen: boolean;
  onToggleContext: () => void;
  onCloseContext: () => void;
}) {
  const t = useT("support");
  const locale = useLocale();
  const router = useRouter();
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const [text, setText] = useState("");
  const [threadId, setThreadId] = useState<string | null>(null);
  const [setPending, setSetPending] = useState(true);
  const [busy, setBusy] = useState(false);
  /** What the composer is waiting for, so its button can say so. */
  const [working, setWorking] = useState<"send" | "translate" | "draft" | null>(null);
  const [snoozing, setSnoozing] = useState(false);
  const snoozeRef = useRef<HTMLSelectElement>(null);
  // The custom-time row goes away, so focus returns to the menu that opened it.
  const closeSnoozing = () => {
    setSnoozing(false);
    requestAnimationFrame(() => snoozeRef.current?.focus());
  };
  /** The last AI draft, kept while the reply box still holds it unchanged or edited; cleared when the reply is sent. */
  const [draft, setDraft] = useState<Pick<Draft, "sources" | "grounded"> | null>(null);
  /** The status just picked, shown while the page still carries the old one. */
  const [picked, setPicked] = useState<{ from: string; to: string } | null>(null);
  const [picture, setPicture] = useState<File | null>(null);
  const [homes, setHomes] = useState<CardChoice[]>([]);
  const [picking, setPicking] = useState(false);
  const pictureRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [slashAt, setSlashAt] = useState(0);
  const [slashOff, setSlashOff] = useState(false);
  const [preview, setPreview] = useState<(ReplyPreview & { of: string }) | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const isNote = mode === "note";
  // On WhatsApp and SMS a reply can be impossible for now. Notes always work.
  const closed = useClosed(detail);
  // Whoever may open a conversation may answer it; the page shows nobody else this pane.
  const canWrite = detail.access.canClose;
  const visitor = detail.visitorLabel;
  // A guest who gave no name or email has nothing to be addressed by.
  const addressee = visitor === ANONYMOUS_SENDER ? t("thVisitor") : visitor;
  // Set while a reply in this conversation is translated before it leaves.
  const replyTo = isNote ? null : (detail.translation?.replyTo ?? null);
  const review = Boolean(replyTo && detail.translation?.review);
  const fresh = preview && preview.of === text && preview.to === replyTo ? preview : null;
  usePendingTranslations(detail.messages);

  // New messages and the typing dots appear at the bottom, so the thread follows them.
  useEffect(() => {
    threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight });
  }, [detail.messages.length, visitorTyping]);

  async function call(url: string, method: string, body: Record<string, unknown>, file?: File | null) {
    setBusy(true);
    setError(null);
    try {
      const json = JSON.stringify({ websiteId, ...body });
      const form = new FormData();
      if (file) {
        form.set("reply", json);
        form.set("file", file);
      }
      const res = await fetch(
        url,
        file ? { method, body: form } : { method, headers: { "content-type": "application/json" }, body: json },
      );
      if (!res.ok)
        throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? t("requestFailed"));
      const data = (await res.json().catch(() => null)) as { warning?: string | null } | null;
      router.refresh();
      if (data?.warning) setError(data.warning);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : t("requestFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const patch = (body: Record<string, unknown>) => call(`/api/support/tickets/${detail.id}`, "PATCH", body);

  async function changeStatus(to: string) {
    setPicked({ from: detail.status, to });
    if (!(await patch({ status: to }))) setPicked(null);
  }

  /** Capacity never blocks a manual assignment, but a full agent needs the assigner's go-ahead. */
  async function forward(assigneeId: string, confirmOverCapacity = false): Promise<void> {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/support/tickets/${detail.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ websiteId, assigneeId, confirmOverCapacity }),
    }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as {
      error?: string;
      code?: string;
      name?: string;
      open?: number;
      capacity?: number;
    } | null;
    setBusy(false);
    if (res?.status === 409 && data?.code === "over_capacity") {
      if (
        await askFirst(
          t("overCapacity", { name: data.name ?? "", open: data.open ?? 0, capacity: data.capacity ?? 0 }),
          undefined,
          "plain",
        )
      )
        return forward(assigneeId, true);
      return;
    }
    if (!res?.ok) return setError(data?.error ?? t("requestFailed"));
    router.refresh();
  }

  async function snooze(until: Date | null) {
    if ((await patch({ snoozedUntil: until ? until.toISOString() : null })) && snoozing) closeSnoozing();
  }

  /** Fills the reply box with an AI draft. Nothing is sent: the agent reads, edits and sends it like any reply. */
  async function draftReply() {
    if (busy) return;
    if (text.trim() && !(await askFirst(t("thDraftReplace"), undefined, "plain"))) return;
    setBusy(true);
    setWorking("draft");
    setError(null);
    try {
      const res = await fetch(`/api/support/tickets/${detail.id}/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ websiteId }),
      });
      const data = (await res.json().catch(() => null)) as (Draft & { error?: string }) | null;
      if (!res.ok || !data?.reply) throw new Error(data?.error ?? t("thDraftFailed"));
      setMode("reply");
      setText(data.reply);
      setPreview(null);
      setDraft({ sources: data.sources, grounded: data.grounded });
      inputRef.current?.focus();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("thDraftFailed"));
    } finally {
      setBusy(false);
      setWorking(null);
    }
  }

  async function escalate(level: "agent" | "manager", note: string) {
    if (!note.trim()) {
      setError(t("thEscalateNote"));
      return false;
    }
    return call(`/api/support/tickets/${detail.id}/escalate`, "POST", { level, note });
  }

  // A failed send keeps the text: it is cleared only after the server accepted the message.
  async function send(extra: { translated?: string; asWritten?: boolean } = {}) {
    const propertyIds = isNote ? [] : homes.map((home) => home.id);
    if ((!text.trim() && !picture && !propertyIds.length) || busy) return;
    setWorking("send");
    const ok = await call(
      `/api/support/tickets/${detail.id}/messages`,
      "POST",
      {
        kind: mode,
        body: text,
        propertyIds,
        setPending: !isNote && setPending,
        ...(isNote && threadId ? { threadId } : {}),
        ...extra,
      },
      picture,
    );
    setWorking(null);
    if (ok) {
      setText("");
      choosePicture(null);
      if (!isNote) setHomes([]);
      setThreadId(null);
      setPreview(null);
      setDraft(null);
    }
  }

  async function check(backCheck: boolean) {
    if (!text.trim() || busy) return;
    const of = text;
    setBusy(true);
    setWorking("translate");
    setError(null);
    try {
      setPreview({ ...(await previewTranslation(t, websiteId, detail.id, of, backCheck)), of });
    } catch (e) {
      setError(e instanceof Error ? e.message : t("requestFailed"));
    } finally {
      setBusy(false);
      setWorking(null);
    }
  }

  function choosePicture(file: File | null) {
    setPicture(file);
    if (!file && pictureRef.current) pictureRef.current.value = "";
  }

  // A gap left by a saved reply or an AI draft must not reach the visitor. Notes stay with the team.
  const gap = isNote ? null : (findUnfilled(text) ?? findPlaceholder(text));

  /** What the main button and the keyboard shortcut do. */
  function submit() {
    if (gap || (!isNote && closed)) return;
    if (!review || !text.trim()) return void send();
    if (!fresh) return void check(false);
    if (fresh.same) return void send({ asWritten: true });
    if (!fresh.missing.length) void send({ translated: fresh.translation });
  }
  const submitLabel =
    working === "send"
      ? t("thSubmitSending")
      : working === "translate"
        ? t("thSubmitTranslating")
        : isNote
          ? t("thSubmitNote")
          : !review || !text.trim()
            ? t("thSubmitReply")
            : !fresh
              ? t("thSubmitPreview")
              : fresh.same
                ? t("thSubmitReply")
                : t("thSubmitTranslation");

  function insert(addition: string) {
    setText((t) => `${t}${t && !t.endsWith("\n") ? "\n" : ""}${addition}`);
    inputRef.current?.focus();
  }

  // A slash at the start of the last line lists the saved replies; what follows it filters them.
  const slash = /(^|\n)\/([^\n]*)$/.exec(text);
  const matches =
    slash && !slashOff ? macros.filter((m) => m.name.toLowerCase().includes(slash[2].trim().toLowerCase())).slice(0, 8) : [];
  const active = Math.min(slashAt, matches.length - 1);

  function pickMacro(macro: InboxMacro) {
    const body = expandMacro(macro.body, { visitorName: detail.requesterName, agentName }).text;
    setText((t) => (slash ? `${t.slice(0, slash.index + slash[1].length)}${body}` : body));
    setSlashAt(0);
    inputRef.current?.focus();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (matches.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setSlashAt((active + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pickMacro(matches[active]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSlashOff(true);
        return;
      }
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  }

  const { here, email } = detail.reach;
  const destination = isNote ? t("thDestNote") : here ? t("thDestHere") : email ? t("thDestAway", { email }) : t("thDestGone");
  const best = detail.suggested[0];
  const ordered = detail.messages
    .filter((m) => !m.threadId)
    .flatMap((root) => [root, ...detail.messages.filter((m) => m.threadId === root.id)]);

  return (
    <>
      <section className="support-col support-thread" aria-label={t("threadLabel")}>
        <header className="support-thread-head">
          <Link href={backHref} className="shell-btn support-back">
            {t("thBack")}
          </Link>
          <div className="support-thread-title">
            <h2 title={detail.subject}>{detail.subject}</h2>
            <p>
              {detail.originalSubject ? (
                <span className="support-original-subject" dir="auto">
                  {t("thOriginalSubject", { subject: detail.originalSubject })}
                </span>
              ) : null}
              <span className="support-prop">
                {detail.website.archived ? t("archivedName", { name: detail.website.name }) : detail.website.name}
              </span>{" "}
              {visitor} · {detail.reference}
              {detail.target ? (
                <>
                  {" "}
                  ·{" "}
                  <span className="support-target" data-state={detail.target.state}>
                    {detail.target.label}
                  </span>
                </>
              ) : null}
            </p>
          </div>
          <div className="support-thread-actions">
            {detail.status !== "SOLVED" ? (
              <SnoozeSelect
                snoozed={Boolean(detail.snoozed)}
                disabled={busy}
                onPick={(until) => void snooze(until)}
                onCustom={() => setSnoozing(true)}
                selectRef={snoozeRef}
              />
            ) : null}
            <div className="support-status" role="group" aria-label={t("thStatusGroup")}>
              {(Object.keys(STATUS_KEY) as (keyof typeof STATUS_KEY)[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={(picked?.from === detail.status ? picked.to : detail.status) === id}
                  disabled={busy}
                  title={t(STATUS_KEY[id])}
                  onClick={() => {
                    if (id !== detail.status) void changeStatus(id);
                  }}
                >
                  {t(STATUS_SHORT_KEY[id])}
                </button>
              ))}
            </div>
            <StarButton
              websiteId={websiteId}
              ticketId={detail.id}
              starred={detail.starred}
              subject={detail.subject}
              className="support-thread-star"
            />
            <button
              type="button"
              className="shell-icon-btn support-details-toggle"
              data-variant="ghost"
              aria-expanded={detailsOpen}
              aria-controls="support-details"
              aria-label={detailsOpen ? t("detailsHide") : t("detailsShow")}
              title={detailsOpen ? t("detailsHideTitle") : t("detailsShowTitle")}
              onClick={onToggleContext}
            >
              {detailsOpen ? <PanelRightClose {...HEAD_ICON} /> : <PanelRightOpen {...HEAD_ICON} />}
            </button>
          </div>
        </header>

        {snoozing ? <SnoozeCustom busy={busy} onSnooze={(until) => void snooze(until)} onCancel={closeSnoozing} /> : null}
        {detail.snoozed && !snoozing ? (
          <p className="support-translate-bar">
            <span>{t("snoozedBar", { left: detail.snoozed.left })}</span>
            <button type="button" className="support-link" disabled={busy} onClick={() => void snooze(null)}>
              {t("snoozeEnd")}
            </button>
          </p>
        ) : null}

        {detail.passedOn ? (
          <p className="support-passed" dir="auto">
            {detail.passedOn}
          </p>
        ) : null}
        <LineBar detail={detail} />
        <TranslationBar detail={detail} busy={busy} patch={patch} />

        <div ref={threadRef} className="support-scroll">
          <div className="support-thread-body">
            {ordered.length === 0 ? <p className="support-system">{t("thNoMessages")}</p> : null}
            {ordered.map((m) => {
              // The chatbot's answers are stored as system lines; they read as its side of the conversation.
              const bot = m.authorType === "SYSTEM" && m.authorName === "Chatbot";
              if (m.authorType === "SYSTEM" && !bot) {
                return (
                  <div key={m.id} className="support-system">
                    {m.body}
                    <MessageTranslation websiteId={websiteId} ticketId={detail.id} message={m} canWrite={canWrite} />
                  </div>
                );
              }
              const note = m.authorType === "NOTE";
              const inThread = Boolean(m.threadId);
              return (
                <Fragment key={m.id}>
                  <div
                    className="support-msg"
                    data-kind={bot ? "BOT" : m.authorType}
                    data-mine={m.authorType === "VISITOR" ? undefined : "true"}
                    data-thread={inThread ? "true" : undefined}
                  >
                    <Avatar name={m.authorName} size={32} />
                    <div className="support-bubble">
                      <span className="support-bubble-head">
                        {note
                          ? t(inThread ? "thThreadReply" : "thInternalNote", { name: m.authorName })
                          : bot
                            ? t("thBot")
                            : m.authorName}
                        <time>{m.time}</time>
                      </span>
                      <MessageBody body={m.body} />
                      <MessageTranslation websiteId={websiteId} ticketId={detail.id} message={m} canWrite={canWrite} />
                      {m.files.map((f) => (
                        <a key={f.href} href={f.href} target="_blank" rel="noopener noreferrer">
                          {/* eslint-disable-next-line @next/next/no-img-element -- private, signed-in image that the optimiser cannot fetch */}
                          <img
                            src={f.href}
                            alt={t("thAttachment", { name: f.name })}
                            width={220}
                            height={140}
                            style={{ display: "block", height: 140, objectFit: "contain", borderRadius: 8, maxWidth: "100%" }}
                          />
                          {f.name}
                        </a>
                      ))}
                      <SentHomes homes={m.homes} />
                      <Delivery message={m} />
                      {note && !inThread ? (
                        <span className="support-bubble-foot">
                          <button
                            type="button"
                            onClick={() => {
                              setMode("note");
                              setThreadId(m.id);
                              inputRef.current?.focus();
                            }}
                          >
                            {t("thReplyInThread")}
                          </button>
                        </span>
                      ) : null}
                    </div>
                  </div>
                </Fragment>
              );
            })}
            {visitorTyping ? (
              <div className="support-typing-row" role="status">
                <Avatar name={visitor} size={32} />
                <div>
                  <p>{t("thTyping", { name: visitor })}</p>
                  <div className="support-typing" aria-hidden>
                    <span />
                    <span />
                    <span />
                  </div>
                </div>
              </div>
            ) : null}
            {best ? (
              <div className="support-strip">
                <span>{t("thSuggested", { count: detail.suggested.length, title: best.title })}</span>
                <button type="button" className="shell-btn" onClick={() => insert(`${window.location.origin}${best.path}`)}>
                  {t("thInsertLink")}
                </button>
              </div>
            ) : null}
          </div>
        </div>

        <div className="support-composer-wrap">
          {colleagueTyping ? (
            <p className="support-composer-hint" role="status">
              {t("thColleagueTyping", { name: colleagueTyping })}
            </p>
          ) : null}
          <form
            className="support-composer"
            data-mode={mode}
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            {matches.length ? (
              <ul id="saved-replies" role="listbox" aria-label={t("thSavedReplies")} className="support-slash">
                {matches.map((m, i) => (
                  <li
                    key={m.id}
                    id={`saved-reply-${m.id}`}
                    role="option"
                    aria-selected={i === active}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pickMacro(m);
                    }}
                  >
                    {m.name}
                    <span>{m.body}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="support-composer-row">
              <div className="support-composer-modes" role="group" aria-label={t("thModes")}>
                {(["reply", "note"] as const).map((m) => (
                  <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>
                    {m === "reply" ? t("thModeReply") : t("thModeNote")}
                  </button>
                ))}
              </div>
              <ComposerFormat
                text={text}
                input={inputRef}
                onText={(next) => {
                  setText(next);
                  setPreview(null);
                }}
              />
              <input
                ref={pictureRef}
                type="file"
                accept={PICTURES}
                hidden
                onChange={(e) => choosePicture(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                className="shell-icon-btn"
                data-variant="ghost"
                aria-label={t("thPicture")}
                title={t("thPicture")}
                disabled={busy}
                hidden={!isNote && Boolean(detail.line)}
                onClick={() => pictureRef.current?.click()}
              >
                <ImagePlus {...HEAD_ICON} />
              </button>
              {!isNote ? (
                <button
                  type="button"
                  className="shell-icon-btn"
                  data-variant="ghost"
                  aria-label={t("homesTitle")}
                  title={t("homesTitle")}
                  disabled={busy}
                  onClick={() => setPicking(true)}
                >
                  <House {...HEAD_ICON} />
                </button>
              ) : null}
              {macros.length ? (
                <button
                  type="button"
                  className="shell-icon-btn"
                  data-variant="ghost"
                  aria-label={t("thSavedReplies")}
                  title={t("thSavedRepliesTitle")}
                  onClick={() => {
                    setText((t) => (/(^|\n)$/.test(t) ? `${t}/` : `${t}\n/`));
                    setSlashOff(false);
                    inputRef.current?.focus();
                  }}
                >
                  <MessageSquareText {...HEAD_ICON} />
                </button>
              ) : null}
              {!isNote && ai.provider && ai.consent ? (
                <button type="button" className="shell-btn support-draft-btn" disabled={busy} onClick={() => void draftReply()}>
                  {working === "draft" ? t("thDraftWriting") : t("thDraft")}
                </button>
              ) : null}
            </div>
            {!isNote && closed ? <ClosedLine detail={detail} closed={closed} /> : null}
            {!isNote && ai.provider && !ai.consent ? (
              <p className="support-composer-hint">
                {rich(t("thDraftConsent"), {
                  link: (words) => (
                    <Link href="/settings/support#ai" className="support-link">
                      {words}
                    </Link>
                  ),
                })}
              </p>
            ) : null}
            {isNote && threadId ? (
              <p className="support-composer-hint">
                {rich(t("thThreading"), {
                  cancel: (words) => (
                    <button type="button" className="support-link" onClick={() => setThreadId(null)}>
                      {words}
                    </button>
                  ),
                })}
              </p>
            ) : null}
            {gap ? (
              <p id="ticket-gap" className="support-error" role="status">
                {gap === "[visitor name]" ? `${t("thGapVisitor")} ` : ""}
                {t("thGapReplace", { gap })}
              </p>
            ) : null}
            <label htmlFor="ticket-message" className="sr-only">
              {isNote ? t("thModeNote") : t("thReplyTo", { name: addressee })}
            </label>
            <textarea
              id="ticket-message"
              ref={inputRef}
              rows={3}
              value={text}
              // The saved-reply list makes this a combobox only while it is open.
              {...(matches.length
                ? {
                    role: "combobox",
                    "aria-expanded": true,
                    "aria-controls": "saved-replies",
                    "aria-activedescendant": `saved-reply-${matches[active].id}`,
                  }
                : {})}
              placeholder={
                isNote
                  ? t("thPlaceholderNote")
                  : macros.length
                    ? t("thPlaceholderMacros", { name: addressee })
                    : t("thReplyTo", { name: addressee })
              }
              aria-describedby={gap ? "ticket-destination ticket-gap" : "ticket-destination"}
              aria-invalid={gap ? true : undefined}
              onKeyDown={onKeyDown}
              onChange={(e) => {
                setText(e.target.value);
                setSlashOff(false);
                setSlashAt(0);
                if (!isNote && e.target.value.trim()) signalAgentTyping(websiteId, detail.id);
              }}
            />
            {picture ? (
              <p className="support-composer-picture">
                <span>{picture.name}</span>
                <button
                  type="button"
                  className="shell-icon-btn"
                  data-variant="ghost"
                  aria-label={t("thPictureRemove", { name: picture.name })}
                  title={t("thPictureRemove", { name: picture.name })}
                  disabled={busy}
                  onClick={() => choosePicture(null)}
                >
                  <X {...HEAD_ICON} />
                </button>
              </p>
            ) : null}
            {!isNote ? <ChosenHomes homes={homes} disabled={busy} onChange={setHomes} /> : null}
            {draft && !isNote && text.trim() ? (
              <p className="support-composer-hint support-draft-note" role="status">
                {draft.grounded
                  ? rich(t("thDraftBased"), {
                      sources: () =>
                        draft.sources.map((source, i) => (
                          <Fragment key={`${source.heading}-${i}`}>
                            {i ? ", " : ""}
                            {source.link ? (
                              <a href={source.link} target="_blank" rel="noopener noreferrer" className="support-link">
                                {source.heading}
                              </a>
                            ) : (
                              source.heading
                            )}
                          </Fragment>
                        )),
                    })
                  : t("thDraftAlone")}
              </p>
            ) : null}
            <p id="ticket-destination" className="support-composer-hint">
              {!isNote && detail.line ? <LineHint detail={detail} text={text} /> : destination}
              {!isNote && detail.reach.sent ? ` ${t(SENT_KEY[detail.reach.sent])}` : ""}
            </p>
            {replyTo && preview && !preview.same && text.trim() ? (
              <ReplyTranslation preview={preview} stale={!fresh} busy={busy} onCheck={() => void check(true)} />
            ) : null}
            {replyTo && fresh?.same ? (
              <ReplyTranslation preview={fresh} stale={false} busy={busy} onCheck={() => void check(true)} />
            ) : null}
            {replyTo && !review ? (
              <p className="support-composer-hint">{t("thSentIn", { language: languageName(replyTo, locale) })}</p>
            ) : null}
            <div className="support-composer-row support-composer-foot">
              {isNote && detail.teammates.length ? (
                <select
                  aria-label={t("thMention")}
                  className="shell-select"
                  value=""
                  onChange={(e) => e.target.value && setText((x) => `${x}${x && !x.endsWith(" ") ? " " : ""}@${e.target.value} `)}
                >
                  <option value="">{t("thMention")}</option>
                  {detail.teammates.map((m) => (
                    <option key={m.id} value={m.name}>
                      {m.name}
                    </option>
                  ))}
                </select>
              ) : null}
              {!isNote ? (
                <label className="support-composer-check">
                  <input type="checkbox" checked={setPending} onChange={(e) => setSetPending(e.target.checked)} />{" "}
                  {t("thMarkPending")}
                </label>
              ) : null}
              <span className="support-composer-send">
                <kbd className="support-composer-keys" aria-hidden>
                  {t("thKeys")}
                </kbd>
                {replyTo ? (
                  <button
                    type="button"
                    className="shell-btn"
                    disabled={busy || !text.trim() || Boolean(gap) || Boolean(closed)}
                    onClick={() => void send({ asWritten: true })}
                  >
                    {t("thSendAsWritten")}
                  </button>
                ) : null}
                <button
                  type="submit"
                  className="shell-btn"
                  data-variant="primary"
                  disabled={
                    busy ||
                    (!text.trim() && !picture && (isNote || !homes.length)) ||
                    Boolean(gap) ||
                    (!isNote && Boolean(closed)) ||
                    Boolean(review && fresh && !fresh.same && fresh.missing.length)
                  }
                >
                  {submitLabel}
                </button>
              </span>
            </div>
          </form>
          {picking ? <HomePicker chosen={homes} onChange={setHomes} onClose={() => setPicking(false)} /> : null}
          {error ? (
            <p role="alert" className="support-error" style={{ marginTop: 8 }}>
              {error}
            </p>
          ) : null}
        </div>
      </section>

      <InboxContext
        detail={detail}
        help={help}
        ai={ai}
        actions={{
          busy,
          patch,
          forward,
          escalate,
          note: (body) => call(`/api/support/tickets/${detail.id}/messages`, "POST", { kind: "note", body, setPending: false }),
        }}
        onInsert={insert}
        onClose={onCloseContext}
      />
    </>
  );
}
