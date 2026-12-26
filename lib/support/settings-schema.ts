import { z } from "zod";
import { isLanguageCode } from "@/lib/support/languages";
import { MAX_CAPACITY } from "@/lib/support/permissions";
import { WEBSITE_CODE, WEBSITE_CODE_HELP } from "@/lib/support/reference";

const minute = z.number().int().min(0).max(1440);
const range = z.tuple([minute, minute]).refine(([start, end]) => end > start, "End must be after start");

function validTimezone(value: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

// Tag names are lowercase so a hand-off tag matches without case fuss.
const topicRouting = z
  .record(z.string().trim().toLowerCase().min(1).max(40), z.array(z.string().min(1).max(64)).max(50))
  .optional();

const CAPACITY_MESSAGE = "Capacity is a whole number from 0 to 20";
/** 0 means the member is never assigned automatically. */
export const capacitySchema = z
  .number({ message: CAPACITY_MESSAGE })
  .int(CAPACITY_MESSAGE)
  .min(0, CAPACITY_MESSAGE)
  .max(MAX_CAPACITY, CAPACITY_MESSAGE);

// Junior agents are never auto-assigned a conversation carrying one of these tags.
const agentOnlyTags = z.array(z.string().trim().toLowerCase().min(1).max(32)).max(30).optional();

const translationValue = z.object({
  enabled: z.boolean(),
  teamLanguage: z.string().trim().refine(isLanguageCode, "Choose a language"),
  review: z.boolean(),
  mark: z.boolean(),
});

const targetsValue = z.object({
  LOW: z.number().int().min(1).max(20_160),
  NORMAL: z.number().int().min(1).max(20_160),
  HIGH: z.number().int().min(1).max(20_160),
  URGENT: z.number().int().min(1).max(20_160),
});

/** Time to solve: whole business minutes from 1 minute to 30 days. */
export const RESOLUTION_MAX_MINUTES = 43_200;
const resolutionMinute = z
  .number()
  .int()
  .min(1, "A resolution target is at least 1 minute")
  .max(RESOLUTION_MAX_MINUTES, "A resolution target is 30 days at most");
const resolutionValue = z.object({
  LOW: resolutionMinute,
  NORMAL: resolutionMinute,
  HIGH: resolutionMinute,
  URGENT: resolutionMinute,
});

export const hoursSchema = z.object({
  timezone: z.string().refine(validTimezone, "Unknown timezone"),
  days: z.object({
    mon: range.nullable(),
    tue: range.nullable(),
    wed: range.nullable(),
    thu: range.nullable(),
    fri: range.nullable(),
    sat: range.nullable(),
    sun: range.nullable(),
  }),
});

/** Support › Settings: the defaults every website uses unless it sets its own. */
export const workspaceSettingsSchema = z.object({
  firstReplyMinutes: targetsValue,
  /** Missing leaves the saved targets alone. */
  resolutionMinutes: resolutionValue.optional(),
  businessHours: hoursSchema,
  translation: translationValue,
  topicRouting,
  agentOnlyTags,
});

export type WorkspaceSettingsValue = z.output<typeof workspaceSettingsSchema>;

/**
 * One website's own settings. For hours, targets and translation, null means "use the workspace default" and a
 * missing field leaves the saved choice alone.
 */
export const settingsSchema = z.object({
  translation: translationValue.nullish(),
  referenceCode: z.string().trim().toUpperCase().regex(WEBSITE_CODE, WEBSITE_CODE_HELP).optional(),
  firstReplyMinutes: targetsValue.nullish(),
  resolutionMinutes: resolutionValue.nullish(),
  businessHours: hoursSchema.nullish(),
});

export type SettingsInput = z.input<typeof settingsSchema>;
export type SettingsValue = z.output<typeof settingsSchema>;

export const macroSchema = z.object({
  name: z.string().trim().min(1).max(60),
  body: z.string().trim().min(1).max(4000),
  /** The one website the reply is for; null or missing: every website. */
  websiteId: z
    .number()
    .int()
    .positive()
    .nullish()
    .transform((v) => v ?? null),
});
