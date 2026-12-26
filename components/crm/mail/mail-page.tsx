"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Composer } from "@/components/crm/mail/composer";
import { Conversation } from "@/components/crm/mail/conversation";
import { DRAFTS, THREADS, useMailboxes } from "@/components/crm/mail/shared";
import { useFormat } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { EmptyState } from "@/components/invizo/ui/empty-state";
import { SelectField, TextField } from "@/components/invizo/ui/field";
import { PageHeader } from "@/components/invizo/ui/page-header";
import { QueryState } from "@/components/invizo/ui/query-state";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { MailboxView } from "@/lib/mailbox/accounts";
import type { DraftView } from "@/lib/mailbox/drafts";
import type { ThreadsView } from "@/lib/mailbox/read";

const VIEWS = ["inbox", "sent", "drafts"] as const;
type View = (typeof VIEWS)[number];
/** What the address says. Everything that is open can be linked to, and the browser's back button works on a phone. */
type Place = { mailbox?: string; view?: View; state?: "open" | "done"; message?: string; draft?: string };

export function MailPage() {
  const t = useT("mail");
  const router = useRouter();
  const params = useSearchParams();
  const mailboxes = useMailboxes();
  const given = (key: keyof Place) => params.get(key) ?? undefined;
  const place = {
    ...{ mailbox: given("mailbox"), message: given("message"), draft: given("draft") },
    view: VIEWS.find((view) => view === given("view")) ?? "inbox",
    state: given("state") === "done" ? ("done" as const) : ("open" as const),
  };
  const go = (change: Place) => {
    const next = { ...place, message: undefined, draft: undefined, ...change };
    const kept = Object.entries(next).filter((entry): entry is [string, string] => Boolean(entry[1]));
    router.push(`/mail?${new URLSearchParams(kept)}`, { scroll: false });
  };
  // Other people's shared mail can be opened from a record without having a mailbox at all.
  const open = place.draft ?? place.message;
  const boxes = mailboxes.data?.mailboxes ?? [];
  const box = boxes.find((entry) => entry.id === place.mailbox) ?? boxes[0];
  const begin = useSave(() => request<DraftView>("/api/mail/drafts", { body: { mailboxId: box?.id } }), {
    refresh: [DRAFTS],
    onDone: (draft) => go({ draft: draft.id }),
  });
  const writes = box?.state === "works" || box?.state === "failing";
  return (
    <>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          writes ? (
            <button
              type="button"
              className="shell-btn"
              data-variant="primary"
              disabled={begin.busy}
              onClick={() => void begin.run()}
            >
              {t("write")}
            </button>
          ) : undefined
        }
      />
      <QueryState query={mailboxes} what={t("title")}>
        {() =>
          !box && !open ? (
            <Card>
              <EmptyState
                title={t("noMailboxTitle")}
                body={t("noMailboxBody")}
                action={
                  <Link className="shell-btn" data-variant="primary" href="/settings/mailboxes">
                    {t("connectOne")}
                  </Link>
                }
              />
            </Card>
          ) : (
            <div className="post-grid" data-open={Boolean(open)} data-single={!box}>
              {box ? (
                <div className="post-list">
                  <ListPane
                    key={`${box.id} ${place.view} ${place.state}`}
                    {...{ boxes, box, open }}
                    view={place.view}
                    state={place.state}
                    onGo={go}
                  />
                </div>
              ) : null}
              <div className="post-open">
                {open && box ? (
                  <button type="button" className="shell-btn post-back" data-size="sm" onClick={() => go({})}>
                    {t("backToList")}
                  </button>
                ) : null}
                {place.draft ? (
                  <Composer key={place.draft} id={place.draft} onClose={() => go({})} />
                ) : place.message ? (
                  <Conversation
                    key={place.message}
                    messageId={place.message}
                    onDraft={(draft) => go({ draft, message: undefined })}
                    onLeave={() => go({})}
                  />
                ) : (
                  <Card>
                    <EmptyState title={t("chooseTitle")} body={t("chooseBody")} />
                  </Card>
                )}
              </div>
            </div>
          )
        }
      </QueryState>
    </>
  );
}

function ListPane({
  boxes,
  box,
  view,
  state,
  open,
  onGo,
}: {
  boxes: MailboxView[];
  box: MailboxView;
  view: View;
  state: "open" | "done";
  open: string | undefined;
  onGo: (place: Place) => void;
}) {
  const t = useT("mail");
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(typed.trim());
      setPage(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed]);
  return (
    <Card>
      <div className="ui-form crm-pad">
        {boxes.length > 1 ? (
          <SelectField
            label={t("mailbox")}
            value={box.id}
            onChange={(mailbox) => onGo({ mailbox, state: "open" })}
            options={boxes.map((entry) => ({
              value: entry.id,
              label: entry.name === entry.address ? entry.address : `${entry.name} (${entry.address})`,
            }))}
          />
        ) : null}
        <div className="ui-actions">
          <div className="shell-segment" role="group" aria-label={t("view")}>
            {VIEWS.map((entry) => (
              <button key={entry} type="button" aria-pressed={entry === view} onClick={() => onGo({ view: entry })}>
                {t(`view_${entry}`)}
              </button>
            ))}
          </div>
          {box.shared && view === "inbox" ? (
            <div className="shell-segment" role="group" aria-label={t("state")}>
              {(["open", "done"] as const).map((entry) => (
                <button key={entry} type="button" aria-pressed={entry === state} onClick={() => onGo({ state: entry })}>
                  {t(`state_${entry}`)}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        {view === "drafts" ? null : <TextField label={t("search")} type="search" value={typed} onChange={setTyped} />}
        {box.firstSync && box.state === "works" ? (
          <p className="ui-hint" role="status">
            {t("firstSync")}
          </p>
        ) : null}
        {box.state === "broken" || box.state === "disconnected" ? (
          <p className="ui-notice">
            {t("notWorking")}{" "}
            <Link className="link" href="/settings/mailboxes">
              {t("toSettings")}
            </Link>
          </p>
        ) : null}
      </div>
      {view === "drafts" ? (
        <Drafts open={open} onGo={onGo} />
      ) : (
        <Threads {...{ box, view, state, q, page, open, onGo }} onPage={setPage} />
      )}
    </Card>
  );
}

function Threads({
  box,
  view,
  state,
  q,
  page,
  open,
  onGo,
  onPage,
}: {
  box: MailboxView;
  view: "inbox" | "sent";
  state: "open" | "done";
  q: string;
  page: number;
  open: string | undefined;
  onGo: (place: Place) => void;
  onPage: (page: number) => void;
}) {
  const t = useT("mail");
  const format = useFormat();
  const wanted = { mailbox: box.id, view, state, q, page: String(page) };
  const query = useQuery({
    queryKey: [...THREADS, wanted],
    queryFn: () => request<ThreadsView>(`/api/mail/threads?${new URLSearchParams(wanted)}`),
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  });
  return (
    <QueryState query={query} what={t("title")}>
      {({ threads, more }) =>
        threads.length || page ? (
          <>
            <ul className="post-rows">
              {threads.map((thread) => (
                <li key={thread.id}>
                  <button
                    type="button"
                    className="post-row"
                    aria-current={thread.id === open ? "true" : undefined}
                    data-unread={thread.unread}
                    onClick={() => onGo({ message: thread.id })}
                  >
                    <span className="post-row-top">
                      <span className="post-row-who">{thread.who}</span>
                      <time dateTime={thread.at}>{format.day(thread.at)}</time>
                    </span>
                    <span className="post-row-subject">{thread.subject || t("noSubject")}</span>
                    <span className="post-row-text">{thread.snippet}</span>
                    <span className="post-row-marks">
                      {[
                        thread.unread && t("unread"),
                        thread.count > 1 && t("messages", { count: thread.count }),
                        thread.isPrivate && t("private"),
                        thread.typing
                          ? t("answering", { name: thread.typing })
                          : thread.assignedTo && t("assigned", { name: thread.assignedTo }),
                        thread.people.map((person) => person.name).join(", "),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {page || more ? (
              <div className="ui-actions crm-pad">
                {page ? (
                  <button type="button" className="shell-btn" data-size="sm" onClick={() => onPage(page - 1)}>
                    {t("newer")}
                  </button>
                ) : null}
                {more ? (
                  <button type="button" className="shell-btn" data-size="sm" onClick={() => onPage(page + 1)}>
                    {t("older")}
                  </button>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <EmptyState title={t("emptyTitle")} body={t("emptyBody")} />
        )
      }
    </QueryState>
  );
}

function Drafts({ open, onGo }: { open: string | undefined; onGo: (place: Place) => void }) {
  const t = useT("mail");
  const format = useFormat();
  const query = useQuery({
    queryKey: DRAFTS,
    queryFn: () => request<{ drafts: DraftView[] }>("/api/mail/drafts"),
    refetchInterval: 30_000,
  });
  return (
    <QueryState query={query} what={t("view_drafts")}>
      {({ drafts }) =>
        drafts.length ? (
          <ul className="post-rows">
            {drafts.map((draft) => (
              <li key={draft.id}>
                <button
                  type="button"
                  className="post-row"
                  aria-current={draft.id === open ? "true" : undefined}
                  onClick={() => onGo({ draft: draft.id })}
                >
                  <span className="post-row-top">
                    <span className="post-row-who">
                      {draft.to.length ? t("draftTo", { names: format.list(draft.to) }) : t("draftNoOne")}
                    </span>
                    <time dateTime={draft.updatedAt}>{format.day(draft.updatedAt)}</time>
                  </span>
                  <span className="post-row-subject">{draft.subject || t("noSubject")}</span>
                  <span className="post-row-marks">
                    {draft.error
                      ? t("draftRefused")
                      : draft.state === "waiting" && draft.sendAt
                        ? t("draftWaiting", { when: format.dateTime(draft.sendAt) })
                        : draft.mailbox.name}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title={t("noDraftsTitle")} body={t("noDraftsBody")} />
        )
      }
    </QueryState>
  );
}
