import { randomUUID } from "node:crypto";
import type { Event, EventType, Prisma } from "@prisma/client";
import { z } from "zod";
import { may, mayCreate, permission, reaches, readableWhere, type RecordFacts } from "@/lib/access/permissions";
import { guestsOf, type Guest } from "@/lib/calendar/guests";
import { freeTimes, isFree, lockAgents, scheduleOf } from "@/lib/calendar/schedule";
import { localTime } from "@/lib/calendar/time";
import type { VisitFacts } from "@/lib/calendar/valuers";
import { EVENT_TYPES, EVENT_WORDS } from "@/lib/calendar/words";
import { syncSoon } from "@/lib/calendar/outside/accounts";
import { workspaceTx, type Tx } from "@/lib/db";
import { chatLanguage } from "@/lib/i18n/visitor-words";
import { diff, recordChange, type Actor } from "@/lib/history/record";
import { conflict, forbidden, invalid, notFound } from "@/lib/http/errors";
import { enqueue, type JobData } from "@/lib/queue/jobs";
import { isTimeZone } from "@/lib/regions";
import { DEFINITIONS } from "@/lib/records/definitions";
import { findReadable, type By } from "@/lib/records/engine";
import { notify } from "@/lib/records/notifications";

const moment = z.iso.datetime({ offset: true, error: "Choose a day and time." }).transform((value) => new Date(value));
const ids = z.array(z.string().max(40)).max(30);
const id = z.string().max(40).nullable();
const fields = z.object({
  type: z.enum(EVENT_TYPES),
  name: z.string().trim().max(200),
  startsAt: moment,
  endsAt: moment,
  timeZone: z.string().refine(isTimeZone, "Choose a time zone."),
  place: z.string().trim().max(300).nullable(),
  notes: z.string().trim().max(5000).nullable(),
  agentIds: ids,
  contactIds: ids,
  leadId: id,
  propertyId: id,
});
/** `force` saves although it overlaps another event of the same person, after the warning. */
export const eventInput = fields.partial().required({ type: true, startsAt: true, endsAt: true }).extend({
  force: z.boolean().optional(),
  /** The conversation it is booked from. */
  ticketId: id.optional(),
});
export const eventChange = fields.partial().extend({ force: z.boolean().optional() });

export type EventView = {
  id: string;
  /** False when only the person's calendar may be seen: then the event is a busy time without details. */
  open: boolean;
  type: EventType | null;
  status: Event["status"];
  name: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  place: string | null;
  notes: string | null;
  agentIds: string[];
  contacts: { id: string; name: string }[];
  leadId: string | null;
  property: { id: string; name: string } | null;
  source: string;
  interest: number | null;
  feedback: string | null;
  can: { edit: boolean; delete: boolean };
};

const factsOf = (event: Event): RecordFacts => ({
  assignedIds: event.agentIds,
  teamIds: event.teamIds,
  collaboratorIds: event.collaboratorIds,
  createdById: event.createdById,
  createdAt: event.createdAt,
});

/** Details with the names of linked records the person may read. The others are left out. */
async function viewsOf(db: Tx, by: Pick<By, "access">, events: Event[]): Promise<EventView[]> {
  const contactIds = [...new Set(events.flatMap((event) => event.contactIds))];
  const propertyIds = [...new Set(events.map((event) => event.propertyId).filter((value): value is string => Boolean(value)))];
  const select = { id: true, name: true };
  const contacts = contactIds.length
    ? await db.contact.findMany({ where: { AND: [{ id: { in: contactIds } }, readableWhere(by.access, "contact")] }, select })
    : [];
  const properties = propertyIds.length
    ? await db.property.findMany({ where: { AND: [{ id: { in: propertyIds } }, readableWhere(by.access, "property")] }, select })
    : [];
  return events.map((event) => {
    const open = may(by.access, "event", "read", factsOf(event));
    return {
      id: event.id,
      open,
      type: open ? event.type : null,
      status: event.status,
      name: open ? event.name : "Busy",
      startsAt: event.startsAt.toISOString(),
      endsAt: event.endsAt.toISOString(),
      timeZone: event.timeZone,
      place: open ? event.place : null,
      notes: open ? event.notes : null,
      agentIds: open ? event.agentIds : event.agentIds.filter((userId) => reaches(by.access, "calendar", userId)),
      contacts: open ? contacts.filter((contact) => event.contactIds.includes(contact.id)) : [],
      leadId: open ? event.leadId : null,
      property: (open && properties.find((property) => property.id === event.propertyId)) || null,
      source: event.source,
      interest: open ? event.interest : null,
      feedback: open ? event.feedback : null,
      can: { edit: may(by.access, "event", "edit", factsOf(event)), delete: may(by.access, "event", "delete", factsOf(event)) },
    };
  });
}

export const rangeQuery = z.object({
  from: moment,
  to: moment,
  person: z.string().max(40).optional(),
  team: z.string().max(40).optional(),
  type: z.enum(EVENT_TYPES).optional(),
});

/** Events in a stretch of time: those the person may read, and busy times of people whose calendar they may see. */
export async function listEvents(
  by: By,
  query: z.infer<typeof rangeQuery>,
  { outside = false }: { outside?: boolean } = {},
): Promise<EventView[]> {
  const { from, to, person, team, type } = query;
  if (to <= from || to.getTime() - from.getTime() > 100 * 86_400_000) throw invalid("Choose up to three months.");
  const reach = permission(by.access, "calendar");
  const visible: Prisma.EventWhereInput[] = [readableWhere(by.access, "event")];
  if (reach === "team") visible.push({ agentIds: { hasSome: by.access.teamUserIds } });
  return workspaceTx(by.workspaceId, async (db) => {
    const members = team ? await db.teamMember.findMany({ where: { teamId: team }, select: { userId: true } }) : [];
    const events = await db.event.findMany({
      where: {
        AND: [
          { startsAt: { lt: to }, endsAt: { gt: from }, status: { not: "CANCELLED" } },
          ...(reach === "all" ? [] : [{ OR: visible }]),
          ...(person ? [{ agentIds: { has: person === "me" ? by.access.userId : person } }] : []),
          ...(team ? [{ agentIds: { hasSome: members.map((member) => member.userId) } }] : []),
          // A filter by type must not tell what a busy time is.
          ...(type ? [{ type }, readableWhere(by.access, "event")] : []),
        ],
      },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      take: 2000,
    });
    const views = await viewsOf(db, by, events);
    if (!outside || type) return views;
    const busy = await db.busyTime.findMany({
      where: {
        AND: [
          { startsAt: { lt: to }, endsAt: { gt: from } },
          ...(reach === "all"
            ? []
            : [{ userId: { in: [by.access.userId, ...(reach === "team" ? by.access.teamUserIds : [])] } }]),
          ...(person ? [{ userId: person === "me" ? by.access.userId : person }] : []),
          ...(team ? [{ userId: { in: members.map((member) => member.userId) } }] : []),
        ],
      },
      orderBy: { startsAt: "asc" },
      take: 2000,
    });
    return [...views, ...busy.map(busyView)].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  });
}

/** Time taken in somebody's own calendar outside. Nobody sees more than that, because no more is kept. */
const busyView = (row: { id: string; userId: string; startsAt: Date; endsAt: Date }): EventView => ({
  ...{ id: `busy-${row.id}`, open: false, type: null, status: "PLANNED", name: "Busy", source: "outside" },
  ...{ startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(), timeZone: "UTC", agentIds: [row.userId] },
  ...{ place: null, notes: null, contacts: [], leadId: null, property: null, interest: null, feedback: null },
  can: { edit: false, delete: false },
});

async function findEvent(db: Tx, by: Pick<By, "access">, eventId: string): Promise<Event> {
  const found = await db.event.findFirst({ where: { AND: [{ id: eventId }, readableWhere(by.access, "event")] } });
  if (!found) throw notFound("This event");
  return found;
}

/** `untold`: it was moved or cancelled in an outside calendar, and the people in it do not know yet. */
export async function getEvent(by: By, eventId: string): Promise<EventView & { untold: boolean }> {
  return workspaceTx(by.workspaceId, async (db) => {
    const event = await findEvent(db, by, eventId);
    const [view] = await viewsOf(db, by, [event]);
    const waits = view.can.edit && event.endsAt > new Date();
    return { ...view, untold: waits && (await db.eventCopy.count({ where: { eventId, movedAt: { not: null } } })) > 0 };
  });
}

const forgetQuestion = (db: Tx, eventId: string) =>
  db.eventCopy.updateMany({ where: { eventId, movedAt: { not: null } }, data: { movedAt: null } });

export const tellInput = z.object({ tell: z.boolean() });
/** Answers whether the people in an event hear about a change that was made in an outside calendar. */
export async function answerUntold(by: By, eventId: string, { tell }: z.infer<typeof tellInput>): Promise<void> {
  const event = await workspaceTx(by.workspaceId, async (db) => {
    const found = await findEvent(db, by, eventId);
    if (!may(by.access, "event", "edit", factsOf(found))) throw forbidden();
    const { count } = await forgetQuestion(db, eventId);
    return count ? found : null;
  });
  if (event && tell) await tellGuests(event, event.status === "CANCELLED" ? "cancelled" : "moved");
}

export const subject = (event: Event) => ({ type: "event", id: event.id, label: event.name });
export const noticeOf = (event: Event) => ({ recordType: "event", recordId: event.id, label: event.name });

/** Only what is new must be readable and allowed; what was there before stays. */
async function checkPeople(
  db: Tx,
  by: By,
  next: Pick<Event, "type" | "agentIds" | "contactIds" | "leadId" | "propertyId">,
  before?: Event,
) {
  const agents = next.agentIds.filter((userId) => !before?.agentIds.includes(userId));
  const left = before?.agentIds.filter((userId) => !next.agentIds.includes(userId)) ?? [];
  if (!next.agentIds.length) throw invalid("Check the marked fields.", { agentIds: "Choose at least one person." });
  if (![...agents, ...left].every((userId) => reaches(by.access, "assign", userId)))
    throw forbidden("You cannot plan this person's time.");
  if ((await db.membership.count({ where: { userId: { in: agents }, deactivatedAt: null } })) !== agents.length)
    throw notFound("One of these people");
  for (const contactId of next.contactIds.filter((value) => !before?.contactIds.includes(value)))
    await findReadable(db, by.access, DEFINITIONS.contacts, contactId);
  if (next.leadId && next.leadId !== before?.leadId) await findReadable(db, by.access, DEFINITIONS.leads, next.leadId);
  if (next.type === "VIEWING" && !next.propertyId)
    throw invalid("Check the marked fields.", { propertyId: "Choose the property to view." });
  if (next.propertyId && next.propertyId !== before?.propertyId) {
    const where = { AND: [{ id: next.propertyId }, readableWhere(by.access, "property")] };
    if (!(await db.property.count({ where }))) throw notFound("This property");
  }
}

function checkTimes(startsAt: Date, endsAt: Date): void {
  if (endsAt <= startsAt) throw invalid("Check the marked fields.", { endsAt: "The end must be after the start." });
  if (endsAt.getTime() - startsAt.getTime() > 7 * 86_400_000)
    throw invalid("Check the marked fields.", { endsAt: "An event lasts up to seven days." });
}

/** Warns before two events of one person overlap. Only details the caller may see are named. */
async function warnOverlap(db: Tx, by: By, event: Pick<Event, "startsAt" | "endsAt" | "agentIds">, exceptId?: string) {
  const found = await db.event.findMany({
    where: {
      status: "PLANNED",
      agentIds: { hasSome: event.agentIds },
      startsAt: { lt: event.endsAt },
      endsAt: { gt: event.startsAt },
      ...(exceptId && { id: { not: exceptId } }),
    },
    orderBy: { startsAt: "asc" },
    take: 5,
  });
  const outside = await db.busyTime.findMany({
    where: { userId: { in: event.agentIds }, startsAt: { lt: event.endsAt }, endsAt: { gt: event.startsAt } },
    orderBy: { startsAt: "asc" },
    take: 5,
  });
  if (found.length || outside.length)
    throw conflict("overlap", "This overlaps another event.", {
      events: [...(await viewsOf(db, by, found)), ...outside.map(busyView)].map(({ name, startsAt, endsAt, agentIds }) => ({
        name,
        startsAt,
        endsAt,
        agentIds,
      })),
    });
}

const placeOf = async (db: Tx, propertyId: string | null) => {
  if (!propertyId) return null;
  const property = await db.property.findFirst({ where: { id: propertyId }, select: { name: true, city: true } });
  return property ? [property.name, property.city].filter(Boolean).join(", ") : null;
};

/** Teams of the people attending, so that their colleagues see the event as the roles allow. */
async function teamsOf(db: Tx, agentIds: string[]): Promise<string[]> {
  const members = await db.membership.findMany({ where: { userId: { in: agentIds } }, select: { defaultTeamId: true } });
  return [...new Set(members.map((member) => member.defaultTeamId).filter((value): value is string => Boolean(value)))];
}

type MailKind = JobData["event.mail"]["kind"];
/** After the transaction, so nobody hears about something that was not saved. */
export async function tellGuests(event: Event, kind: MailKind, guests: Guest[] = guestsOf(event)): Promise<void> {
  if (event.endsAt < new Date()) return;
  for (const guest of guests) await enqueue("event.mail", { workspaceId: event.workspaceId, eventId: event.id, guest, kind });
}

export async function createEvent(by: By, input: z.infer<typeof eventInput>): Promise<string> {
  if (!mayCreate(by.access, "event")) throw forbidden();
  const { force, ...given } = input;
  checkTimes(given.startsAt, given.endsAt);
  const event = await workspaceTx(by.workspaceId, async (db) => {
    const people = {
      type: given.type,
      agentIds: [...new Set(given.agentIds ?? [by.access.userId])],
      contactIds: [...new Set(given.contactIds ?? [])],
      leadId: given.leadId ?? null,
      propertyId: given.propertyId ?? null,
    };
    await checkPeople(db, by, people);
    await lockAgents(db, by.workspaceId, people.agentIds);
    if (!force) await warnOverlap(db, by, { ...people, startsAt: given.startsAt, endsAt: given.endsAt });
    const place = given.place || (await placeOf(db, people.propertyId));
    const created = await db.event.create({
      data: {
        ...people,
        workspaceId: by.workspaceId,
        createdById: by.access.userId,
        teamIds: await teamsOf(db, people.agentIds),
        name: given.name || [EVENT_WORDS[given.type], place].filter(Boolean).join(", "),
        startsAt: given.startsAt,
        endsAt: given.endsAt,
        timeZone: given.timeZone ?? (await scheduleOf(db, people.agentIds[0])).timeZone,
        place,
        notes: given.notes || null,
        ticketId: given.ticketId && (await db.supportTicket.count({ where: { id: given.ticketId } })) ? given.ticketId : null,
      },
    });
    await recordChange(db, by.workspaceId, by.actor, "created", subject(created), {
      startsAt: { from: null, to: created.startsAt.toISOString() },
    });
    await notify(db, by.workspaceId, by.actor, created.agentIds, "event_booked", noticeOf(created));
    return created;
  });
  await tellGuests(event, "booked");
  await syncSoon(by.workspaceId, event.agentIds);
  return event.id;
}

export async function updateEvent(by: By, eventId: string, input: z.infer<typeof eventChange>): Promise<void> {
  const { force, ...given } = input;
  const { before, after } = await workspaceTx(by.workspaceId, async (db) => {
    const before = await findEvent(db, by, eventId);
    if (!may(by.access, "event", "edit", factsOf(before))) throw forbidden();
    if (before.status === "CANCELLED") throw conflict("cancelled", "This event was cancelled.");
    const defined = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
    const next = { ...before, ...defined } as Event;
    if (!next.name) next.name = before.name;
    checkTimes(next.startsAt, next.endsAt);
    await checkPeople(db, by, next, before);
    const moved = +next.startsAt !== +before.startsAt || +next.endsAt !== +before.endsAt;
    const added = next.agentIds.filter((userId) => !before.agentIds.includes(userId));
    await lockAgents(db, by.workspaceId, next.agentIds);
    if (!force && (moved || added.length)) await warnOverlap(db, by, next, eventId);
    const { type, name, startsAt, endsAt, timeZone, place, notes, agentIds, contactIds, leadId, propertyId } = next;
    const after = await db.event.update({
      where: { id: eventId },
      data: {
        ...{ type, name, startsAt, endsAt, timeZone, place, notes, agentIds, contactIds, leadId, propertyId },
        ...(added.length && { teamIds: [...new Set([...before.teamIds, ...(await teamsOf(db, added))])] }),
        ...(moved && { timeSetAt: new Date() }),
      },
    });
    // The guests hear about the new time below, and with it about everything before.
    if (moved) await forgetQuestion(db, eventId);
    const changes = diff(before, after, ["type", "name", "startsAt", "endsAt", "place", "notes"]);
    if (Object.keys(changes).length || added.length) {
      await recordChange(db, by.workspaceId, by.actor, "updated", subject(after), changes);
      await notify(db, by.workspaceId, by.actor, added, "event_booked", noticeOf(after));
      if (moved) {
        const others = after.agentIds.filter((userId) => !added.includes(userId));
        await notify(db, by.workspaceId, by.actor, others, "event_moved", noticeOf(after));
      }
    }
    return { before, after };
  });
  const [earlier, now] = [guestsOf(before), guestsOf(after)];
  const stayed = now.filter((guest) => earlier.includes(guest));
  if (+after.startsAt !== +before.startsAt || +after.endsAt !== +before.endsAt || after.place !== before.place)
    await tellGuests(after, "moved", stayed);
  await tellGuests(
    after,
    "booked",
    now.filter((guest) => !earlier.includes(guest)),
  );
  await tellGuests(
    after,
    "cancelled",
    earlier.filter((guest) => !now.includes(guest)),
  );
  await syncSoon(by.workspaceId, [...new Set([...before.agentIds, ...after.agentIds])]);
}

/** Takes the event out of the calendar and frees the time. The record stays for the timeline. */
export async function cancelIn(db: Tx, event: Event, actor: Actor): Promise<Event> {
  if (event.status !== "PLANNED") throw conflict("not_planned", "This event is no longer planned.");
  const after = await db.event.update({ where: { id: event.id }, data: { status: "CANCELLED", cancelledBy: actor.name } });
  await recordChange(db, event.workspaceId, actor, "cancelled", subject(after));
  await notify(db, event.workspaceId, actor, after.agentIds, "event_cancelled", noticeOf(after));
  return after;
}

export async function cancelEvent(by: By, eventId: string): Promise<void> {
  const event = await workspaceTx(by.workspaceId, async (db) => {
    const found = await findEvent(db, by, eventId);
    if (!may(by.access, "event", "edit", factsOf(found))) throw forbidden();
    await forgetQuestion(db, eventId);
    return cancelIn(db, found, by.actor);
  });
  await tellGuests(event, "cancelled");
  await syncSoon(by.workspaceId, event.agentIds);
}

// ------------------------------------------------------------------------------------------------ Booking by others

export type Booking = {
  workspaceId: string;
  agentId: string;
  start: Date;
  type?: EventType;
  propertyId?: string | null;
  contactId?: string | null;
  leadId?: string | null;
  notes?: string | null;
  ticketId?: string | null;
  /** The language of the page it is booked on. Without one, the conversation or the lead says it. */
  language?: string | null;
  /** Where it is, for a visit that is not at a home of the agency. */
  place?: string | null;
  /** What an owner said before a valuation. */
  visit?: VisitFacts;
  source: "chatbot" | "voice_agent" | "contact";
  /** The same key never books twice; the first booking is returned again. */
  requestKey?: string;
};
export type BookingResult = { booked: true; event: Event } | { booked: false; times: Date[] };

/**
 * Books a free time for a visitor or caller. Bookings of one agent wait for each other, and the time is checked again
 * after the wait, so two people who choose the same time cannot both get it. Send the confirmation after the
 * transaction with `tellGuests`.
 */
export async function bookIn(db: Tx, actor: Actor, booking: Booking, now = new Date()): Promise<BookingResult> {
  const { workspaceId, agentId, start, type = "VIEWING", source } = booking;
  const requestKey = booking.requestKey ?? randomUUID();
  await lockAgents(db, workspaceId, [agentId]);
  const earlier = await db.event.findFirst({ where: { requestKey } });
  if (earlier) return { booked: true, event: earlier };
  const schedule = await scheduleOf(db, agentId);
  const { timeZone } = schedule;
  const minutes = type === "VALUATION" ? schedule.valuationMinutes : schedule.viewingMinutes;
  if (!(await isFree(db, agentId, start, { now, minutes })))
    return { booked: false, times: await nextTimes(db, agentId, start > now ? start : now, now, undefined, 6, minutes) };
  const place = booking.place ?? (await placeOf(db, booking.propertyId ?? null));
  const lead = booking.leadId ? await db.lead.findFirst({ where: { id: booking.leadId }, select: { language: true } }) : null;
  const event = await db.event.create({
    data: {
      workspaceId,
      type,
      source,
      language: booking.language ?? (await chatLanguage(db, booking.ticketId)) ?? lead?.language,
      requestKey,
      timeZone,
      place,
      name: [EVENT_WORDS[type], place].filter(Boolean).join(", "),
      startsAt: start,
      endsAt: new Date(start.getTime() + minutes * 60_000),
      agentIds: [agentId],
      teamIds: await teamsOf(db, [agentId]),
      contactIds: booking.contactId ? [booking.contactId] : [],
      leadId: booking.leadId ?? null,
      propertyId: booking.propertyId ?? null,
      notes: booking.notes ?? null,
      ticketId: booking.ticketId ?? null,
      ...(booking.visit && { visit: booking.visit }),
    },
  });
  await recordChange(db, workspaceId, actor, "created", subject(event), { startsAt: { from: null, to: start.toISOString() } });
  await notify(db, workspaceId, actor, event.agentIds, "event_booked", noticeOf(event));
  return { booked: true, event };
}

/** The next free times from a moment on, looking two weeks ahead. */
export async function nextTimes(
  db: Tx,
  agentId: string,
  from: Date,
  now = new Date(),
  exceptEventId?: string,
  count = 6,
  minutes?: number,
) {
  const { timeZone } = await scheduleOf(db, agentId);
  const times = await freeTimes(db, agentId, { from: localTime(from, timeZone).day, days: 14, now, exceptEventId, minutes });
  return times.slice(0, count);
}

/** Moves an event for a contact. The same rules as for a new booking apply, without counting the event itself. */
export async function moveIn(db: Tx, actor: Actor, event: Event, start: Date, now = new Date()): Promise<BookingResult> {
  const [agentId] = event.agentIds;
  await lockAgents(db, event.workspaceId, event.agentIds);
  const minutes = Math.round((event.endsAt.getTime() - event.startsAt.getTime()) / 60_000);
  for (const userId of event.agentIds)
    if (!(await isFree(db, userId, start, { now, minutes, exceptEventId: event.id })))
      return { booked: false, times: await nextTimes(db, agentId, now, now, event.id, 6, minutes) };
  const after = await db.event.update({
    where: { id: event.id },
    data: { startsAt: start, endsAt: new Date(start.getTime() + minutes * 60_000), timeSetAt: now },
  });
  await forgetQuestion(db, event.id);
  await recordChange(db, event.workspaceId, actor, "updated", subject(after), diff(event, after, ["startsAt", "endsAt"]));
  await notify(db, event.workspaceId, actor, after.agentIds, "event_moved", noticeOf(after));
  return { booked: true, event: after };
}

// ------------------------------------------------------------------------------------------------ After a viewing

export const feedbackInput = z.object({
  interest: z.number().int().min(1).max(5),
  feedback: z.string().trim().max(2000).default(""),
  /** The buyer does not want this property, so it is not suggested to them again. */
  declined: z.boolean().default(false),
});

/** Saves how a viewing went, on the property and on each contact, and takes a declined property out of their matches. */
export async function giveFeedback(by: By, eventId: string, input: z.infer<typeof feedbackInput>): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const event = await findEvent(db, by, eventId);
    if (!may(by.access, "event", "edit", factsOf(event))) throw forbidden();
    if (event.status === "CANCELLED") throw conflict("cancelled", "This event was cancelled.");
    if (event.startsAt > new Date()) throw invalid("This event has not started yet.");
    if (input.declined && !input.feedback)
      throw invalid("Check the marked fields.", { feedback: "Write down why, so better homes can be suggested." });
    const { interest, feedback, declined } = input;
    const after = await db.event.update({
      where: { id: eventId },
      data: { status: "DONE", interest, feedback: feedback || null, feedbackAt: new Date(), feedbackById: by.access.userId },
    });
    await recordChange(db, by.workspaceId, by.actor, "completed", subject(after), diff(event, after, ["interest", "feedback"]));
    if (!event.propertyId || !event.contactIds.length || !declined) return;
    const property = await db.property.findFirst({ where: { id: event.propertyId } });
    if (!property) return;
    await db.match.updateMany({
      where: { propertyId: property.id, request: { contactId: { in: event.contactIds } } },
      data: {
        state: "DECLINED",
        reason: feedback,
        returned: null,
        declinedAt: { price: property.price ? String(property.price) : null, status: property.status },
      },
    });
  });
}
