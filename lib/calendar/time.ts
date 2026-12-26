// Browser safe. Days and clock times in a person's own time zone, without a date library.

/** A calendar day as "2026-12-24". */
export type Day = string;

const formats = new Map<string, Intl.DateTimeFormat>();
function formatOf(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    formats.set(timeZone, format);
  }
  return format;
}

/** Day and minutes after midnight that a clock in this zone shows. */
export function localTime(at: Date, timeZone: string): { day: Day; minutes: number } {
  const parts = Object.fromEntries(
    formatOf(timeZone)
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

const asUtc = (day: Day, minutes: number) => Date.parse(`${day}T00:00:00Z`) + minutes * 60_000;

/**
 * The moment a clock in this zone shows this time. When clocks go back the first of the two is meant; a time that is
 * skipped when clocks go forward moves on by the skipped hour.
 */
export function momentOf(day: Day, minutes: number, timeZone: string): Date {
  const wall = asUtc(day, minutes);
  const offsetAt = (moment: number) => {
    const local = localTime(new Date(moment), timeZone);
    return asUtc(local.day, local.minutes) - Math.floor(moment / 60_000) * 60_000;
  };
  const before = wall - offsetAt(wall - 86_400_000);
  const after = wall - offsetAt(wall + 86_400_000);
  const fits = (moment: number) => moment + offsetAt(moment) === wall;
  return new Date([before, after].filter(fits).sort((a, b) => a - b)[0] ?? before);
}

export const addDays = (day: Day, count: number): Day =>
  new Date(Date.parse(`${day}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);

/** 1 for Monday to 7 for Sunday. */
export const weekdayOf = (day: Day): number => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;

export const isDay = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && addDays(value, 0) === value;

/** "09:30" as minutes after midnight, or null. "24:00" ends a day. */
export function minutesOf(clock: string): number | null {
  const found = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!found) return null;
  const minutes = Number(found[1]) * 60 + Number(found[2]);
  return Number(found[2]) < 60 && minutes <= 1440 ? minutes : null;
}

export const clockOf = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
