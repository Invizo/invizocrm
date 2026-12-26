"use client";

import Link from "next/link";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { CallForm } from "@/components/crm/calendar/call-form";
import { EventForm } from "@/components/crm/calendar/event-form";
import { useSpan } from "@/components/crm/calendar/shared";
import { TaskForm } from "@/components/crm/calendar/task-list";
import { Changes } from "@/components/crm/records/changes";
import { useColleagues } from "@/components/crm/records/shared";
import { useFormat, useOffers, useWorkspace } from "@/components/invizo/layout/workspace-context";
import { Card } from "@/components/invizo/ui/card";
import { CardHeader } from "@/components/invizo/ui/card-header";
import { askFirst } from "@/components/invizo/ui/confirm";
import { Field, SelectField } from "@/components/invizo/ui/field";
import { LoadError } from "@/components/invizo/ui/load-error";
import { historySentence } from "@/lib/history/words";
import { request } from "@/lib/http/client";
import { useSave } from "@/lib/http/use-save";
import { useT } from "@/lib/i18n/client";
import type { TimelineEntry } from "@/lib/records/timeline";

const KINDS = ["note", "event", "task", "call", "conversation", "mail", "offer", "file", "change"] as const;
export type TimelineRecord = { type: string; id: string; name: string; phone?: string };

type Page = { entries: TimelineEntry[]; more: boolean };

/** Everything that happened with a record in one list, newest first, or one kind of it. */
export function Timeline({
  path,
  record,
  updatedAt,
  mayEdit,
}: {
  path: string;
  record: TimelineRecord;
  updatedAt: string;
  mayEdit: boolean;
}) {
  const t = useT("records");
  const s = useT("settings");
  const k = useT("calendar");
  const d = useT("deals");
  const c = useT("common");
  const span = useSpan();
  const [kind, setKind] = useState<string>("");
  const format = useFormat();
  const { admin } = useWorkspace();
  const colleagues = useColleagues();
  const names = useMemo(() => new Map(colleagues.data?.people.map((entry) => [entry.id, entry.name])), [colleagues.data]);
  const timeline = useInfiniteQuery({
    queryKey: ["timeline", path, updatedAt, kind],
    queryFn: ({ pageParam }) =>
      request<Page>(
        `${path}/timeline?${new URLSearchParams({ ...(pageParam && { before: pageParam }), ...(kind && { kind }) })}`,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => (last.more ? last.entries.at(-1)?.at : undefined),
    // A new file is checked in the background, so look again until it is done.
    refetchInterval: (query) =>
      query.state.data?.pages[0]?.entries.some((entry) => entry.kind === "file" && entry.status === "PROCESSING") ? 3000 : false,
  });
  const refresh = [["timeline", path]];
  const removeNote = useSave((id: string) => request(`/api/notes/${id}`, { method: "DELETE" }), { refresh });
  const removeFile = useSave((id: string) => request(`/api/files/${id}`, { method: "DELETE" }), { refresh });
  const entries = timeline.data?.pages.flatMap((page) => page.entries);
  return (
    <Card>
      <CardHeader actions={mayEdit ? <AddFile path={path} /> : null}>{t("timeline_title")}</CardHeader>
      <NoteForm path={path} />
      <Actions record={record} />
      <div className="shell-segment timeline-kinds" role="group" aria-label={t("timelineShow")}>
        {(["", ...KINDS] as const).map((entry) => (
          <button key={entry} type="button" aria-pressed={kind === entry} onClick={() => setKind(entry)}>
            {t(entry ? `timelineKind_${entry}` : "timelineAll")}
          </button>
        ))}
      </div>
      {timeline.isError && !entries ? (
        <LoadError message={c("loadFailed", { what: t("timeline_title") })} onRetry={() => void timeline.refetch()} />
      ) : !entries ? (
        <p role="status" className="crm-pad">
          {c("loading")}
        </p>
      ) : entries.length === 0 ? (
        <p className="muted crm-pad">{t(kind ? "timelineNone" : "historyEmpty")}</p>
      ) : (
        <ul className="ui-rows">
          {entries.map((entry) => (
            <li key={entry.id} style={{ display: "block" }}>
              {entry.kind === "note" ? (
                <>
                  <p className="crm-note">{entry.text}</p>
                  {entry.mentions.length ? (
                    <div className="muted">{t("noteTold", { names: entry.mentions.join(", ") })}</div>
                  ) : null}
                </>
              ) : entry.kind === "file" ? (
                <div style={{ overflowWrap: "anywhere" }}>
                  {entry.status === "READY" ? (
                    <a className="link" href={`/api/files/${entry.id}`} target="_blank" rel="noreferrer">
                      {entry.name}
                    </a>
                  ) : (
                    <>
                      <strong>{entry.name}</strong> {t(entry.status === "REJECTED" ? "fileRejected" : "fileChecking")}
                    </>
                  )}
                </div>
              ) : entry.kind === "event" ? (
                <>
                  <Link className="link" href={`/calendar?event=${entry.eventId}`}>
                    {entry.name}
                  </Link>
                  <div>
                    {span(entry.startsAt, entry.endsAt)}
                    {entry.status === "CANCELLED" ? `, ${k("cancelled").toLowerCase()}` : ""}
                  </div>
                  {entry.interest ? (
                    <div>
                      <span className="muted">{k("interest")}:</span> {k(`interest_${entry.interest as 1}`)}
                    </div>
                  ) : null}
                  {entry.feedback ? <p className="crm-note">{entry.feedback}</p> : null}
                </>
              ) : entry.kind === "task" ? (
                <>
                  <strong>
                    {k("kind_task")}: {entry.name}
                  </strong>
                  {entry.doneAt || entry.dueAt ? (
                    <div>
                      {entry.doneAt
                        ? k("doneAt", { time: format.dateTime(entry.doneAt) })
                        : k("dueAt", { time: format.dateTime(entry.dueAt!) })}
                    </div>
                  ) : null}
                </>
              ) : entry.kind === "call" ? (
                <>
                  <strong>
                    {t(entry.source === "voice_agent" ? "callByAgent" : entry.direction === "in" ? "callIn" : "callOut")},{" "}
                    {k(`result_${entry.result as "answered"}`).toLowerCase()}
                  </strong>
                  <div className="muted">
                    {[
                      format.dateTime(entry.startedAt),
                      entry.seconds !== null && k("inMinutes", { count: Math.max(1, Math.round(entry.seconds / 60)) }),
                      entry.phone,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </div>
                  {entry.note ? <p className="crm-note">{entry.note}</p> : null}
                </>
              ) : entry.kind === "offer" ? (
                <>
                  <strong>
                    {d(entry.side === "seller" ? "counterOf" : "offerOf", { amount: format.money(entry.amount, entry.currency) })}
                  </strong>
                  , {d(`status_${entry.status as "DRAFT"}`).toLowerCase()}
                  {record.type === "deal" ? null : (
                    <div>
                      <Link className="link" href={`/deals/${entry.deal.id}`}>
                        {entry.deal.name}
                      </Link>
                    </div>
                  )}
                </>
              ) : entry.kind === "conversation" ? (
                <>
                  {entry.homes.length ? (
                    <strong>{t("chatSent", { homes: entry.homes.join(", ") })}</strong>
                  ) : (
                    <strong>
                      {t("chatOn", { website: entry.website })}: {entry.subject}
                    </strong>
                  )}
                  <div>
                    <Link className="link" href={`/support/inbox?ticket=${entry.ticketId}`}>
                      {t("chatOpen", { reference: entry.reference })}
                    </Link>
                  </div>
                </>
              ) : entry.kind === "mail" ? (
                <>
                  <strong>{entry.subject}</strong>
                  {entry.snippet ? <p className="crm-note">{entry.snippet}</p> : null}
                  <div>
                    <Link className="link" href={`/mail?message=${entry.messageId}`}>
                      {t("mailOpen", { count: entry.count })}
                    </Link>
                  </div>
                </>
              ) : (
                <>
                  <strong>{historySentence(entry)}</strong>
                  {entry.action === "created" ? null : <Changes changes={entry.changes} names={names} />}
                </>
              )}
              <div className="muted">
                {entry.kind === "change" && entry.run ? (
                  <Link className="link" href={`/settings/automation?run=${entry.run}`}>
                    {entry.by}
                  </Link>
                ) : (
                  entry.by
                )}
                {entry.by ? ", " : ""}
                <time dateTime={entry.at}>{format.dateTime(entry.at)}</time>
                {entry.kind === "note" && (entry.mine || admin) ? (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="link crm-inline-action"
                      onClick={async () => {
                        if (await askFirst(t("noteDeleteQuestion"), t("noteDelete"))) void removeNote.run(entry.id);
                      }}
                    >
                      {t("noteDelete")}
                    </button>
                  </>
                ) : null}
                {entry.kind === "file" && mayEdit ? (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="link crm-inline-action"
                      onClick={async () => {
                        if (await askFirst(t("fileDeleteQuestion", { name: entry.name }), t("fileDelete")))
                          void removeFile.run(entry.id);
                      }}
                    >
                      {t("fileDelete")}
                    </button>
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {timeline.hasNextPage ? (
        <div className="crm-pad">
          <button type="button" className="shell-btn" onClick={() => void timeline.fetchNextPage()}>
            {s("historyMore")}
          </button>
        </div>
      ) : null}
    </Card>
  );
}

/** What can be planned or written down for this record. */
function Actions({ record }: { record: TimelineRecord }) {
  const k = useT("calendar");
  const offers = useOffers();
  const [open, setOpen] = useState<"event" | "task" | "call" | "plan" | null>(null);
  const linked = { id: record.id, name: record.name };
  const isPerson = record.type === "contact" || record.type === "lead";
  const close = () => setOpen(null);
  const choices = [
    ...(offers("event:create") && ["contact", "lead", "property"].includes(record.type)
      ? [{ key: "event" as const, label: k(record.type === "property" ? "bookViewing" : "addEvent") }]
      : []),
    ...(offers("call:create") && isPerson ? [{ key: "call" as const, label: k("logCall") }] : []),
    ...(offers("task:create") ? [{ key: "task" as const, label: k("addTask") }] : []),
    ...(offers("task:create") && isPerson ? [{ key: "plan" as const, label: k("planCall") }] : []),
  ];
  if (!choices.length) return null;
  return (
    <div className="ui-actions timeline-actions">
      {choices.map((choice) => (
        <button key={choice.key} type="button" className="shell-btn" data-size="sm" onClick={() => setOpen(choice.key)}>
          {choice.label}
        </button>
      ))}
      {open === "event" ? (
        <EventForm
          from={{
            contacts: record.type === "contact" ? [linked] : [],
            property: record.type === "property" ? linked : undefined,
            leadId: record.type === "lead" ? record.id : undefined,
          }}
          onClose={close}
        />
      ) : null}
      {open === "task" || open === "plan" ? (
        <TaskForm record={record} kind={open === "plan" ? "call" : "task"} onClose={close} />
      ) : null}
      {open === "call" ? <CallForm record={record} phone={record.phone} onClose={close} /> : null}
    </div>
  );
}

function NoteForm({ path }: { path: string }) {
  const t = useT("records");
  const offers = useOffers();
  const { userId } = useWorkspace();
  const colleagues = useColleagues();
  const [text, setText] = useState("");
  const [mention, setMention] = useState("");
  const save = useSave(() => request(`${path}/notes`, { body: { text, mentionIds: mention ? [mention] : [] } }), {
    quiet: true,
    done: t("noteAdded"),
    refresh: [["timeline", path]],
    onDone: () => {
      setText("");
      setMention("");
    },
  });
  return (
    <form
      className="ui-form crm-pad"
      onSubmit={(event) => {
        event.preventDefault();
        void save.run();
      }}
    >
      <Field label={t("noteLabel")} error={save.fields.text ?? save.error?.message}>
        {(ids) => <textarea {...ids} className="ui-input" value={text} onChange={(event) => setText(event.target.value)} />}
      </Field>
      <div className="ui-actions" style={{ alignItems: "flex-end" }}>
        {offers("mention") ? (
          <SelectField
            label={t("noteMention")}
            value={mention}
            onChange={setMention}
            options={[
              { value: "", label: t("nobody") },
              ...(colleagues.data?.people ?? [])
                .filter((person) => person.mentionable && person.id !== userId)
                .map((person) => ({ value: person.id, label: person.name })),
            ]}
          />
        ) : null}
        <button type="submit" className="shell-btn" disabled={save.busy || !text.trim()}>
          {t("noteAdd")}
        </button>
      </div>
    </form>
  );
}

/** Sends the file straight to storage. The worker checks it before anyone can open it. */
function AddFile({ path }: { path: string }) {
  const t = useT("records");
  const input = useRef<HTMLInputElement>(null);
  const send = useSave(
    async (file: File) => {
      const { id, uploadUrl } = await request<{ id: string; uploadUrl: string }>(`${path}/files`, {
        body: { name: file.name, size: file.size },
      });
      const sent = await fetch(uploadUrl, { method: "PUT", body: file }).catch(() => null);
      if (!sent?.ok) throw new Error("upload");
      await request(`/api/files/${id}`, { method: "POST" });
    },
    { quiet: true, done: t("fileAdded"), refresh: [["timeline", path]] },
  );
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void send.run(file);
        }}
      />
      <button type="button" className="shell-btn" data-size="sm" disabled={send.busy} onClick={() => input.current?.click()}>
        {t("fileAdd")}
      </button>
      {send.error ? (
        <span role="alert" className="ui-error">
          {send.error.status === 500 ? t("fileFailed") : send.error.message}
        </span>
      ) : null}
    </>
  );
}
