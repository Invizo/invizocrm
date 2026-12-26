import { formatRelative } from "@/lib/i18n/format";
import type { Locale } from "@/lib/i18n/locales";
import { relativeTime } from "@/lib/support/format";

/** Short "5 min" style time in English (as the inbox shows it), the language's own phrase elsewhere. */
export const relativeText = (locale: Locale, date: Date) =>
  locale === "en" ? relativeTime(date, new Date()) : formatRelative(locale, date);
