import { canonicalZone } from "@/lib/calendar/zones";
import { languageName } from "@/lib/support/languages";
import type { TranslationSettings } from "@/lib/support/effective-settings";
import type { BusinessHours, DayKey, FirstReplyTargets, Priority } from "@/lib/support/targets";

export const DAYS: [DayKey, string][] = [
  ["mon", "Monday"],
  ["tue", "Tuesday"],
  ["wed", "Wednesday"],
  ["thu", "Thursday"],
  ["fri", "Friday"],
  ["sat", "Saturday"],
  ["sun", "Sunday"],
];
export const PRIORITIES: [Priority, string][] = [
  ["URGENT", "Urgent"],
  ["HIGH", "High"],
  ["NORMAL", "Normal"],
  ["LOW", "Low"],
];
// The server stores whole minutes from 1 minute to 14 days.
export const MAX_TARGET_HOURS = 336;
// Time to solve: up to 30 days.
export const MAX_RESOLUTION_HOURS = 720;

export type TargetsForm = Record<Priority, string>;
export type HoursForm = BusinessHours;
export type FieldErrors = Record<string, string>;

export const toTime = (minutes: number) =>
  `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
export const fromTime = (value: string) => {
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
};
const toHours = (minutes: number) => String(Math.round((minutes / 60) * 100) / 100);

export const targetsForm = (targets: FirstReplyTargets) =>
  Object.fromEntries(PRIORITIES.map(([key]) => [key, toHours(targets[key])])) as TargetsForm;
export const targetsValue = (form: TargetsForm) =>
  Object.fromEntries(PRIORITIES.map(([key]) => [key, Math.round(Number(form[key]) * 60)])) as FirstReplyTargets;
export const hoursForm = (hours: BusinessHours): HoursForm => ({ timezone: canonicalZone(hours.timezone), days: hours.days });

/** One message per broken field, keyed by priority, so each shows beside its input. */
export function targetErrors(form: TargetsForm, maxHours = MAX_TARGET_HOURS): FieldErrors {
  const errors: FieldErrors = {};
  for (const [key, label] of PRIORITIES) {
    const hours = Number(form[key]);
    if (!form[key].trim() || !Number.isFinite(hours) || Math.round(hours * 60) < 1 || hours > maxHours)
      errors[key] = `${label}: enter hours from 0.02 to ${maxHours}.`;
  }
  return errors;
}

/** One message per broken day, keyed by day. */
export function hoursErrors(form: HoursForm): FieldErrors {
  const errors: FieldErrors = {};
  for (const [key, label] of DAYS) {
    const range = form.days[key];
    if (range && !(range[1] > range[0])) errors[key] = `${label}: closing must be after opening.`;
  }
  return errors;
}

/** "Asia/Dhaka, Mon to Fri 09:00 to 17:00": neighbouring days with the same hours read as one range. */
export function hoursSummary(hours: BusinessHours) {
  const groups: { from: string; to: string; range: [number, number] }[] = [];
  let previous: [number, number] | null = null;
  for (const [key, label] of DAYS) {
    const range = hours.days[key];
    const day = label.slice(0, 3);
    const last = groups.at(-1);
    if (range && last && previous && previous[0] === range[0] && previous[1] === range[1]) last.to = day;
    else if (range) groups.push({ from: day, to: day, range });
    previous = range;
  }
  const open = groups.map(
    (group) =>
      `${group.from === group.to ? group.from : `${group.from} to ${group.to}`} ${toTime(group.range[0])} to ${group.range[1] === 1440 ? "24:00" : toTime(group.range[1])}`,
  );
  return `${canonicalZone(hours.timezone)}, ${open.length ? open.join(", ") : "closed every day"}`;
}

export const targetsSummary = (targets: FirstReplyTargets) =>
  PRIORITIES.map(([key, label]) => `${label} ${toHours(targets[key])} h`).join(", ");

export const translationSummary = (value: TranslationSettings) =>
  value.enabled ? `on, team language ${languageName(value.teamLanguage)}` : "off";
