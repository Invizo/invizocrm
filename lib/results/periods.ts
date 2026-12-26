import { addDays, localTime, momentOf, type Day } from "@/lib/calendar/time";

export const PERIODS = ["month", "last", "quarter", "year"] as const;
export type Period = (typeof PERIODS)[number];

export type Span = { from: Day; /** The first day after it. */ to: Day };

const firstOf = (year: number, month: number): Day => new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
const days = (from: Day, to: Day) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * The days of a period, and the earlier days it is compared with. A period that is still running is compared with as
 * many days of the one before, so a month is never measured against three weeks.
 */
export function spanOf(period: Period, today: Day): { now: Span; before: Span } {
  const [year, month] = [Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1];
  if (period === "last")
    return {
      now: { from: firstOf(year, month - 1), to: firstOf(year, month) },
      before: { from: firstOf(year, month - 2), to: firstOf(year, month - 1) },
    };
  const start = period === "month" ? month : period === "quarter" ? month - (month % 3) : 0;
  const length = period === "month" ? 1 : period === "quarter" ? 3 : 12;
  const now = { from: firstOf(year, start), to: addDays(today, 1) };
  const from = firstOf(year, start - length);
  const until = addDays(from, days(now.from, now.to));
  return { now, before: { from, to: until < now.from ? until : now.from } };
}

export const todayIn = (timeZone: string, now = new Date()): Day => localTime(now, timeZone).day;

export const momentsOf = (span: Span, timeZone: string) => ({
  from: momentOf(span.from, 0, timeZone),
  to: momentOf(span.to, 0, timeZone),
});
