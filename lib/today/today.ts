import { mayField, may, readableWhere, type RecordFacts } from "@/lib/access/permissions";
import { listEvents, type EventView } from "@/lib/calendar/events";
import { listTasks, type TaskView } from "@/lib/calendar/tasks";
import { addDays, localTime, momentOf, type Day } from "@/lib/calendar/time";
import { workspaceTx, type Tx } from "@/lib/db";
import { listOffers, type OfferRow } from "@/lib/deals/offers";
import type { By } from "@/lib/records/engine";
import { assignedWithin } from "@/lib/results/scope";
import type { BranchFilter } from "@/lib/workspace/branches";
import { lastWritten, waitingChats, type WaitingChat } from "@/lib/today/conversations";

const HOUR = 3_600_000;
/** An older missed call is no longer someone waiting at the phone. */
const MISSED_FOR = 30 * 24 * HOUR;
const EXPIRING = 48 * HOUR;
const SHOWN = 100;

export type WaitingFor = "lead" | "conversation" | "assistant_down" | "passed_on" | "missed_call" | "callback";

/** Whose people: one person's own with what nobody has taken, or everyone the viewer may compare. */
export type Whose = { all: boolean; ids: string[]; nobody: boolean; branch?: BranchFilter };

/** Someone who needs an answer. Each person is listed once, from the first moment they waited. */
export type Waiting = {
  /** A conversation stands for itself only while nobody linked it to a person. */
  type: "lead" | "contact" | "conversation";
  id: string;
  slug: "leads" | "contacts" | null;
  name: string;
  since: string;
  why: WaitingFor[];
  phone: string | null;
  /** What they wrote, or what the planned call is about. */
  message: string | null;
  property: string | null;
  propertyId: string | null;
  /** The planned call that a logged call finishes. */
  taskId: string | null;
  /** The conversation that waits for a reply. */
  ticketId: string | null;
  /** Nobody looks after this lead yet, so it waits for everyone who may see it. */
  unassigned: boolean;
  /** The colleague who looks after them. */
  agentId: string | null;
  mayEdit: boolean;
};

export type TodayView = {
  day: Day;
  waiting: Waiting[];
  moreWaiting: boolean;
  events: EventView[];
  /** Phone numbers of the contacts in today's events, by contact. */
  phones: Record<string, string>;
  tasks: TaskView[];
  offers: OfferRow[];
  /** An admin's workspace without a single contact, lead or property. */
  fresh: boolean;
};

const keyOf = (row: { recordType: string | null; recordId: string | null }) => `${row.recordType}:${row.recordId}`;

const isFresh = (workspaceId: string) =>
  workspaceTx(workspaceId, async (db) => {
    const first = { select: { id: true } };
    return !(await db.contact.findFirst(first)) && !(await db.lead.findFirst(first)) && !(await db.property.findFirst(first));
  });

/** What the signed-in person has to do now: who waits, and what is booked and due today. */
export async function readToday(by: By & { workspace: { timeZone: string } }, now = new Date()): Promise<TodayView> {
  const { timeZone } = by.workspace;
  const { day } = localTime(now, timeZone);
  const ends = momentOf(addDays(day, 1), 0, timeZone);
  const range = { from: momentOf(day, 0, timeZone), to: ends, person: "me" };
  const [{ waiting, callTasks }, events, tasks, offers] = await Promise.all([
    workspaceTx(by.workspaceId, (db) => readWaiting(db, by, now)),
    listEvents(by, range),
    listTasks(by, { person: "me" }),
    listOffers(by, { state: "open", mine: "1" }),
  ]);
  return {
    day,
    fresh: by.access.admin && !waiting.length && (await isFresh(by.workspaceId)),
    waiting: waiting.slice(0, SHOWN),
    moreWaiting: waiting.length > SHOWN,
    events,
    phones: await phonesOf(
      by,
      events.flatMap((event) => event.contacts.map((contact) => contact.id)),
    ),
    tasks: tasks.filter((task) => task.dueAt && Date.parse(task.dueAt) < ends.getTime() && !callTasks.has(task.id)),
    offers: offers.filter(({ expiresAt }) => {
      const left = expiresAt ? Date.parse(expiresAt) - now.getTime() : 0;
      return left > 0 && left <= EXPIRING;
    }),
  };
}

export async function readWaiting(
  db: Tx,
  by: Pick<By, "access" | "workspaceId">,
  now: Date,
  whose: Whose = { all: false, ids: [by.access.userId], nobody: true },
): Promise<{ waiting: Waiting[]; callTasks: Set<string> }> {
  const { access } = by;
  // What nobody has taken yet waits for everyone who may see it.
  const theirs = assignedWithin(whose);
  const people = { recordType: { in: ["lead", "contact"] }, recordId: { not: null } };
  const [newLeads, missed, callbacks, chats] = await Promise.all([
    db.lead.findMany({
      where: {
        AND: [readableWhere(access, "lead"), { status: "NEW", erasedAt: null }, theirs],
      },
      orderBy: { createdAt: "asc" },
      take: 500,
    }),
    db.callLog.findMany({
      where: {
        AND: [
          readableWhere(access, "call"),
          { ...people, direction: "in", result: { notIn: ["answered", "wrong_number"] } },
          { startedAt: { gte: new Date(now.getTime() - MISSED_FOR) } },
          theirs,
        ],
      },
      orderBy: { startedAt: "asc" },
      take: 500,
    }),
    db.task.findMany({
      where: {
        AND: [
          readableWhere(access, "task"),
          { ...people, kind: "call", doneAt: null, OR: [{ dueAt: null }, { dueAt: { lte: now } }] },
          theirs,
        ],
      },
      orderBy: { createdAt: "asc" },
      take: 500,
    }),
    waitingChats(db, access.userId, now, whose),
  ]);

  const answered = await lastAnswers(db, [...newLeads.map((lead) => lead.id), ...missed.map((call) => call.recordId!)]);
  type Found = Pick<Waiting, "why" | "taskId" | "ticketId"> & { since: Date; about: string | null };
  const found = new Map<string, Found>();
  const add = (
    key: string,
    why: WaitingFor,
    since: Date,
    about: string | null,
    { taskId = null, ticketId = null }: { taskId?: string | null; ticketId?: string | null } = {},
  ) => {
    const before = found.get(key);
    found.set(key, {
      why: before ? [...new Set([...before.why, why])] : [why],
      since: before && before.since < since ? before.since : since,
      about: before?.about ?? about,
      taskId: before?.taskId ?? taskId,
      ticketId: before?.ticketId ?? ticketId,
    });
  };
  for (const lead of newLeads) if (!answered.has(`lead:${lead.id}`)) add(`lead:${lead.id}`, "lead", lead.createdAt, null);
  for (const call of missed) {
    const reply = answered.get(keyOf(call));
    if (!reply || reply < call.startedAt) add(keyOf(call), "missed_call", call.startedAt, call.note);
  }
  for (const task of callbacks) add(keyOf(task), "callback", task.dueAt ?? task.createdAt, task.notes, { taskId: task.id });
  const personOf = (chat: WaitingChat) =>
    chat.contactId ? `contact:${chat.contactId}` : chat.leadId ? `lead:${chat.leadId}` : null;
  for (const chat of chats) {
    const person = personOf(chat);
    if (person) add(person, chat.why, chat.since, chat.said, { ticketId: chat.ticketId });
  }

  const idsOf = (type: string) => [...found.keys()].filter((key) => key.startsWith(`${type}:`)).map((key) => key.split(":")[1]);
  const [leads, contacts] = await Promise.all([
    db.lead.findMany({ where: { AND: [{ id: { in: idsOf("lead") }, erasedAt: null }, readableWhere(access, "lead")] } }),
    db.contact.findMany({ where: { AND: [{ id: { in: idsOf("contact") }, erasedAt: null }, readableWhere(access, "contact")] } }),
  ]);
  const reads = (field: string) => mayField(access, "lead", field, "read");
  const listed = new Set([...leads.map((lead) => `lead:${lead.id}`), ...contacts.map((contact) => `contact:${contact.id}`)]);
  // Not linked to anyone yet, or to someone this person may not open.
  const alone = chats.filter((chat) => !listed.has(personOf(chat) ?? ""));
  const asked = [
    ...(reads("propertyId") ? leads.flatMap((lead) => lead.propertyId ?? []) : []),
    ...alone.flatMap((chat) => chat.propertyId ?? []),
  ];
  const places = await db.property.findMany({
    where: { AND: [{ id: { in: asked } }, readableWhere(access, "property")] },
    select: { id: true, name: true },
  });
  const placeOf = (id: string | null) => {
    const place = places.find((entry) => entry.id === id);
    return { property: place?.name ?? null, propertyId: place?.id ?? null };
  };
  const factsOf = (row: Omit<RecordFacts, "assignedIds"> & { assignedToId: string | null }): RecordFacts => ({
    ...row,
    assignedIds: [row.assignedToId],
  });
  const common = (type: "lead" | "contact", row: { id: string; name: string; assignedToId: string | null }) => {
    const { why, since, about, taskId, ticketId } = found.get(`${type}:${row.id}`)!;
    return { id: row.id, name: row.name, why, since: since.toISOString(), taskId, ticketId, message: about };
  };
  const waiting: Waiting[] = [
    ...leads.map((lead) => {
      const base = common("lead", lead);
      return {
        ...base,
        type: "lead" as const,
        slug: "leads" as const,
        message: base.message ?? (reads("message") ? lead.message : null),
        phone: reads("phone") ? lead.phone : null,
        ...placeOf(reads("propertyId") ? lead.propertyId : null),
        unassigned: lead.assignedToId === null,
        agentId: lead.assignedToId,
        mayEdit: may(access, "lead", "edit", factsOf(lead)),
      };
    }),
    ...contacts.map((contact) => ({
      ...common("contact", contact),
      type: "contact" as const,
      slug: "contacts" as const,
      phone: mayField(access, "contact", "phones", "read") ? (contact.phones[0] ?? null) : null,
      ...placeOf(null),
      unassigned: false,
      agentId: contact.assignedToId,
      mayEdit: may(access, "contact", "edit", factsOf(contact)),
    })),
    ...alone.map((chat) => ({
      type: "conversation" as const,
      id: chat.ticketId,
      slug: null,
      name: chat.name,
      since: chat.since.toISOString(),
      why: [chat.why],
      phone: chat.phone,
      message: chat.said,
      ...placeOf(chat.propertyId),
      taskId: null,
      ticketId: chat.ticketId,
      unassigned: chat.agentId === null,
      agentId: chat.agentId,
      mayEdit: false,
    })),
  ];
  return {
    waiting: waiting.sort((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id)),
    callTasks: new Set(callbacks.map((task) => task.id)),
  };
}

/** When each person was last answered, by anyone in the workspace: a colleague's call or reply counts as well. */
async function lastAnswers(db: Tx, ids: string[]): Promise<Map<string, Date>> {
  const [calls, letters] = await Promise.all([
    db.callLog.findMany({
      where: { recordId: { in: ids }, OR: [{ result: "answered" }, { direction: "out", result: "voicemail" }] },
      orderBy: { startedAt: "asc" },
      select: { recordType: true, recordId: true, startedAt: true },
    }),
    db.changeEntry.findMany({
      where: {
        recordId: { in: ids },
        recordType: { in: ["lead", "contact"] },
        action: { in: ["emailed", "messaged"] },
        actorKind: "PERSON",
      },
      orderBy: { createdAt: "asc" },
      select: { recordType: true, recordId: true, createdAt: true },
    }),
  ]);
  const last = await lastWritten(db, ids);
  const reached = [...calls, ...letters.map(({ createdAt, ...entry }) => ({ ...entry, startedAt: createdAt }))];
  for (const entry of reached) {
    const before = last.get(keyOf(entry));
    if (!before || before < entry.startedAt) last.set(keyOf(entry), entry.startedAt);
  }
  return last;
}

export async function phonesOf(by: By, ids: string[]): Promise<Record<string, string>> {
  if (!ids.length || !mayField(by.access, "contact", "phones", "read")) return {};
  const contacts = await workspaceTx(by.workspaceId, (db) =>
    db.contact.findMany({
      where: { AND: [{ id: { in: ids } }, readableWhere(by.access, "contact")] },
      select: { id: true, phones: true },
    }),
  );
  return Object.fromEntries(contacts.flatMap(({ id, phones }) => (phones[0] ? [[id, phones[0]]] : [])));
}
