// Words the inbox builds from pieces: durations, bulk outcomes, view names, language pickers.
import { SNOOZE_MAX_DAYS, type InboxView } from "@/lib/support/views";
import type { BulkResult, SkipReason } from "@/lib/support/bulk-text";
import { languageName, languageOptions } from "@/lib/support/languages";
import type { Locale } from "@/lib/i18n/locales";
import type { Translate } from "@/lib/i18n/translate";
import type { NamespaceMessages } from "@/messages";

export type SupportT = Translate<NamespaceMessages<"support">>;

const VIEW_KEY = {
  inbox: "viewInbox",
  mine: "viewMine",
  unassigned: "viewUnassigned",
  unread: "viewUnread",
  starred: "viewStarred",
  pending: "viewPending",
  snoozed: "viewSnoozed",
  solved: "viewSolved",
  mentions: "viewMentions",
  spam: "viewSpam",
} as const satisfies Record<InboxView, string>;

export const viewLabel = (t: SupportT, view: InboxView) => t(VIEW_KEY[view]);

/** A length of time in short form, with the unit letters of the interface language. */
export function durationText(t: SupportT, minutes: number) {
  if (minutes < 1) return t("durationUnderMinute");
  const total = Math.round(minutes);
  if (total < 60) return t("durationMinutes", { minutes: total });
  if (total < 1440)
    return total % 60
      ? t("durationHoursMinutes", { hours: Math.floor(total / 60), minutes: total % 60 })
      : t("durationHours", { hours: Math.floor(total / 60) });
  const hours = Math.round(total / 60);
  return hours % 24
    ? t("durationDaysHours", { days: Math.floor(hours / 24), hours: hours % 24 })
    : t("durationDays", { days: Math.floor(hours / 24) });
}

const DONE_KEY = {
  solve: "bulkDoneSolve",
  reopen: "bulkDoneReopen",
  assign: "bulkDoneAssign",
  tag: "bulkDoneTag",
  snooze: "bulkDoneSnooze",
} as const;
const REASON_KEY = {
  not_found: "bulkReasonNotFound",
  not_yours: "bulkReasonNotYours",
  already: "bulkReasonAlready",
  solved: "bulkReasonSolved",
} as const satisfies Record<SkipReason, string>;

/** "8 solved. 2 skipped: belong to another agent." in the interface language. */
export function bulkSummaryText(t: SupportT, action: keyof typeof DONE_KEY, result: BulkResult) {
  const done = t(DONE_KEY[action], { count: result.changed });
  if (!result.skipped.length) return done;
  const total = result.skipped.reduce((sum, entry) => sum + entry.count, 0);
  const reasons = result.skipped
    .map((entry) =>
      result.skipped.length > 1
        ? t("bulkReasonCount", { count: entry.count, reason: t(REASON_KEY[entry.reason]) })
        : t(REASON_KEY[entry.reason]),
    )
    .join(", ");
  return `${done} ${t("bulkSkipped", { count: total, reasons })}`;
}

/** Why a snooze time is refused, or null: the rules of `snoozeTimeError` in `lib/support/views.ts`, in the interface language. */
export function snoozeProblem(t: SupportT, until: Date, now = new Date()): string | null {
  if (Number.isNaN(until.getTime())) return t("snoozeNoTime");
  if (until.getTime() <= now.getTime()) return t("snoozePast");
  if (until.getTime() - now.getTime() > SNOOZE_MAX_DAYS * 86_400_000) return t("snoozeTooLong", { days: SNOOZE_MAX_DAYS });
  return null;
}

/** The language picker, named and sorted in the interface language. */
export function languageChoices(locale: Locale, include: readonly (string | null | undefined)[]) {
  return languageOptions(include)
    .map(({ code }) => ({ code, name: languageName(code, locale) }))
    .sort((a, b) => a.name.localeCompare(b.name, locale));
}
