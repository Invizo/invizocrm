"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { DRAFTS, THREAD, THREADS } from "@/components/crm/mail/shared";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { SelectField } from "@/components/invizo/ui/field";
import { QueryState } from "@/components/invizo/ui/query-state";
import { RowMenu } from "@/components/invizo/ui/row-menu";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { DraftView } from "@/lib/mailbox/drafts";
import type { MessageHead, MessageView, ThreadView } from "@/lib/mailbox/read";

const TIMELINE = ["timeline"];

/** One conversation, oldest message first, with the newest one open. */
export function Conversation({
  messageId,
  onDraft,
  onLeave,
}: {
  messageId: string;
  onDraft: (id: string) => void;
  onLeave: () => void;
}) {
  const t = useT("mail");
  const query = useQuery({
    queryKey: [...THREAD, messageId],
    queryFn: () => request<ThreadView>(`/api/mail/messages/${messageId}/thread`),
    // Shows in time that a colleague has begun to answer.
    refetchInterval: 15_000,
  });
  const change = useSave((body: object) => request(`/api/mail/messages/${messageId}`, { method: "PATCH", body }), {
    refresh: [THREAD, THREADS],
    done: (_, body) => ("done" in body ? t(body.done ? "doneSaved" : "openSaved") : t("saved")),
    onDone: (_, body) => {
      if ("done" in body && body.done) onLeave();
    },
  });
  return (
    <QueryState query={query} what={t("title")}>
      {(thread) => (
        <Card>
          <div className="ui-form crm-pad">
            <h2 className="crm-heading" style={{ overflowWrap: "anywhere" }}>
              {thread.subject || t("noSubject")}
            </h2>
            {thread.people.length ? (
              <p>
                {t("about")}{" "}
                {thread.people.map((person, index) => (
                  <span key={person.id}>
                    {index ? ", " : ""}
                    <Link className="link" href={`/${person.type === "lead" ? "leads" : "contacts"}/${person.id}`}>
                      {person.name}
                    </Link>
                  </span>
                ))}
              </p>
            ) : null}
            {thread.typing ? (
              <p className="ui-notice" data-tone="warning" role="status">
                {t("answering", { name: thread.typing })}
              </p>
            ) : null}
            {thread.reads && thread.mailbox.shared ? (
              <div className="ui-actions" style={{ alignItems: "end" }}>
                <SelectField
                  label={t("who")}
                  value={thread.assignedToId ?? ""}
                  onChange={(id) => void change.run({ assignedToId: id || null })}
                  options={[
                    { value: "", label: t("nobody") },
                    ...thread.members.map((member) => ({ value: member.id, label: member.name })),
                  ]}
                />
                <button
                  type="button"
                  className="shell-btn"
                  disabled={change.busy}
                  onClick={() => void change.run({ done: !thread.done })}
                >
                  {t(thread.done ? "reopen" : "done")}
                </button>
              </div>
            ) : null}
            {thread.reads ? null : <p className="ui-hint">{t("readOnly")}</p>}
          </div>
          {thread.messages.map((message, index) => (
            <Message
              key={message.id}
              message={message}
              thread={thread}
              begin={index === thread.messages.length - 1 || message.id === messageId}
            />
          ))}
          {thread.reads ? <Answer thread={thread} onDraft={onDraft} /> : null}
        </Card>
      )}
    </QueryState>
  );
}

function Answer({ thread, onDraft }: { thread: ThreadView; onDraft: (id: string) => void }) {
  const t = useT("mail");
  const last = thread.messages.at(-1)!;
  const begin = useSave((mode: string) => request<DraftView>("/api/mail/drafts", { body: { mode, messageId: last.id } }), {
    refresh: [DRAFTS, THREAD, THREADS],
    onDone: (draft) => onDraft(draft.id),
  });
  if (!thread.connected) return <p className="ui-hint crm-pad">{t("notConnected")}</p>;
  const button = (mode: "reply" | "replyAll" | "forward", primary = false) => (
    <button
      type="button"
      className="shell-btn"
      data-variant={primary ? "primary" : undefined}
      disabled={begin.busy}
      onClick={() => void begin.run(mode === "replyAll" ? "all" : mode)}
    >
      {t(mode)}
    </button>
  );
  return (
    <div className="ui-actions crm-pad">
      {thread.draftId ? (
        <button type="button" className="shell-btn" data-variant="primary" onClick={() => onDraft(thread.draftId!)}>
          {t("goOn")}
        </button>
      ) : (
        button("reply", true)
      )}
      {last.to.length + last.cc.length > 1 ? button("replyAll") : null}
      {button("forward")}
    </div>
  );
}

function Message({ message, thread, begin }: { message: MessageHead; thread: ThreadView; begin: boolean }) {
  const t = useT("mail");
  const format = useFormat();
  const [open, setOpen] = useState(begin);
  const from = message.from.name || message.from.address;
  const mark = useSave(
    (body: { isPrivate: boolean; scope: string }) => request(`/api/mail/messages/${message.id}`, { method: "PATCH", body }),
    {
      refresh: [THREAD, THREADS, TIMELINE],
      done: (_, { isPrivate }) => t(isPrivate ? "privateDone" : "publicDone"),
    },
  );
  const wanted = !message.isPrivate;
  return (
    <section className="post-message" aria-label={from}>
      <div className="post-message-head">
        <button type="button" className="post-message-from" aria-expanded={open} onClick={() => setOpen(!open)}>
          <strong>{from}</strong>
          {message.from.name ? <span className="muted"> {message.from.address}</span> : null}
          <span className="post-message-sub muted">
            <time dateTime={message.at}>{format.dateTime(message.at)}</time>
            {message.isPrivate ? `, ${t("private")}` : ""}
          </span>
          {open ? null : <span className="post-message-sub post-row-text">{message.snippet}</span>}
        </button>
        {thread.reads ? (
          <RowMenu
            label={from}
            actions={[
              {
                label: t(wanted ? "markPrivate" : "unmarkPrivate"),
                onSelect: () => void mark.run({ isPrivate: wanted, scope: "message" }),
              },
              {
                label: t(wanted ? "threadPrivate" : "threadNotPrivate"),
                onSelect: () => void mark.run({ isPrivate: wanted, scope: "thread" }),
              },
              ...(wanted
                ? [{ label: t("addressPrivate"), onSelect: () => void mark.run({ isPrivate: true, scope: "address" }) }]
                : []),
            ]}
          />
        ) : null}
      </div>
      {open ? <Body message={message} from={from} /> : null}
    </section>
  );
}

function Body({ message, from }: { message: MessageHead; from: string }) {
  const t = useT("mail");
  const format = useFormat();
  const [pictures, setPictures] = useState(false);
  const query = useQuery({
    queryKey: ["mail-message", message.id, pictures],
    queryFn: () => request<MessageView>(`/api/mail/messages/${message.id}${pictures ? "?images=1" : ""}`),
    staleTime: Infinity,
  });
  return (
    <div className="post-body">
      <p className="muted" style={{ overflowWrap: "anywhere" }}>
        {[
          message.to.length && t("to", { names: format.list(message.to) }),
          message.cc.length && t("cc", { names: format.list(message.cc) }),
        ]
          .filter(Boolean)
          .join(". ")}
      </p>
      <QueryState query={query} what={from}>
        {({ text, page, blockedImages, files }) => (
          <>
            {blockedImages && !pictures ? (
              <div className="ui-notice">
                <p>{t("picturesBlocked", { count: blockedImages })}</p>
                <button type="button" className="shell-btn" data-size="sm" onClick={() => setPictures(true)}>
                  {t("showPictures")}
                </button>
              </div>
            ) : null}
            {page ? (
              // Without "allow-scripts" nothing in it runs, and without "allow-same-origin" it reaches nothing of the CRM.
              <iframe
                className="post-frame"
                style={{ height: frameHeight(text, blockedImages > 0 || /<img/i.test(page)) }}
                title={t("frame", { name: from })}
                sandbox="allow-popups allow-popups-to-escape-sandbox"
                referrerPolicy="no-referrer"
                srcDoc={page}
              />
            ) : (
              <p className="crm-note">{text}</p>
            )}
            {files.length ? (
              <div>
                <h3 className="ui-label">{t("files")}</h3>
                <ul className="ui-rows">
                  {files.map((file) => (
                    <li key={file.part} style={{ overflowWrap: "anywhere" }}>
                      <a className="link" href={`/api/mail/messages/${message.id}/files/${file.part}`} download>
                        {file.name}
                      </a>{" "}
                      <span className="muted">{format.number(Math.max(1, Math.round(file.size / 1024)))} KB</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        )}
      </QueryState>
    </div>
  );
}

/** The frame is closed off, so nobody can ask it how tall it is. The words say it well enough, and it scrolls. */
function frameHeight(text: string, pictures: boolean): string {
  const lines = text.split("\n").reduce((sum, line) => sum + Math.ceil(Math.max(line.length, 1) / 45), 0);
  return `min(60vh, ${Math.min(640, Math.max(pictures ? 280 : 120, 64 + lines * 26))}px)`;
}
