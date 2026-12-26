import { z } from "zod";
import { loadAccess, type CrmContext } from "@/lib/access/context";
import { may, maySettings, reaches, readableWhere } from "@/lib/access/permissions";
import { workspaceTx, type Tx } from "@/lib/db";
import { readableChanges, type HistoryRow } from "@/lib/history/read";
import { actorWords } from "@/lib/history/record";
import { forbidden, invalid, notFound } from "@/lib/http/errors";
import { offersWhere } from "@/lib/deals/offers";
import { subjectsOf } from "@/lib/records/attached";
import type { Note } from "@prisma/client";
import { definitionFor, type RecordDefinition } from "@/lib/records/definitions";
import { factsOf, findReadable, type By } from "@/lib/records/engine";
import { propertyCards } from "@/lib/properties/cards";
import { notify } from "@/lib/records/notifications";
import { mailEntries, type MailEntry } from "@/lib/mailbox/on-records";
import type { SupportPermissions } from "@/lib/support/permissions";
import { formatReference } from "@/lib/support/reference";
import { juniorWhere } from "@/lib/support/tickets";
import { websiteCodes } from "@/lib/support/website-codes";

export type TimelineEntry = { id: string; at: string; by: string } & (
  | { kind: "change"; action: string; recordType: string; recordLabel: string; changes: HistoryRow["changes"]; run?: string }
  | { kind: "note"; text: string; mentions: string[]; mine: boolean }
  | {
      kind: "event";
      eventId: string;
      name: string;
      startsAt: string;
      endsAt: string;
      status: string;
      interest: number | null;
      feedback: string | null;
    }
  | { kind: "task"; name: string; dueAt: string | null; doneAt: string | null }
  | {
      kind: "call";
      startedAt: string;
      direction: string;
      result: string;
      seconds: number | null;
      phone: string | null;
      note: string | null;
      source: string;
    }
  | { kind: "file"; name: string; status: string; size: number; mime: string | null }
  | { kind: "offer"; amount: string; currency: string; side: string; status: string; deal: { id: string; name: string } }
  | {
      /** A website conversation, or with `homes` the property cards sent in it. */
      kind: "conversation";
      ticketId: string;
      reference: string;
      subject: string;
      status: string;
      website: string;
      homes: string[];
    }
  | Omit<MailEntry, "id" | "at" | "by">
);

export const TIMELINE_KINDS = ["change", "note", "file", "event", "task", "call", "offer", "conversation", "mail"] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];
const PAGE = 40;

/**
 * Everything that happened with a record in one list, newest first. `before` is the time of the last entry shown,
 * `kind` narrows it to one kind. Events, tasks, calls and offers appear only to people who may read them, and
 * conversations to people with a support level (`support`) who could open them in the inbox.
 */
export async function readTimeline(
  by: By,
  definition: RecordDefinition,
  id: string,
  before?: string,
  kind?: TimelineKind,
  support: SupportPermissions | null = null,
): Promise<{ entries: TimelineEntry[]; more: boolean }> {
  const until = before ? new Date(before) : null;
  if (until && Number.isNaN(until.getTime())) throw invalid("This page of the timeline does not exist.");
  return workspaceTx(by.workspaceId, async (db) => {
    const row = await findReadable(db, by.access, definition, id);
    if (!may(by.access, definition.type, "stream", factsOf(row))) throw forbidden();
    const subjects = await subjectsOf(db, definition, row);
    // The lead a contact came from keeps its own field history, under its own rights.
    const own = subjects.filter((subject) => subject.recordType === definition.type);
    const time = until ? { createdAt: { lt: until } } : {};
    const page = { orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }], take: PAGE + 1 };
    const wanted = (name: TimelineKind) => !kind || kind === name;
    const changes = wanted("change") ? await db.changeEntry.findMany({ where: { OR: own, ...time }, ...page }) : [];
    const notes = wanted("note") ? await db.note.findMany({ where: { OR: subjects, ...time }, ...page }) : [];
    const files = wanted("file")
      ? await db.file.findMany({ where: { OR: subjects, status: { not: "UPLOADING" }, visibility: "PRIVATE", ...time }, ...page })
      : [];
    const idsOf = (type: string) => subjects.filter((entry) => entry.recordType === type).map((entry) => entry.recordId);
    const attends = [
      { contactIds: { hasSome: idsOf("contact") } },
      { leadId: { in: idsOf("lead") } },
      { propertyId: { in: idsOf("property") } },
      { dealId: { in: idsOf("deal") } },
    ];
    const readable = (type: "event" | "task" | "call") => ({ AND: [readableWhere(by.access, type), time] });
    const events = wanted("event") ? await db.event.findMany({ where: { OR: attends, ...readable("event") }, ...page }) : [];
    const tasks = wanted("task")
      ? await db.task.findMany({ where: { OR: subjects, step: null, ...readable("task") }, ...page })
      : [];
    const calls = wanted("call") ? await db.callLog.findMany({ where: { OR: subjects, ...readable("call") }, ...page }) : [];
    const offered = [
      { dealId: { in: idsOf("deal") } },
      { contactId: { in: idsOf("contact") } },
      { deal: { is: { propertyId: { in: idsOf("property") } } } },
    ];
    const offers = wanted("offer")
      ? await db.offer.findMany({
          where: { AND: [{ OR: offered }, offersWhere(by.access), time] },
          include: { deal: { select: { id: true, name: true } } },
          ...page,
        })
      : [];
    const talks =
      wanted("conversation") && support
        ? await conversationEntries(
            db,
            by,
            support,
            { contact: idsOf("contact"), lead: idsOf("lead"), property: idsOf("property") },
            until,
          )
        : [];
    const mails =
      wanted("mail") && ["lead", "contact", "company"].includes(definition.type)
        ? await mailEntries(db, by, subjects, until, PAGE + 1)
        : [];
    const people = await db.membership.findMany({ select: { userId: true, user: { select: { name: true } } } });
    const names = new Map(people.map((member) => [member.userId, member.user.name]));
    const entries: TimelineEntry[] = [
      ...changes.map((entry) => ({
        kind: "change" as const,
        id: entry.id,
        at: entry.createdAt.toISOString(),
        by: actorWords(entry),
        action: entry.action,
        recordType: entry.recordType,
        recordLabel: entry.recordLabel,
        changes: readableChanges(by.access, entry.recordType, entry.changes as HistoryRow["changes"]),
        run: entry.actorKind === "AUTOMATION" && entry.actorId && maySettings(by.access, "workspace") ? entry.actorId : undefined,
      })),
      ...notes.map((note) => ({
        kind: "note" as const,
        id: note.id,
        at: note.createdAt.toISOString(),
        by: note.authorName,
        text: note.text,
        mentions: note.mentionIds.map((user) => names.get(user) ?? "").filter(Boolean),
        mine: note.authorId === by.access.userId,
      })),
      ...files.map((file) => ({
        kind: "file" as const,
        id: file.id,
        at: file.createdAt.toISOString(),
        by: names.get(file.uploadedById ?? "") ?? "",
        name: file.name,
        status: file.status,
        size: file.size,
        mime: file.mime,
      })),
      ...events.map((event) => ({
        kind: "event" as const,
        id: event.id,
        eventId: event.id,
        at: event.createdAt.toISOString(),
        by: names.get(event.createdById ?? "") ?? "",
        name: event.name,
        startsAt: event.startsAt.toISOString(),
        endsAt: event.endsAt.toISOString(),
        status: event.status,
        interest: event.interest,
        feedback: event.feedback,
      })),
      ...tasks.map((task) => ({
        kind: "task" as const,
        id: task.id,
        at: task.createdAt.toISOString(),
        by: names.get(task.createdById ?? "") ?? "",
        name: task.name,
        dueAt: task.dueAt?.toISOString() ?? null,
        doneAt: task.doneAt?.toISOString() ?? null,
      })),
      ...calls.map((call) => ({
        kind: "call" as const,
        id: call.id,
        at: call.createdAt.toISOString(),
        by: names.get(call.createdById ?? "") ?? "",
        startedAt: call.startedAt.toISOString(),
        direction: call.direction,
        result: call.result,
        seconds: call.seconds,
        phone: call.phone,
        note: call.note,
        source: call.source,
      })),
      ...offers.map((offer) => ({
        kind: "offer" as const,
        id: offer.id,
        at: offer.createdAt.toISOString(),
        by: names.get(offer.createdById ?? "") ?? "",
        amount: String(offer.amount),
        currency: offer.currency,
        side: offer.side,
        status: offer.status,
        deal: offer.deal,
      })),
      ...talks.map(({ byId, ...entry }) => ({ ...entry, by: entry.by || (names.get(byId ?? "") ?? "") })),
      ...mails,
    ].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
    return { entries: entries.slice(0, PAGE), more: entries.length > PAGE };
  });
}

type Talk = Extract<TimelineEntry, { kind: "conversation" }> & { byId: string | null };

/** Conversations with these people or about this property, and the property cards sent in them. */
async function conversationEntries(
  db: Tx,
  by: By,
  support: SupportPermissions,
  ids: { contact: string[]; lead: string[]; property: string[] },
  until: Date | null,
): Promise<Talk[]> {
  const time = until ? { createdAt: { lt: until } } : {};
  const open = {
    AND: [
      { OR: [{ contactId: { in: ids.contact } }, { leadId: { in: ids.lead } }, { propertyId: { in: ids.property } }] },
      juniorWhere(!support.handleAny, by.access.userId),
    ],
    isSpam: false,
  };
  const page = { orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }], take: PAGE + 1 };
  const website = { select: { name: true } };
  const tickets = await db.supportTicket.findMany({ where: { ...open, ...time }, include: { website }, ...page });
  const sent = await db.supportMessage.findMany({
    where: { ticket: { is: open }, propertyIds: { isEmpty: false }, ...time },
    include: { ticket: { include: { website } } },
    ...page,
  });
  if (!tickets.length && !sent.length) return [];
  const codes = await websiteCodes(by.workspaceId);
  const cards = await propertyCards(
    db,
    sent.flatMap((message) => message.propertyIds),
  );
  const entry = (ticket: (typeof sent)[number]["ticket"]) => ({
    ...{ kind: "conversation" as const, ticketId: ticket.id, status: ticket.status, website: ticket.website.name },
    ...{ reference: formatReference(codes.get(ticket.websiteId), ticket.number) },
    subject: ticket.translatedSubject ?? ticket.subject,
  });
  return [
    ...tickets.map((ticket) => ({
      ...entry(ticket),
      ...{ id: ticket.id, at: ticket.createdAt.toISOString(), homes: [], byId: null },
      by: ticket.requesterName || ticket.requesterEmail || "",
    })),
    ...sent.map((message) => ({
      ...entry(message.ticket),
      ...{ id: message.id, at: message.createdAt.toISOString(), byId: message.authorUserId },
      by: message.authorUserId ? "" : "Chatbot",
      homes: message.propertyIds.map((id) => cards.get(id)?.name).filter((name): name is string => Boolean(name)),
    })),
  ];
}

export const noteInput = z.object({
  text: z.string().trim().min(1, "Write a note first.").max(10_000),
  mentionIds: z.array(z.string().max(40)).max(20).default([]),
});

/** Adds a note. People named in it are told, if they may see the record at all. */
export async function addNote(
  by: Pick<CrmContext, "workspaceId" | "access" | "actor" | "defaultTeamId" | "workspace">,
  definition: RecordDefinition,
  id: string,
  { text, mentionIds }: z.infer<typeof noteInput>,
): Promise<string> {
  const wanted = [...new Set(mentionIds)];
  if (!wanted.every((user) => reaches(by.access, "mention", user))) throw forbidden("You cannot mention one of these people.");
  return workspaceTx(by.workspaceId, async (db) => {
    const row = await findReadable(db, by.access, definition, id);
    if (!may(by.access, definition.type, "stream", factsOf(row))) throw forbidden();
    const members = await db.membership.findMany({
      where: { userId: { in: wanted }, deactivatedAt: null },
      select: { userId: true, kind: true, user: { select: { name: true } } },
    });
    if (members.length !== wanted.length) throw notFound("One of these people");
    for (const member of members) {
      const access = await loadAccess(by.workspace, member.userId, member.kind);
      if (!may(access, definition.type, "read", factsOf(row)))
        throw invalid(`${member.user.name} cannot see this record. Add them to it first.`);
    }
    const note = await db.note.create({
      data: {
        workspaceId: by.workspaceId,
        recordType: definition.type,
        recordId: id,
        authorId: by.actor.id,
        // Through an AI app, the note says so.
        authorName: actorWords({ actorName: by.actor.name, via: by.actor.via }),
        text,
        mentionIds: wanted,
      },
    });
    const subject = { recordType: definition.type, recordId: id, label: row.name };
    await notify(db, by.workspaceId, by.actor, wanted, "mentioned", subject);
    return note.id;
  });
}

export type NoteView = {
  id: string;
  recordType: string;
  recordId: string;
  text: string;
  author: string;
  authorId: string | null;
  createdAt: string;
};
const noteView = (note: Note): NoteView => ({
  ...{ id: note.id, recordType: note.recordType, recordId: note.recordId, text: note.text },
  ...{ author: note.authorName, authorId: note.authorId, createdAt: note.createdAt.toISOString() },
});

/** The notes written on one record, newest first, for people who may follow it. */
export async function listNotes(
  by: By,
  definition: RecordDefinition,
  id: string,
  page = 1,
): Promise<{ notes: NoteView[]; total: number }> {
  return workspaceTx(by.workspaceId, async (db) => {
    const row = await findReadable(db, by.access, definition, id);
    if (!may(by.access, definition.type, "stream", factsOf(row))) throw forbidden();
    const where = { recordType: definition.type, recordId: id };
    const notes = await db.note.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (Math.max(1, page) - 1) * PAGE,
      take: PAGE,
    });
    return { notes: notes.map(noteView), total: await db.note.count({ where }) };
  });
}

/** A note with the record it hangs on. "Not found" also when the person may not follow that record. */
async function findNote(db: Tx, by: Pick<By, "access">, id: string): Promise<Note> {
  const note = await db.note.findFirst({ where: { id } });
  const definition = note && definitionFor(note.recordType);
  if (!note || !definition) throw notFound("This note");
  const row = await findReadable(db, by.access, definition, note.recordId).catch(() => null);
  if (!row || !may(by.access, definition.type, "stream", factsOf(row))) throw notFound("This note");
  return note;
}

export async function getNote(by: By, id: string): Promise<NoteView> {
  return workspaceTx(by.workspaceId, async (db) => noteView(await findNote(db, by, id)));
}

/** The author changes the words of their own note; an admin changes any. */
export async function changeNote(by: By, id: string, text: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const note = await findNote(db, by, id);
    if (note.authorId !== by.access.userId && !by.access.admin) throw notFound("This note");
    await db.note.update({ where: { id }, data: { text } });
  });
}

/** The author removes their own note; an admin removes any. */
export async function deleteNote(by: By, id: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const note = await db.note.findFirst({ where: { id } });
    if (!note || (note.authorId !== by.access.userId && !by.access.admin)) throw notFound("This note");
    await db.note.delete({ where: { id } });
  });
}
