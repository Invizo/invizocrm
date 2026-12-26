/** The events a webhook or a Slack connection can receive. No server imports: Support settings lists these in the browser. */

/** What a webhook can subscribe to. */
export const WEBHOOK_EVENTS = [
  { type: "conversation.created", label: "New conversation", hint: "A visitor starts a conversation." },
  {
    type: "message.created",
    label: "New message",
    hint: "A visitor, a person of the team or the chatbot writes. Internal notes are never sent.",
  },
  { type: "conversation.assigned", label: "Assigned", hint: "A conversation is given to someone, or taken off them." },
  { type: "conversation.solved", label: "Solved", hint: "A conversation is marked solved." },
  { type: "conversation.reopened", label: "Reopened", hint: "A solved conversation is opened again." },
] as const;

/** What a Slack connection can post. */
export const SLACK_EVENTS = [
  { type: "conversation.created", label: "New conversation", hint: "A visitor starts a conversation." },
  { type: "conversation.handover", label: "Chatbot hands over", hint: "The chatbot passes a conversation to your team." },
  { type: "conversation.assigned", label: "Assigned", hint: "A conversation is given to someone." },
  {
    type: "conversation.first_reply_due",
    label: "First reply due soon",
    hint: "A conversation is close to its first-reply target.",
  },
] as const;

/** The main records a webhook can be told about: each when one is added, changed or deleted. */
export const RECORD_EVENT_KINDS = [
  "lead",
  "contact",
  "company",
  "property",
  "request",
  "deal",
  "offer",
  "event",
  "task",
] as const;
export const RECORD_EVENT_ACTIONS = ["created", "updated", "deleted"] as const;
export type RecordEventKind = (typeof RECORD_EVENT_KINDS)[number];
export type RecordEventType = `${RecordEventKind}.${(typeof RECORD_EVENT_ACTIONS)[number]}`;
export const RECORD_EVENTS: RecordEventType[] = RECORD_EVENT_KINDS.flatMap((kind) =>
  RECORD_EVENT_ACTIONS.map((action): RecordEventType => `${kind}.${action}`),
);
export const isRecordEvent = (type: string): type is RecordEventType => (RECORD_EVENTS as string[]).includes(type);

export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number]["type"];
export type SlackEventType = (typeof SLACK_EVENTS)[number]["type"];
export type SupportEventType = WebhookEventType | SlackEventType;
export type EndpointKind = "webhook" | "slack";

export const eventsFor = (kind: EndpointKind): readonly { type: SupportEventType; label: string; hint: string }[] =>
  kind === "slack" ? SLACK_EVENTS : WEBHOOK_EVENTS;
/** Whether a connection of this kind can receive the event. Record events go to webhooks only. */
export const isEventFor = (kind: EndpointKind, type: string): boolean =>
  eventsFor(kind).some((event) => event.type === type) || (kind === "webhook" && isRecordEvent(type));
