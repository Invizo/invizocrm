export type Priority = "LOW" | "NORMAL" | "HIGH" | "URGENT";
export type DayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type BusinessHours = { timezone: string; days: Record<DayKey, [number, number] | null> };
export type FirstReplyTargets = Record<Priority, number>;

export const DEFAULT_TARGETS: FirstReplyTargets = { LOW: 1440, NORMAL: 480, HIGH: 120, URGENT: 60 };
export const DEFAULT_HOURS: BusinessHours = {
  timezone: "UTC",
  days: { mon: [540, 1020], tue: [540, 1020], wed: [540, 1020], thu: [540, 1020], fri: [540, 1020], sat: null, sun: null },
};

const DAY_KEYS: DayKey[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MINUTE = 60_000;

function offsetMinutes(at: number, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(at));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return Math.round((asUtc - Math.floor(at / 1000) * 1000) / MINUTE);
}

function localDate(at: number, timezone: string) {
  const shifted = new Date(at + offsetMinutes(at, timezone) * MINUTE);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
  };
}

/** UTC instant of local midnight for a calendar day in the timezone. */
function zonedMidnight(year: number, month: number, day: number, timezone: string) {
  const guess = Date.UTC(year, month, day);
  const first = guess - offsetMinutes(guess, timezone) * MINUTE;
  return guess - offsetMinutes(first, timezone) * MINUTE;
}

/** Minutes inside business hours between two instants. */
export function businessMinutesBetween(from: Date, to: Date, hours: BusinessHours) {
  const start = from.getTime();
  const end = to.getTime();
  if (end <= start) return 0;
  const first = localDate(start, hours.timezone);
  let cursor = Date.UTC(first.year, first.month, first.day);
  let total = 0;
  for (let guard = 0; guard < 400; guard += 1) {
    const d = new Date(cursor);
    const midnight = zonedMidnight(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hours.timezone);
    if (midnight >= end) break;
    const window = hours.days[DAY_KEYS[d.getUTCDay()]];
    if (window) {
      const open = Math.max(midnight + window[0] * MINUTE, start);
      const close = Math.min(midnight + window[1] * MINUTE, end);
      if (close > open) total += (close - open) / MINUTE;
    }
    cursor += 24 * 60 * MINUTE;
  }
  return Math.round(total);
}

/** When the team is next at work: now while it is, null when no day has hours. */
export function nextOpening(hours: BusinessHours, now: Date): Date | null {
  const first = localDate(now.getTime(), hours.timezone);
  for (let ahead = 0; ahead < 8; ahead += 1) {
    const day = new Date(Date.UTC(first.year, first.month, first.day + ahead));
    const window = hours.days[DAY_KEYS[day.getUTCDay()]];
    if (!window || window[1] <= window[0]) continue;
    const midnight = zonedMidnight(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hours.timezone);
    // From the wall clock, so a day on which the clocks change still opens at the hour that is written down.
    const at = (minutes: number) => {
      const guess = midnight + minutes * MINUTE;
      return guess + (offsetMinutes(midnight, hours.timezone) - offsetMinutes(guess, hours.timezone)) * MINUTE;
    };
    if (at(window[1]) <= now.getTime()) continue;
    return new Date(Math.max(at(window[0]), now.getTime()));
  }
  return null;
}

export type TargetState = "replied" | "ok" | "breaching" | "breached";

export type FirstReplyStatus = {
  state: TargetState;
  targetMinutes: number;
  minutesLeft: number;
  usedPercent: number;
};

export const BREACHING_AT_PERCENT = 80;

export function firstReplyStatus(input: {
  createdAt: Date;
  firstResponseAt: Date | null;
  priority: Priority;
  now: Date;
  targets?: FirstReplyTargets;
  hours?: BusinessHours;
}): FirstReplyStatus {
  const targets = input.targets ?? DEFAULT_TARGETS;
  const targetMinutes = targets[input.priority];
  const until = input.firstResponseAt ?? input.now;
  const used = businessMinutesBetween(input.createdAt, until, input.hours ?? DEFAULT_HOURS);
  const usedPercent = targetMinutes > 0 ? Math.round((used / targetMinutes) * 100) : 100;
  const minutesLeft = Math.max(0, targetMinutes - used);
  if (input.firstResponseAt) return { state: "replied", targetMinutes, minutesLeft, usedPercent };
  if (used >= targetMinutes) return { state: "breached", targetMinutes, minutesLeft: 0, usedPercent };
  if (usedPercent >= BREACHING_AT_PERCENT) return { state: "breaching", targetMinutes, minutesLeft, usedPercent };
  return { state: "ok", targetMinutes, minutesLeft, usedPercent };
}

/** Time-to-solve targets in business minutes: 4 h, 8 h, 24 h and 72 h of open hours. */
export const DEFAULT_RESOLUTION: FirstReplyTargets = { LOW: 4320, NORMAL: 1440, HIGH: 480, URGENT: 240 };

export type ResolutionState = "solved_on_time" | "solved_late" | "ok" | "due_soon" | "overdue";

export type ResolutionStatus = {
  state: ResolutionState;
  targetMinutes: number;
  /** Business minutes from the conversation's start to when it was solved, or to now while it is open. */
  usedMinutes: number;
  minutesLeft: number;
  usedPercent: number;
};

/** Time to solve runs from when the conversation was created to the latest time it was solved, so a reopened one keeps counting. */
export function resolutionStatus(input: {
  createdAt: Date;
  solvedAt: Date | null;
  priority: Priority;
  now: Date;
  targets?: FirstReplyTargets;
  hours?: BusinessHours;
}): ResolutionStatus {
  const targetMinutes = (input.targets ?? DEFAULT_RESOLUTION)[input.priority];
  const usedMinutes = businessMinutesBetween(input.createdAt, input.solvedAt ?? input.now, input.hours ?? DEFAULT_HOURS);
  const usedPercent = targetMinutes > 0 ? Math.round((usedMinutes / targetMinutes) * 100) : 100;
  const minutesLeft = Math.max(0, targetMinutes - usedMinutes);
  const base = { targetMinutes, usedMinutes, minutesLeft, usedPercent };
  if (input.solvedAt) return { ...base, state: usedMinutes <= targetMinutes ? "solved_on_time" : "solved_late" };
  if (usedMinutes >= targetMinutes) return { ...base, state: "overdue" };
  return { ...base, state: usedPercent >= BREACHING_AT_PERCENT ? "due_soon" : "ok" };
}

export function formatMinutesLeft(minutes: number) {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
