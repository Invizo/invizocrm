import type { Event } from "@prisma/client";
import { z } from "zod";
import { homeFacts, liveHome, type HomeFacts } from "@/lib/assistant/skills/homes";
import { contactInput, personIn, type Needs } from "@/lib/assistant/skills/people";
import { actorOf, SOURCES, within, type Talk } from "@/lib/assistant/skills/talk";
import { bookIn, moveIn, tellGuests } from "@/lib/calendar/events";
import { freeTimes, isFree, MAX_DAYS_AHEAD, scheduleOf } from "@/lib/calendar/schedule";
import { addDays, isDay, localTime, minutesOf, momentOf } from "@/lib/calendar/time";
import { workspaceDb, type Tx } from "@/lib/db";

/** Times offered at once. More is hard to choose from in a chat and hard to follow in a call. */
const MOST_TIMES = 12;
const PER_DAY = 4;
/** Coming viewings one conversation can hold, so nobody fills the calendar of an agent. */
export const MOST_VIEWINGS = 3;

export type FreeTimes =
  { found: false; reason: "not_available" | "no_agent" } | { found: true; home: HomeFacts; timeZone: string; times: Date[] };

export const timesInput = z.object({
  propertyId: z.string().max(40),
  /** First day to look at, for example 2026-12-28. */
  from: z.string().refine(isDay).nullish(),
  days: z.coerce.number().int().min(1).max(14).default(7),
});

/** A few times on each day instead of the first morning in steps of fifteen minutes. */
export function spread(times: Date[], timeZone: string): Date[] {
  const days = new Map<string, Date[]>();
  for (const time of times) {
    const { day } = localTime(time, timeZone);
    days.set(day, [...(days.get(day) ?? []), time]);
  }
  return [...days.values()]
    .flatMap((list) => {
      const step = Math.max(1, Math.floor(list.length / PER_DAY));
      return list.filter((_, index) => index % step === 0).slice(0, PER_DAY);
    })
    .slice(0, MOST_TIMES);
}

const areaUnitOf = async (db: Tx) => (await db.workspace.findFirstOrThrow({ select: { areaUnit: true } })).areaUnit;

export async function listFreeTimes(
  workspaceId: string,
  input: z.input<typeof timesInput>,
  now = new Date(),
): Promise<FreeTimes> {
  const { propertyId, from, days } = timesInput.parse(input);
  const db = workspaceDb(workspaceId);
  const property = await liveHome(db, propertyId);
  if (!property) return { found: false, reason: "not_available" };
  if (!property.assignedToId) return { found: false, reason: "no_agent" };
  const { timeZone } = await scheduleOf(db, property.assignedToId);
  const today = localTime(now, timeZone).day;
  const last = addDays(today, MAX_DAYS_AHEAD - days);
  const first = !from || from < today ? today : from > last ? last : from;
  const times = await freeTimes(db, property.assignedToId, { from: first, days, now });
  return { found: true, home: homeFacts(property, await areaUnitOf(db)), timeZone, times: spread(times, timeZone) };
}

export const viewingInput = contactInput.extend({ propertyId: z.string().max(40), start: z.coerce.date() });

export type BookedViewing =
  | Needs
  | { done: false; reason: "not_available" | "no_agent" | "too_many" }
  | { done: false; reason: "taken"; timeZone: string; times: Date[] }
  | { done: true; home: HomeFacts; start: Date; timeZone: string; name: string; email: string | null; moved: boolean };

/**
 * Books a viewing with the agent of the home. One conversation has one coming viewing per home: the same time again
 * answers with the viewing that is there, another time moves it.
 */
export async function bookViewing(talk: Talk, input: z.input<typeof viewingInput>): Promise<BookedViewing> {
  const { propertyId, start, ...given } = viewingInput.parse(input);
  const now = talk.now ?? new Date();
  let told: { event: Event; kind: "booked" | "moved" } | null = null;
  const result = await within(talk, async (db): Promise<BookedViewing> => {
    const property = await liveHome(db, propertyId);
    if (!property) return { done: false, reason: "not_available" };
    const agentId = property.assignedToId;
    if (!agentId) return { done: false, reason: "no_agent" };
    const { timeZone } = await scheduleOf(db, agentId);
    if (localTime(start, timeZone).day > addDays(localTime(now, timeZone).day, MAX_DAYS_AHEAD))
      return { done: false, reason: "taken", timeZone, times: [] };

    const key = `${talk.channel}:${talk.ticketId}:`;
    // Locks the conversation, so a repeated request waits here and then finds the first booking.
    const found = await personIn(db, talk, given, { likely: property.purpose === "RENT" ? "RENT" : "BUY" });
    if (!found.done) return found;
    const { speaker, person } = found;
    const mine = await db.event.findMany({ where: { requestKey: { startsWith: key } } });
    const coming = mine.filter((event) => event.status === "PLANNED" && event.startsAt > now);
    const earlier = coming.find((event) => event.propertyId === propertyId);
    const answer = (event: Event, moved: boolean): BookedViewing => ({
      ...{ done: true, home, start: event.startsAt, timeZone: event.timeZone, name: speaker.name, email: speaker.email, moved },
    });
    const home = homeFacts(property, await areaUnitOf(db));
    if (earlier && +earlier.startsAt === +start) return answer(earlier, false);
    if (!earlier && coming.length >= MOST_VIEWINGS) return { done: false, reason: "too_many" };

    const actor = actorOf(talk);
    const booking = earlier
      ? await moveIn(db, actor, earlier, start, now)
      : await bookIn(
          db,
          actor,
          {
            ...{ workspaceId: talk.workspaceId, agentId, start, propertyId, source: SOURCES[talk.channel].booking },
            ...(person.type === "lead" ? { leadId: person.id } : { contactId: person.id }),
            // Counts what this conversation booked before, so a time that was cancelled can be booked again.
            requestKey: `${key}${propertyId}:${+start}:${mine.length}`,
            ticketId: talk.ticketId,
          },
          now,
        );
    if (!booking.booked) return { done: false, reason: "taken", timeZone, times: booking.times };
    told = { event: booking.event, kind: earlier ? "moved" : "booked" };
    return answer(booking.event, Boolean(earlier));
  });
  // Set inside the transaction; TypeScript cannot see that.
  const message = told as { event: Event; kind: "booked" | "moved" } | null;
  if (message) await tellGuests(message.event, message.kind);
  return result;
}

function momentOn({ day, time }: { day: string; time: string }, timeZone: string): Date | null {
  const minutes = minutesOf(time);
  return minutes === null || !isDay(day) ? null : momentOf(day, minutes, timeZone);
}

export type ViewingTime =
  | { found: false; reason: "not_available" | "no_agent" }
  | { found: true; home: HomeFacts; timeZone: string; start: Date; free: boolean };

/** The moment a day and a clock time mean at a home, or a moment that was offered, and whether its agent is free then. */
export async function viewingTime(
  workspaceId: string,
  propertyId: string,
  wanted: { day: string; time: string } | { start: Date },
  now = new Date(),
): Promise<ViewingTime> {
  const db = workspaceDb(workspaceId);
  const property = await liveHome(db, propertyId);
  if (!property) return { found: false, reason: "not_available" };
  if (!property.assignedToId) return { found: false, reason: "no_agent" };
  const { timeZone } = await scheduleOf(db, property.assignedToId);
  const start = "start" in wanted ? wanted.start : momentOn(wanted, timeZone);
  if (!start || Number.isNaN(+start)) return { found: false, reason: "not_available" };
  const free = await isFree(db, property.assignedToId, start, { now });
  return { found: true, home: homeFacts(property, await areaUnitOf(db)), timeZone, start, free };
}
