import type { MailBlock } from "@/lib/templates/blocks";
import type { RuleNames, RuleShape, SendChannel, Step } from "@/lib/automation/types";

/** Rules to begin with. They stay a suggestion until somebody adds one, and off until somebody switches it on. */

const HOUR = 60;
const DAY = 24 * HOUR;

/** Templates a starter needs. They are made when it is added, unless one with that name is there. */
export const STARTER_TEMPLATES = {
  reminder: {
    name: "Viewing reminder",
    subject: "Your viewing on {viewing.date}",
    text: "Hello {contact.first_name}, a reminder of your viewing on {viewing.date} at {viewing.time}, {viewing.place}. If you cannot come, please tell us. {agency.name}",
  },
  feedback: {
    name: "Viewing feedback",
    subject: "How was the viewing?",
    text: "Hello {contact.first_name}, thank you for viewing {property.name}. What did you think of it? Just reply to this message. {agency.name}",
  },
} as const;
type Kind = keyof typeof STARTER_TEMPLATES;
export const STARTER_CHANNELS = ["EMAIL", "SMS"] as const satisfies readonly SendChannel[];
export const blocksOf = (kind: Kind): MailBlock[] => [{ type: "text", text: STARTER_TEMPLATES[kind].text }];
/** Stands for a template that is not made yet. */
export const placeholder = (kind: Kind, channel: SendChannel) => `starter:${kind}:${channel}`;

const send = (kind: Kind): Step => ({
  do: "send",
  channel: "contact",
  templates: { EMAIL: placeholder(kind, "EMAIL"), SMS: placeholder(kind, "SMS") },
});
const VIEWING = { field: "eventType", op: "is", value: "VIEWING" } as const;

export const STARTERS = {
  new_lead: {
    recordType: "lead",
    trigger: { on: "time", field: "createdAt", minutes: HOUR },
    conditions: [{ field: "status", op: "is", value: "NEW" }],
    steps: [{ do: "task", name: "Contact the new lead", minutes: HOUR, who: "agent", call: true }],
  },
  viewing_reminder: {
    recordType: "event",
    trigger: { on: "time", field: "startsAt", minutes: -3 * HOUR },
    conditions: [VIEWING],
    steps: [send("reminder")],
  },
  viewing_feedback: {
    recordType: "event",
    trigger: { on: "time", field: "endsAt", minutes: 2 * HOUR },
    conditions: [VIEWING, { field: "feedback", op: "empty", value: null }],
    steps: [send("feedback")],
  },
  offer_expiring: {
    recordType: "offer",
    trigger: { on: "time", field: "expiresAt", minutes: -DAY },
    conditions: [{ field: "offerStatus", op: "is", value: "SUBMITTED" }],
    steps: [{ do: "task", name: "Ask for an answer to the offer", minutes: 4 * HOUR, who: "agent", call: false }],
  },
  deal_next_step: {
    recordType: "deal",
    trigger: { on: "time", field: "stageSince", minutes: 7 * DAY },
    conditions: [
      { field: "outcome", op: "is", value: "OPEN" },
      { field: "nextStep", op: "empty", value: null },
    ],
    steps: [{ do: "task", name: "Plan the next step of this deal", minutes: DAY, who: "agent", call: false }],
  },
} as const satisfies Record<string, RuleShape>;
export type StarterKey = keyof typeof STARTERS;
export const STARTER_KEYS = Object.keys(STARTERS) as StarterKey[];

export const starterTemplateNames = (): RuleNames["templates"] =>
  (Object.keys(STARTER_TEMPLATES) as Kind[]).flatMap((kind) =>
    STARTER_CHANNELS.map((channel) => ({ id: placeholder(kind, channel), name: STARTER_TEMPLATES[kind].name, channel })),
  );
