/**
 * Valuation visits: an owner who wants to sell or let gets a time with a person who values homes at their address.
 * The path is the one of viewings: free times, a lock on the diaries, a question to say yes to, then the booking.
 * Nothing here knows a price, and nothing here says one.
 */
import type { Event } from "@prisma/client";
import { z } from "zod";
import { contactInput, personIn, type Needs } from "@/lib/assistant/skills/people";
import { actorOf, readSpeaker, SOURCES, within, type Talk } from "@/lib/assistant/skills/talk";
import { spread } from "@/lib/assistant/skills/viewings";
import { bookIn, cancelIn, moveIn, tellGuests } from "@/lib/calendar/events";
import { freeTimes, isFree, lockAgents, MAX_DAYS_AHEAD, scheduleOf } from "@/lib/calendar/schedule";
import { addDays, isDay, localTime, minutesOf, momentOf } from "@/lib/calendar/time";
import { addressLine, inTurn, plainWords, valuersFor, type VisitFacts } from "@/lib/calendar/valuers";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { diff, recordChange } from "@/lib/history/record";
import { PROPERTY_TYPES } from "@/lib/records/definitions";
import { notify } from "@/lib/records/notifications";
import { toInternational } from "@/lib/records/values";
import { countUse, usesOf } from "@/lib/security/rate-limit";

/** Coming valuations one conversation can hold. */
export const MOST_VALUATIONS = 2;
/** Wrong guesses at the detail of a booking, in one conversation and one hour. */
const MOST_TRIES = 5;

const words = (longest: number) => z.string().trim().max(longest).nullish();
export const ownerHomeInput = z.object({
  /** Street and number. */
  street: z.string().trim().min(3).max(200),
  /** Postal code, district and town, as the owner said them. */
  place: z.string().trim().min(2).max(200),
  type: z.enum(PROPERTY_TYPES).nullish(),
  reason: z.enum(["sell", "let"]).nullish(),
  /** What they said about the home, in their words. */
  about: words(1000),
  /** When they want to sell or let, in their words. */
  timeline: words(200),
});
export type OwnerHome = z.input<typeof ownerHomeInput>;

export type NoValuer = { found: false; reason: "nobody" | "outside" | "kind" };
export type ValuationTimes = NoValuer | { found: true; timeZone: string; times: Date[] };

const when = z.object({ from: z.string().refine(isDay).nullish(), days: z.coerce.number().int().min(1).max(14).default(7) });

/** Every free time of the people who value homes at this address, from all of their diaries. */
async function timesOf(db: Tx, valuers: string[], from: string, days: number, now: Date): Promise<Date[]> {
  const found = new Set<number>();
  for (const userId of valuers) {
    const { valuationMinutes: minutes } = await scheduleOf(db, userId);
    for (const time of await freeTimes(db, userId, { from, days, minutes, now })) found.add(time.getTime());
  }
  return [...found].sort((a, b) => a - b).map((time) => new Date(time));
}

export async function listValuationTimes(
  workspaceId: string,
  home: OwnerHome,
  input: z.input<typeof when> = {},
  now = new Date(),
): Promise<ValuationTimes> {
  const { from, days } = when.parse(input);
  const db = workspaceDb(workspaceId);
  const turn = await valuersFor(db, ownerHomeInput.parse(home), now);
  if (!turn.found) return turn;
  const { timeZone } = await scheduleOf(db, turn.valuers[0]);
  const today = localTime(now, timeZone).day;
  const last = addDays(today, MAX_DAYS_AHEAD - days);
  const first = !from || from < today ? today : from > last ? last : from;
  return { found: true, timeZone, times: spread(await timesOf(db, turn.valuers, first, days, now), timeZone) };
}

export type ValuationTime = NoValuer | { found: true; timeZone: string; start: Date; free: boolean };

/** The moment a day and a clock time mean for this address, and whether someone who values homes there is free then. */
export async function valuationTime(
  workspaceId: string,
  home: OwnerHome,
  wanted: { day: string; time: string } | { start: Date },
  now = new Date(),
): Promise<ValuationTime> {
  const db = workspaceDb(workspaceId);
  const turn = await valuersFor(db, ownerHomeInput.parse(home), now);
  if (!turn.found) return turn;
  const { timeZone } = await scheduleOf(db, turn.valuers[0]);
  let start: Date | null;
  if ("start" in wanted) start = wanted.start;
  else {
    const minutes = minutesOf(wanted.time);
    start = minutes === null || !isDay(wanted.day) ? null : momentOf(wanted.day, minutes, timeZone);
  }
  if (!start || Number.isNaN(+start)) return { found: true, timeZone, start: new Date(Number.NaN), free: false };
  return { found: true, timeZone, start, free: Boolean(await freeValuer(db, turn.valuers, start, now)) };
}

/** The first of these people, in the order given, who is free then. */
async function freeValuer(db: Tx, valuers: string[], start: Date, now: Date): Promise<string | null> {
  for (const userId of valuers) {
    const { valuationMinutes: minutes } = await scheduleOf(db, userId);
    if (await isFree(db, userId, start, { now, minutes })) return userId;
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ The wish

const WANTS = { sell: "SELL", let: "LET" } as const;
const WHY = {
  nobody: "Nobody is marked as someone who values homes.",
  outside: "The address is outside every area of the people who value homes.",
  kind: "Nobody values this kind of home at this address.",
} as const;

/** What the lead says about the wish, in the owner's words. */
function wishOf(home: VisitFacts): string {
  return [
    `Asks for a valuation of ${addressLine(home)}.`,
    home.type && `Kind of home: ${home.type}.`,
    home.reason && `Wants to ${home.reason}.`,
    home.timeline && `Time plan: ${home.timeline}`,
    home.about,
  ]
    .filter(Boolean)
    .join("\n");
}

type Owner = Extract<Awaited<ReturnType<typeof personIn>>, { done: true }>;

/** The owner as a seller or landlord lead. What they said about the home stands on it. */
async function ownerIn(db: Tx, talk: Talk, given: z.input<typeof contactInput>, home: VisitFacts): Promise<Needs | Owner> {
  const wants = home.reason ? WANTS[home.reason] : null;
  return personIn(db, talk, { ...given, wants, timeline: home.timeline, message: wishOf(home) }, { likely: "VALUATION" });
}

/**
 * A wish that cannot be booked is not lost: it stands as a note on the lead, and a person is told. That is the agent
 * the lead went to, else everyone who values homes, else the admins.
 */
async function tellOfWish(db: Tx, talk: Talk, owner: Owner, home: VisitFacts, reason: NoValuer["reason"]): Promise<void> {
  const { person, speaker } = owner;
  const actor = actorOf(talk);
  await db.note.create({
    data: {
      ...{ workspaceId: talk.workspaceId, recordType: person.type, recordId: person.id, authorName: actor.name },
      text: `${wishOf(home)}\n\nNo visit was booked. ${WHY[reason]}`,
    },
  });
  const record = await db[person.type as "lead"].findFirst({ where: { id: person.id }, select: { assignedToId: true } });
  const active = { deactivatedAt: null };
  let people = record?.assignedToId ? [record.assignedToId] : [];
  if (!people.length)
    people = (await db.membership.findMany({ where: { valuesHomes: true, ...active }, select: { userId: true } })).map(
      (member) => member.userId,
    );
  if (!people.length)
    people = (await db.membership.findMany({ where: { kind: "ADMIN", ...active }, select: { userId: true } })).map(
      (member) => member.userId,
    );
  await notify(db, talk.workspaceId, actor, people, "valuation_wish", {
    ...{ recordType: person.type, recordId: person.id, label: speaker.name },
  });
}

export type SavedWish = Needs | { done: true; reason: NoValuer["reason"] } | { done: false; reason: "bookable" };

/** For an address where no visit can be offered: the wish is saved as a lead and a person is told. */
export const saveValuationWish = (talk: Talk, input: OwnerHome & z.input<typeof contactInput>): Promise<SavedWish> =>
  within(talk, async (db): Promise<SavedWish> => {
    const { name, email, phone, ...rest } = input;
    const home = ownerHomeInput.parse(rest);
    const turn = await valuersFor(db, home, talk.now);
    if (turn.found) return { done: false, reason: "bookable" };
    const owner = await ownerIn(db, talk, { name, email, phone }, home);
    if (!owner.done) return owner;
    await tellOfWish(db, talk, owner, home, turn.reason);
    return { done: true, reason: turn.reason };
  });

// ------------------------------------------------------------------------------------------------ Booking

export const valuationInput = contactInput.extend(ownerHomeInput.shape).extend({ start: z.coerce.date() });

export type BookedValuation =
  | Needs
  | { done: false; reason: NoValuer["reason"] | "too_many" }
  | { done: false; reason: "taken"; timeZone: string; times: Date[] }
  | { done: true; address: string; start: Date; timeZone: string; name: string; email: string | null; moved: boolean };

const keyOf = (talk: Talk) => `${talk.channel}:${talk.ticketId}:val:`;
const sameStreet = (event: Event, street: string) =>
  plainWords((event.visit as VisitFacts | null)?.street ?? "") === plainWords(street);

/**
 * Books a valuation with the person whose turn it is among those who are free then. One conversation has one coming
 * valuation per address: the same time again answers with the visit that is there, another time moves it.
 */
export async function bookValuation(talk: Talk, input: z.input<typeof valuationInput>): Promise<BookedValuation> {
  const { name, email, phone, start, ...home } = valuationInput.parse(input);
  const now = talk.now ?? new Date();
  let told: { event: Event; kind: "booked" | "moved" } | null = null;
  const result = await within(talk, async (db): Promise<BookedValuation> => {
    // Locks the conversation, so a repeated request waits here and then finds the first booking.
    const owner = await ownerIn(db, talk, { name, email, phone }, home);
    if (!owner.done) return owner;
    const { speaker, person } = owner;
    const found = await valuersFor(db, home, now);
    if (!found.found) {
      await tellOfWish(db, talk, owner, home, found.reason);
      return { done: false, reason: found.reason };
    }
    // Under the lock nobody else books these people, so whose turn it is cannot change before this ends.
    await lockAgents(db, talk.workspaceId, found.valuers);
    const valuers = await inTurn(db, found.valuers, now);
    const { timeZone } = await scheduleOf(db, valuers[0]);
    const address = addressLine(home);
    const answer = (event: Event, moved: boolean): BookedValuation => ({
      ...{
        done: true,
        address,
        start: event.startsAt,
        timeZone: event.timeZone,
        name: speaker.name,
        email: speaker.email,
        moved,
      },
    });
    const taken = async (): Promise<BookedValuation> => {
      const from = localTime(start > now ? start : now, timeZone).day;
      return { done: false, reason: "taken", timeZone, times: (await timesOf(db, valuers, from, 14, now)).slice(0, 6) };
    };
    if (localTime(start, timeZone).day > addDays(localTime(now, timeZone).day, MAX_DAYS_AHEAD))
      return { done: false, reason: "taken", timeZone, times: [] };

    const key = keyOf(talk);
    const mine = await db.event.findMany({ where: { requestKey: { startsWith: key } } });
    const coming = mine.filter((event) => event.status === "PLANNED" && event.startsAt > now);
    const earlier = coming.find((event) => sameStreet(event, home.street));
    if (earlier && +earlier.startsAt === +start) return answer(earlier, false);
    if (!earlier && coming.length >= MOST_VALUATIONS) return { done: false, reason: "too_many" };

    const actor = actorOf(talk);
    if (earlier) {
      const moved = await moveIn(db, actor, earlier, start, now);
      if (!moved.booked) return { done: false, reason: "taken", timeZone, times: moved.times };
      told = { event: moved.event, kind: "moved" };
      return answer(moved.event, true);
    }
    const agentId = await freeValuer(db, valuers, start, now);
    if (!agentId) return taken();
    const booking = await bookIn(
      db,
      actor,
      {
        ...{ workspaceId: talk.workspaceId, agentId, start, type: "VALUATION", source: SOURCES[talk.channel].booking },
        ...(person.type === "lead" ? { leadId: person.id } : { contactId: person.id }),
        ...{ place: address, visit: home, ticketId: talk.ticketId },
        // Counts what this conversation booked before, so a time that was cancelled can be booked again.
        requestKey: `${key}${+start}:${mine.length}`,
      },
      now,
    );
    if (!booking.booked) return taken();
    await letRead(db, talk, person, agentId);
    told = { event: booking.event, kind: "booked" };
    return answer(booking.event, false);
  });
  // Set inside the transaction; TypeScript cannot see that.
  const message = told as { event: Event; kind: "booked" | "moved" } | null;
  if (message) await tellGuests(message.event, message.kind);
  return result;
}

/**
 * Whoever goes to the home reads what the owner told the agency. A lead that is nobody's becomes theirs; one that
 * already has an agent stays with that agent, and the valuer reads along.
 */
async function letRead(db: Tx, talk: Talk, person: Owner["person"], agentId: string): Promise<void> {
  const table = db[person.type as "lead"];
  const row = await table.findFirst({ where: { id: person.id } });
  if (!row || row.assignedToId === agentId || row.collaboratorIds.includes(agentId)) return;
  const data = row.assignedToId ? { collaboratorIds: [...row.collaboratorIds, agentId] } : { assignedToId: agentId };
  const after = await table.update({ where: { id: person.id }, data });
  const subject = { type: person.type, id: person.id, label: after.name };
  await recordChange(db, talk.workspaceId, actorOf(talk), "updated", subject, diff(row, after, Object.keys(data)));
}

// ------------------------------------------------------------------------------------------------ Moving and cancelling

export type OwnValuation =
  | { found: true; eventId: string; address: string; start: Date; timeZone: string }
  /** No detail was given, or none fits a coming visit. After too many wrong guesses nothing fits any more. */
  | { found: false; reason: "needs_detail" | "no_match" };

const coming = (now: Date) => ({ type: "VALUATION" as const, status: "PLANNED" as const, startsAt: { gt: now } });
const shown = (event: Event): Extract<OwnValuation, { found: true }> => ({
  ...{ found: true, eventId: event.id, start: event.startsAt, timeZone: event.timeZone },
  address: event.place ?? addressLine((event.visit as VisitFacts | null) ?? { street: "", place: "" }),
});

/**
 * The coming valuation a person may change: the one this conversation booked, or the one booked with the email
 * address or phone number they give. Who they say they are is not enough, and a wrong detail finds nothing, whether a
 * visit exists or not.
 */
export async function ownValuation(
  talk: Talk,
  given: { email?: string | null; phone?: string | null } = {},
): Promise<OwnValuation> {
  const now = talk.now ?? new Date();
  const tries = `valuation-check:${talk.workspaceId}:${talk.ticketId}`;
  const tooMany = (await usesOf(tries)) >= MOST_TRIES;
  const result = await workspaceTx(talk.workspaceId, async (db): Promise<OwnValuation> => {
    const speaker = await readSpeaker(db, talk);
    const here = await db.event.findFirst({
      where: { ...coming(now), requestKey: { startsWith: keyOf(talk) } },
      orderBy: { startsAt: "asc" },
    });
    if (here) return shown(here);
    const { country } = await db.workspace.findFirstOrThrow({ select: { country: true } });
    const emails = [given.email, speaker.email].flatMap((email) => (email?.trim() ? [email.trim().toLowerCase()] : []));
    const phones = [given.phone && toInternational(given.phone, country), speaker.phone].filter((phone): phone is string =>
      Boolean(phone),
    );
    if (!emails.length && !phones.length) return { found: false, reason: "needs_detail" };
    // Someone who keeps guessing is not told when a guess was right.
    if (tooMany) return { found: false, reason: "no_match" };
    const leads = await db.lead.findMany({
      where: { erasedAt: null, OR: [{ email: { in: emails, mode: "insensitive" } }, { phone: { in: phones } }] },
      select: { id: true },
    });
    const contacts = await db.contact.findMany({
      where: { erasedAt: null, OR: [{ emails: { hasSome: emails } }, { phones: { hasSome: phones } }] },
      select: { id: true },
    });
    const ids = { leads: leads.map(({ id }) => id), contacts: contacts.map(({ id }) => id) };
    if (!ids.leads.length && !ids.contacts.length) return { found: false, reason: "no_match" };
    const event = await db.event.findFirst({
      where: { ...coming(now), OR: [{ leadId: { in: ids.leads } }, { contactIds: { hasSome: ids.contacts } }] },
      orderBy: { startsAt: "asc" },
    });
    return event ? shown(event) : { found: false, reason: "no_match" };
  });
  if (!result.found && result.reason === "no_match" && !tooMany) await countUse(tries, 3600);
  return result;
}

export type ChangedValuation =
  | { done: true; address: string; start: Date; timeZone: string; email: string | null }
  | { done: false; reason: "gone" }
  | { done: false; reason: "taken"; timeZone: string; times: Date[] };

async function change(
  talk: Talk,
  eventId: string,
  work: (db: Tx, event: Event) => Promise<Event | Date[]>,
  kind: "moved" | "cancelled",
): Promise<ChangedValuation> {
  const now = talk.now ?? new Date();
  let changed: Event | null = null;
  const result = await within(talk, async (db): Promise<ChangedValuation> => {
    const event = await db.event.findFirst({ where: { id: eventId, ...coming(now) } });
    if (!event) return { done: false, reason: "gone" };
    const after = await work(db, event);
    if (Array.isArray(after)) return { done: false, reason: "taken", timeZone: event.timeZone, times: after };
    changed = after;
    const { email } = await readSpeaker(db, talk);
    return { done: true, address: shown(after).address, start: after.startsAt, timeZone: after.timeZone, email };
  });
  const event = changed as Event | null;
  if (event) await tellGuests(event, kind);
  return result;
}

/** Moves a valuation that `ownValuation` found. The person who was booked keeps it. */
export const moveValuation = (talk: Talk, eventId: string, start: Date) =>
  change(
    talk,
    eventId,
    async (db, event) => {
      const moved = await moveIn(db, actorOf(talk), event, start, talk.now);
      return moved.booked ? moved.event : moved.times;
    },
    "moved",
  );

export const cancelValuation = (talk: Talk, eventId: string) =>
  change(talk, eventId, (db, event) => cancelIn(db, event, actorOf(talk)), "cancelled");

/** Whether the person who has this valuation is free at another time. */
export async function canMoveValuation(talk: Talk, eventId: string, start: Date): Promise<boolean> {
  const now = talk.now ?? new Date();
  const db = workspaceDb(talk.workspaceId);
  const event = await db.event.findFirst({ where: { id: eventId, ...coming(now) } });
  if (!event?.agentIds.length || +start === +event.startsAt) return false;
  const minutes = Math.round((event.endsAt.getTime() - event.startsAt.getTime()) / 60_000);
  for (const userId of event.agentIds)
    if (!(await isFree(db, userId, start, { now, minutes, exceptEventId: event.id }))) return false;
  return true;
}

/** Other times for a valuation that is booked, in the diary of the person who has it. */
export async function otherValuationTimes(talk: Talk, eventId: string, from?: string | null): Promise<Date[]> {
  const now = talk.now ?? new Date();
  const db = workspaceDb(talk.workspaceId);
  const event = await db.event.findFirst({ where: { id: eventId, ...coming(now) } });
  if (!event?.agentIds.length) return [];
  const minutes = Math.round((event.endsAt.getTime() - event.startsAt.getTime()) / 60_000);
  const { timeZone } = await scheduleOf(db, event.agentIds[0]);
  const today = localTime(now, timeZone).day;
  const first = from && isDay(from) && from > today ? from : today;
  const times = await freeTimes(db, event.agentIds[0], { from: first, days: 14, minutes, now, exceptEventId: event.id });
  return spread(
    times.filter((time) => +time !== +event.startsAt),
    timeZone,
  );
}
