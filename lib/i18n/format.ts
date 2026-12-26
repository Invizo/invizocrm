// Browser safe. Dates, numbers and money in the interface language. Stored data, CSV exports and
// API responses never go through here.
import { directionOf, type Locale } from "@/lib/i18n/locales";

/** Arabic uses the digits its readers find in prices and phone numbers on the web in every country. */
const TAGS: Partial<Record<Locale, string>> = { en: "en-US", ar: "ar-u-nu-latn" };

export const intlTag = (locale: Locale) => TAGS[locale] ?? locale;

type DateInput = Date | string | number;
const toDate = (value: DateInput) => (value instanceof Date ? value : new Date(value));

export function formatDate(locale: Locale, value: DateInput, options: Intl.DateTimeFormatOptions = { dateStyle: "medium" }) {
  return new Intl.DateTimeFormat(intlTag(locale), options).format(toDate(value));
}

export function formatDateTime(
  locale: Locale,
  value: DateInput,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
) {
  return new Intl.DateTimeFormat(intlTag(locale), options).format(toDate(value));
}

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** "3 days ago", "in 2 hours"; under a minute reads as "now". */
export function formatRelative(locale: Locale, value: DateInput, now: DateInput = new Date()) {
  const seconds = Math.round((toDate(value).getTime() - toDate(now).getTime()) / 1000);
  const format = new Intl.RelativeTimeFormat(intlTag(locale), { numeric: "auto" });
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return format.format(Math.trunc(seconds / size), unit);
  }
  return format.format(0, "second");
}

export function formatNumber(locale: Locale, value: number, options?: Intl.NumberFormatOptions) {
  return new Intl.NumberFormat(intlTag(locale), options).format(value);
}

/** The amount keeps its own currency; only grouping and decimal marks follow the language. */
export function formatMoney(locale: Locale, amount: number, currency = "USD", options?: Intl.NumberFormatOptions) {
  const money = new Intl.NumberFormat(intlTag(locale), { style: "currency", currency, ...options }).format(amount);
  // The sign of the currency would jump to the other side of the amount in a right to left line.
  return directionOf(locale) === "rtl" ? `\u2066${money.replace(/[\u200e\u200f]/g, "")}\u2069` : money;
}

/** `value` is a fraction: 0.125 → 12.5%. */
export function formatPercent(locale: Locale, value: number, options: Intl.NumberFormatOptions = { maximumFractionDigits: 1 }) {
  return new Intl.NumberFormat(intlTag(locale), { style: "percent", ...options }).format(value);
}

/** "3 hours", "2 days": the largest whole unit that has passed, or null under a minute. */
export function formatWaited(locale: Locale, since: DateInput, now: DateInput = new Date()): string | null {
  const seconds = Math.floor((toDate(now).getTime() - toDate(since).getTime()) / 1000);
  const found = (
    [
      ["day", 86_400],
      ["hour", 3600],
      ["minute", 60],
    ] as const
  ).find(([, size]) => seconds >= size);
  if (!found) return null;
  const [unit, size] = found;
  return new Intl.NumberFormat(intlTag(locale), { style: "unit", unit, unitDisplay: "long" }).format(Math.floor(seconds / size));
}

/** How long something took, in one unit: 20 seconds, 5 minutes, 3 hours, 2 days. */
export function formatLasted(locale: Locale, minutes: number): string {
  const [unit, value] =
    minutes < 1
      ? (["second", Math.max(1, Math.round(minutes * 60))] as const)
      : minutes < 60
        ? (["minute", Math.round(minutes)] as const)
        : minutes < 1440
          ? (["hour", Math.round(minutes / 60)] as const)
          : (["day", Math.round(minutes / 1440)] as const);
  return new Intl.NumberFormat(intlTag(locale), { style: "unit", unit, unitDisplay: "long" }).format(value);
}
