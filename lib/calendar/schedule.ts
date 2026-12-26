import { z } from "zod";
import type { By } from "@/lib/records/engine";
import { reaches } from "@/lib/access/permissions";
import { addDays, isDay, localTime, minutesOf, momentOf, weekdayOf, type Day } from "@/lib/calendar/time";
import { workspaceTx, type Tx } from "@/lib/db";
import { forbidden, invalid, notFound } from "@/lib/http/errors";
import { isTimeZone } from "@/lib/regions";

/** Opening hours by weekday, 1 for Monday to 7 for Sunday: { "1": [["09:00", "12:00"], ["13:00", "18:00"]] } */
export type Hours = Record<string, [string, string][]>;
export type Schedule = {
  timeZone: string;
  hours: Hours;
  bufferMinutes: number;
  viewingMinutes: number;
  valuationMinutes: number;
  noticeMinutes: number;
};
export type Off = { id: string; from: Day; to: Day; reason: string | null };

const USUAL_HOURS: Hours = Object.fromEntries([1, 2, 3, 4, 5].map((day) => [day, [["09:00", "18:00"]]]));
/** Times are offered every half hour. */
const STEP = 30;
export const MAX_DAYS_AHEAD = 60;

export async function scheduleOf(db: Tx, userId: string): Promise<Schedule> {
  const found = await db.agentSchedule.findFirst({ where: { userId } });
  if (found) {
    const { timeZone, bufferMinutes, viewingMinutes, valuationMinutes, noticeMinutes } = found;
    return { timeZone, hours: found.hours as Hours, bufferMinutes, viewingMinutes, valuationMinutes, noticeMinutes };
  }
  const { timeZone } = await db.workspace.findFirstOrThrow({ select: { timeZone: true } });
  return { timeZone, hours: USUAL_HOURS, bufferMinutes: 30, viewingMinutes: 30, valuationMinutes: 60, noticeMinutes: 120 };
}

const clock = z.string().refine((value) => minutesOf(value) !== null, "Enter a time.");
const day = z.string().refine(isDay, "Choose a day.");
export const scheduleInput = z.object({
  timeZone: z.string().refine(isTimeZone, "Choose a time zone."),
  hours: z.record(z.enum(["1", "2", "3", "4", "5", "6", "7"]), z.array(z.tuple([clock, clock])).max(4)).catch({} as never),
  bufferMinutes: z.number().int().min(0).max(240),
  viewingMinutes: z.number().int().min(10).max(480),
  valuationMinutes: z.number().int().min(10).max(480).default(60),
  noticeMinutes: z
    .number()
    .int()
    .min(0)
    .max(14 * 1440),
});
export const dayOffInput = z.object({ from: day, to: day, reason: z.string().trim().max(200).optional() });

/** People set their own times. Whoever may assign work to someone may set theirs. */
function assertMaySchedule(by: By, userId: string): void {
  if (!reaches(by.access, "assign", userId)) throw forbidden("You cannot change this person's times.");
}

const offView = (row: { id: string; from: Date; to: Date; reason: string | null }): Off => ({
  id: row.id,
  from: row.from.toISOString().slice(0, 10),
  to: row.to.toISOString().slice(0, 10),
  reason: row.reason,
});

export async function readSchedule(by: By, userId: string): Promise<Schedule & { daysOff: Off[] }> {
  assertMaySchedule(by, userId);
  return workspaceTx(by.workspaceId, async (db) => {
    if (!(await db.membership.count({ where: { userId } }))) throw notFound("This person");
    const schedule = await scheduleOf(db, userId);
    const today = localTime(new Date(), schedule.timeZone).day;
    const daysOff = await db.dayOff.findMany({ where: { userId, to: { gte: new Date(today) } }, orderBy: { from: "asc" } });
    return { ...schedule, daysOff: daysOff.map(offView) };
  });
}

export async function saveSchedule(by: By, userId: string, input: z.input<typeof scheduleInput>): Promise<void> {
  assertMaySchedule(by, userId);
  const hours: Hours = {};
  for (const [weekday, ranges] of Object.entries(input.hours as Hours)) {
    const sorted = [...ranges].sort((a, b) => a[0].localeCompare(b[0]));
    sorted.forEach(([from, to], index) => {
      if (from >= to) throw invalid("Check the marked times.", { [`hours.${weekday}`]: "The end must be after the start." });
      if (index && from < sorted[index - 1][1])
        throw invalid("Check the marked times.", { [`hours.${weekday}`]: "These times overlap." });
    });
    if (sorted.length) hours[weekday] = sorted;
  }
  await workspaceTx(by.workspaceId, async (db) => {
    if (!(await db.membership.count({ where: { userId } }))) throw notFound("This person");
    const { workspaceId } = by;
    const data = { valuationMinutes: 60, ...input, hours };
    await db.agentSchedule.upsert({
      where: { workspaceId_userId: { workspaceId, userId } },
      create: { workspaceId, userId, ...data },
      update: data,
    });
  });
}

export async function addDayOff(by: By, userId: string, input: z.infer<typeof dayOffInput>): Promise<void> {
  assertMaySchedule(by, userId);
  if (input.to < input.from) throw invalid("Check the marked fields.", { to: "The last day is before the first." });
  await workspaceTx(by.workspaceId, async (db) => {
    if (!(await db.membership.count({ where: { userId } }))) throw notFound("This person");
    await db.dayOff.create({
      data: {
        workspaceId: by.workspaceId,
        userId,
        from: new Date(input.from),
        to: new Date(input.to),
        reason: input.reason || null,
      },
    });
  });
}

export async function removeDayOff(by: By, id: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const found = await db.dayOff.findFirst({ where: { id } });
    if (!found || !reaches(by.access, "assign", found.userId)) throw notFound("This day off");
    await db.dayOff.delete({ where: { id } });
  });
}

type Wanted = { from: Day; days: number; minutes?: number; now?: Date; exceptEventId?: string };

/** Start times at which a person can be booked: inside working hours, not on days off, with the buffer on both sides. */
export async function freeTimes(db: Tx, userId: string, wanted: Wanted): Promise<Date[]> {
  const active = await db.membership.count({ where: { userId, deactivatedAt: null } });
  if (!active) return [];
  const schedule = await scheduleOf(db, userId);
  const { timeZone, hours, bufferMinutes, viewingMinutes, noticeMinutes } = schedule;
  const now = wanted.now ?? new Date();
  const length = (wanted.minutes ?? viewingMinutes) * 60_000;
  const buffer = bufferMinutes * 60_000;
  const earliest = now.getTime() + noticeMinutes * 60_000;
  const days = Array.from({ length: Math.min(wanted.days, MAX_DAYS_AHEAD) }, (_, index) => addDays(wanted.from, index));
  if (!days.length) return [];
  const last = days[days.length - 1];
  const off = await db.dayOff.findMany({
    where: { userId, from: { lte: new Date(last) }, to: { gte: new Date(days[0]) } },
  });
  const isOff = (day: Day) => off.map(offView).some((entry) => entry.from <= day && day <= entry.to);
  const busy = await db.event.findMany({
    where: {
      agentIds: { has: userId },
      status: "PLANNED",
      startsAt: { lt: new Date(momentOf(last, 1440, timeZone).getTime() + buffer) },
      endsAt: { gt: new Date(momentOf(days[0], 0, timeZone).getTime() - buffer) },
      ...(wanted.exceptEventId && { id: { not: wanted.exceptEventId } }),
    },
    select: { startsAt: true, endsAt: true },
  });
  // What is in the person's outside calendars counts the same.
  const outside = await db.busyTime.findMany({
    where: {
      userId,
      startsAt: { lt: new Date(momentOf(last, 1440, timeZone).getTime() + buffer) },
      endsAt: { gt: new Date(momentOf(days[0], 0, timeZone).getTime() - buffer) },
    },
    select: { startsAt: true, endsAt: true },
  });
  const taken = (start: number) =>
    [...busy, ...outside].some(
      (event) => start < event.endsAt.getTime() + buffer && start + length + buffer > event.startsAt.getTime(),
    );
  const found = new Set<number>();
  for (const day of days) {
    if (isOff(day)) continue;
    for (const [from, to] of hours[weekdayOf(day)] ?? []) {
      const end = momentOf(day, minutesOf(to)!, timeZone).getTime();
      for (let minutes = minutesOf(from)!; minutes < minutesOf(to)!; minutes += STEP) {
        const start = momentOf(day, minutes, timeZone).getTime();
        if (start >= earliest && start + length <= end && !taken(start)) found.add(start);
      }
    }
  }
  return [...found].sort((a, b) => a - b).map((time) => new Date(time));
}

/** Whether this start is one that would be offered. */
export async function isFree(db: Tx, userId: string, start: Date, options: Omit<Wanted, "from" | "days"> = {}): Promise<boolean> {
  const { timeZone } = await scheduleOf(db, userId);
  const from = localTime(start, timeZone).day;
  return (await freeTimes(db, userId, { ...options, from, days: 1 })).some((time) => time.getTime() === start.getTime());
}

/** Holds back other bookings of the same people until this transaction ends. Sorted, so two bookings cannot wait for each other. */
export async function lockAgents(db: Tx, workspaceId: string, userIds: readonly string[]): Promise<void> {
  for (const userId of [...new Set(userIds)].sort())
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`agent:${workspaceId}:${userId}`}, 0))`;
}
