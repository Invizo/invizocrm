// Browser and server safe. The words of the Support settings screens that lib tables keep in English
// (days, priorities, summaries, validation), translated where they render.
import { canonicalZone } from "@/lib/calendar/zones";
import type { TranslationSettings } from "@/lib/support/effective-settings";
import { languageName } from "@/lib/support/languages";
import {
  DAYS,
  MAX_TARGET_HOURS,
  PRIORITIES,
  targetErrors as libTargetErrors,
  hoursErrors as libHoursErrors,
  toTime,
  type FieldErrors,
  type HoursForm,
  type TargetsForm,
} from "@/lib/support/settings-form";
import type { BusinessHours, DayKey, FirstReplyTargets, Priority } from "@/lib/support/targets";
import type { SupportEventType, EndpointKind } from "@/lib/support/event-types";
import type { Locale } from "@/lib/i18n/locales";
import type { Translate } from "@/lib/i18n/translate";
import type { NamespaceMessages } from "@/messages";

export type SupportT = Translate<NamespaceMessages<"supportAdmin">>;

const DAY_KEY = {
  mon: "settingsDayMon",
  tue: "settingsDayTue",
  wed: "settingsDayWed",
  thu: "settingsDayThu",
  fri: "settingsDayFri",
  sat: "settingsDaySat",
  sun: "settingsDaySun",
} as const;
const DAY_SHORT_KEY = {
  mon: "settingsDayShortMon",
  tue: "settingsDayShortTue",
  wed: "settingsDayShortWed",
  thu: "settingsDayShortThu",
  fri: "settingsDayShortFri",
  sat: "settingsDayShortSat",
  sun: "settingsDayShortSun",
} as const;
const PRIORITY_KEY = {
  URGENT: "settingsPriorityUrgent",
  HIGH: "settingsPriorityHigh",
  NORMAL: "settingsPriorityNormal",
  LOW: "settingsPriorityLow",
} as const;

export const dayLabel = (t: SupportT, key: DayKey) => t(DAY_KEY[key]);
export const priorityLabel = (t: SupportT, key: Priority) => t(PRIORITY_KEY[key]);

const toHours = (minutes: number) => String(Math.round((minutes / 60) * 100) / 100);

/** The messages of `targetErrors` in the interface language, one per broken priority. */
export function targetErrorsText(t: SupportT, form: TargetsForm, max = MAX_TARGET_HOURS): FieldErrors {
  return Object.fromEntries(
    Object.keys(libTargetErrors(form, max)).map((key) => [
      key,
      t("settingsTargetError", { label: priorityLabel(t, key as Priority), max }),
    ]),
  );
}

/** The messages of `hoursErrors` in the interface language, one per broken day. */
export function hoursErrorsText(t: SupportT, form: HoursForm): FieldErrors {
  return Object.fromEntries(
    Object.keys(libHoursErrors(form)).map((key) => [key, t("settingsHoursError", { day: dayLabel(t, key as DayKey) })]),
  );
}

/** "Asia/Dhaka, Mon to Fri 09:00 to 17:00": neighbouring days with the same hours read as one range. */
export function hoursSummaryText(t: SupportT, hours: BusinessHours) {
  const groups: { from: string; to: string; range: [number, number] }[] = [];
  let previous: [number, number] | null = null;
  for (const [key] of DAYS) {
    const range = hours.days[key];
    const day = t(DAY_SHORT_KEY[key]);
    const last = groups.at(-1);
    if (range && last && previous && previous[0] === range[0] && previous[1] === range[1]) last.to = day;
    else if (range) groups.push({ from: day, to: day, range });
    previous = range;
  }
  const open = groups.map((group) =>
    t("settingsHoursSlot", {
      days: group.from === group.to ? group.from : t("settingsRange", { from: group.from, to: group.to }),
      from: toTime(group.range[0]),
      to: group.range[1] === 1440 ? "24:00" : toTime(group.range[1]),
    }),
  );
  return `${canonicalZone(hours.timezone)}, ${open.length ? open.join(", ") : t("settingsClosedEveryDay")}`;
}

export const targetsSummaryText = (t: SupportT, targets: FirstReplyTargets) =>
  PRIORITIES.map(([key]) => t("settingsTargetPart", { label: priorityLabel(t, key), hours: toHours(targets[key]) })).join(", ");

export const translationSummaryText = (t: SupportT, locale: Locale, value: TranslationSettings) =>
  value.enabled ? t("settingsSummaryOn", { language: languageName(value.teamLanguage, locale) }) : t("settingsSummaryOff");

const EVENT_KEYS = {
  webhook: {
    "conversation.created": ["settingsEvWhCreatedLabel", "settingsEvWhCreatedHint"],
    "message.created": ["settingsEvWhMessageLabel", "settingsEvWhMessageHint"],
    "conversation.assigned": ["settingsEvWhAssignedLabel", "settingsEvWhAssignedHint"],
    "conversation.solved": ["settingsEvWhSolvedLabel", "settingsEvWhSolvedHint"],
    "conversation.reopened": ["settingsEvWhReopenedLabel", "settingsEvWhReopenedHint"],
  },
  slack: {
    "conversation.created": ["settingsEvSlCreatedLabel", "settingsEvSlCreatedHint"],
    "conversation.handover": ["settingsEvSlHandoverLabel", "settingsEvSlHandoverHint"],
    "conversation.assigned": ["settingsEvSlAssignedLabel", "settingsEvSlAssignedHint"],
    "conversation.first_reply_due": ["settingsEvSlDueLabel", "settingsEvSlDueHint"],
  },
} as const;

/** Label and hint of an event a webhook or Slack connection can receive (the English is in `lib/support/event-types.ts`). */
export function eventText(t: SupportT, kind: EndpointKind, type: SupportEventType, fallback: { label: string; hint: string }) {
  const keys = (EVENT_KEYS[kind] as Record<string, readonly [Parameters<SupportT>[0], Parameters<SupportT>[0]]>)[type];
  return keys ? { label: t(keys[0]), hint: t(keys[1]) } : fallback;
}
