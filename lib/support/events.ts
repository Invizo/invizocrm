/**
 * Support events sent to places a workspace chooses: signed webhooks to its own
 * systems and messages to a Slack incoming webhook. `emitSupportEvent` is the one place an event starts; it is called
 * after the database write and never throws into the caller.
 */
import { isEventFor, type EndpointKind, type SlackEventType, type SupportEventType } from "@/lib/support/event-types";
import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { workspaceDb } from "@/lib/db";
import { appAddress } from "@/lib/settings/address";
import { visitorName } from "@/lib/support/format";
import { teamText } from "@/lib/support/languages";
import type { Tenant } from "@/lib/support/tenant";
import { isTestRun } from "@/lib/settings/env";

export const EVENT_API_VERSION = "2026-12-18";
export const MAX_ENDPOINTS = 10;
export const SLACK_PREVIEW_CHARS = 200;

/** What a webhook endpoint can subscribe to, with the words shown in Support settings. */
export {
  WEBHOOK_EVENTS,
  SLACK_EVENTS,
  RECORD_EVENTS,
  eventsFor,
  isEventFor,
  isRecordEvent,
  type WebhookEventType,
  type SlackEventType,
  type SupportEventType,
  type EndpointKind,
} from "@/lib/support/event-types";

export const newEventId = () => `evt_${randomBytes(12).toString("base64url")}`;

type TicketSnapshot = {
  id: string;
  websiteId: number;
  number: number;
  subject: string;
  translatedSubject: string | null;
  status: string;
  priority: string;
  channel: string;
  requesterName: string | null;
  requesterEmail: string | null;
  assigneeId: string | null;
  tags: string[];
  createdAt: Date;
  website: { name: string };
};
type MessageSnapshot = {
  id: string;
  authorType: string;
  body: string;
  translation?: Prisma.JsonValue | null;
  attachments?: Prisma.JsonValue | null;
  createdAt: Date;
};

const TICKET_SELECT = {
  id: true,
  websiteId: true,
  number: true,
  subject: true,
  translatedSubject: true,
  status: true,
  priority: true,
  channel: true,
  requesterName: true,
  requesterEmail: true,
  assigneeId: true,
  tags: true,
  createdAt: true,
  isSpam: true,
  website: { select: { name: true } },
} as const;

export const conversationUrl = (ticketId: string) => appAddress(`/support/inbox?ticket=${encodeURIComponent(ticketId)}`);

/** A bot answer is stored as a SYSTEM message carrying `attachments.bot`. Other system lines (greetings, away notes) are not events. */
const isBotMessage = (message: Pick<MessageSnapshot, "authorType" | "attachments">) =>
  message.authorType === "SYSTEM" &&
  Boolean(
    message.attachments &&
    typeof message.attachments === "object" &&
    !Array.isArray(message.attachments) &&
    "bot" in message.attachments,
  );

/** Who wrote a message, in the words the payload uses; null when the message must not leave the workspace. */
export function publicAuthor(message: Pick<MessageSnapshot, "authorType" | "attachments">): "visitor" | "agent" | "bot" | null {
  if (message.authorType === "VISITOR") return "visitor";
  if (message.authorType === "AGENT") return "agent";
  return isBotMessage(message) ? "bot" : null;
}

export type WebhookPayload = {
  id: string;
  type: string;
  created: string;
  apiVersion: string;
  data: {
    conversation: {
      id: string;
      number: number;
      subject: string;
      status: string;
      priority: string;
      channel: string;
      website: { id: number; name: string };
      visitor: { name: string; email: string | null };
      assigneeId: string | null;
      tags: string[];
      createdAt: string;
      url: string;
    };
    message?: { id: string; author: "visitor" | "agent" | "bot"; text: string; createdAt: string };
  };
};

/** The JSON a webhook receives. The same object is stored and sent again on every retry. */
export function buildWebhookPayload(input: {
  id: string;
  type: string;
  ticket: TicketSnapshot;
  message?: MessageSnapshot | null;
  now: Date;
}): WebhookPayload {
  const { ticket, message } = input;
  const author = message ? publicAuthor(message) : null;
  return {
    id: input.id,
    type: input.type,
    created: input.now.toISOString(),
    apiVersion: EVENT_API_VERSION,
    data: {
      conversation: {
        id: ticket.id,
        number: ticket.number,
        subject: ticket.subject,
        status: ticket.status.toLowerCase(),
        priority: ticket.priority.toLowerCase(),
        channel: ticket.channel.toLowerCase(),
        website: { id: ticket.websiteId, name: ticket.website.name },
        visitor: { name: visitorName(ticket), email: ticket.requesterEmail },
        assigneeId: ticket.assigneeId,
        tags: ticket.tags,
        createdAt: ticket.createdAt.toISOString(),
        url: conversationUrl(ticket.id),
      },
      ...(message && author
        ? { message: { id: message.id, author, text: message.body, createdAt: message.createdAt.toISOString() } }
        : {}),
    },
  };
}

/** Slack reads &, < and > as markup; a visitor's words must not turn into a link or a mention. */
export const slackEscape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const SLACK_TITLE: Record<SlackEventType, string> = {
  "conversation.created": "New conversation",
  "conversation.handover": "The chatbot handed a conversation to your team",
  "conversation.assigned": "Conversation assigned",
  "conversation.first_reply_due": "First reply due soon",
};

/** The message a Slack channel gets. The visitor's words are included only when the connection keeps previews on. */
export function renderSlackEvent(input: {
  type: SlackEventType;
  ticket: TicketSnapshot;
  preview: string | null;
  assigneeName?: string | null;
  includePreview: boolean;
  isTest?: boolean;
}) {
  const { ticket } = input;
  const title = `${input.isTest ? "[Test] " : ""}${SLACK_TITLE[input.type]}`;
  // A chat's subject is the visitor's first words, so a connection with previews off gets the reference instead.
  const subject = input.includePreview ? (ticket.translatedSubject ?? ticket.subject) : `Conversation ${ticket.number}`;
  const fields = [
    { label: "Website", value: ticket.website.name },
    { label: "Visitor", value: visitorName(ticket) },
    ...(input.type === "conversation.assigned" ? [{ label: "Assigned to", value: input.assigneeName ?? "Nobody" }] : []),
  ];
  const preview =
    input.includePreview && input.preview ? input.preview.replace(/\s+/g, " ").trim().slice(0, SLACK_PREVIEW_CHARS) : "";
  return {
    text: slackEscape(`${title}: ${subject}`),
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*${slackEscape(title)}*\n${slackEscape(subject)}` } },
      {
        type: "section",
        fields: fields.map((field) => ({ type: "mrkdwn", text: `*${field.label}*\n${slackEscape(field.value)}` })),
      },
      ...(preview ? [{ type: "section", text: { type: "mrkdwn", text: `>${slackEscape(preview)}` } }] : []),
      {
        type: "actions",
        elements: [{ type: "button", text: { type: "plain_text", text: "Open conversation" }, url: conversationUrl(ticket.id) }],
      },
    ],
  };
}

type EndpointRow = { id: string; websiteId: number | null; kind: string; events: string[] };
type CacheEntry = { at: number; endpoints: EndpointRow[] };
const CACHE_MS = 30_000;
const cache = new Map<string, CacheEntry>();

/** Called when a workspace's endpoints change, so the next event sees them at once. */
export function forgetEndpoints(workspaceId: string) {
  cache.delete(workspaceId);
}

/** Active endpoints of a workspace. Cached briefly: this runs on every message. */
export async function activeEndpoints(workspaceId: string, now: number): Promise<EndpointRow[]> {
  const hit = cache.get(workspaceId);
  if (hit && now - hit.at < CACHE_MS) return hit.endpoints;
  const endpoints = await workspaceDb(workspaceId).supportEventEndpoint.findMany({
    where: { workspaceId, active: true },
    select: { id: true, websiteId: true, kind: true, events: true },
  });
  cache.set(workspaceId, { at: now, endpoints });
  return endpoints;
}

export type EventJob = {
  workspaceId: string;
  deliveryId: string;
  delayMs?: number;
  /** Set when a person sends a delivery again. */ again?: number;
};
let enqueueOverride: ((job: EventJob) => Promise<unknown>) | null = null;
/** Tests replace the queue here, so they need no Redis. Null puts the real one back. */
export function setEventEnqueue(fn: ((job: EventJob) => Promise<unknown>) | null) {
  enqueueOverride = fn;
}

export async function enqueueDelivery(job: EventJob) {
  if (enqueueOverride) return void (await enqueueOverride(job));
  // Database tests write the delivery rows and stop there.
  if (isTestRun) return;
  const { enqueueEventDelivery } = await import("@/lib/support/event-queue");
  await enqueueEventDelivery({ id: job.deliveryId, workspaceId: job.workspaceId }, job.delayMs, job.again);
}

/** A new conversation's first words are stored a moment after the conversation, so its Slack message waits for them. */
const SLACK_CREATED_DELAY_MS = 5000;

export type EmitInput = {
  ticketId: string;
  messageId?: string;
  /** One delivery per endpoint for this key, however many times the event is raised (the first-reply notice is raised per teammate). */
  dedupeKey?: string;
};

/**
 * Sends one Support event to every endpoint of the workspace that subscribes to it. Returns how many deliveries were queued.
 * Never throws: the conversation change is already saved, and a broken endpoint or queue must not undo it.
 */
export async function emitSupportEvent(
  tenant: Tenant,
  type: SupportEventType,
  input: EmitInput,
  now = new Date(),
): Promise<number> {
  const db = workspaceDb(tenant.workspaceId);
  try {
    const endpoints = (await activeEndpoints(tenant.workspaceId, now.getTime())).filter(
      (endpoint) =>
        (endpoint.websiteId === null || endpoint.websiteId === tenant.websiteId) &&
        endpoint.events.includes(type) &&
        isEventFor(endpoint.kind as EndpointKind, type),
    );
    if (!endpoints.length) return 0;
    const ticket = await db.supportTicket.findFirst({
      where: { id: input.ticketId, workspaceId: tenant.workspaceId, websiteId: tenant.websiteId },
      select: TICKET_SELECT,
    });
    if (!ticket || ticket.isSpam) return 0;
    const message = input.messageId
      ? await db.supportMessage.findFirst({
          where: { id: input.messageId, ticketId: ticket.id, workspaceId: tenant.workspaceId },
          select: { id: true, authorType: true, body: true, attachments: true, createdAt: true },
        })
      : null;
    // An internal note, or a system line that is not a bot answer, stays inside the workspace.
    if (type === "message.created" && (!message || !publicAuthor(message))) return 0;

    const eventId = input.dedupeKey ? `evt_${input.dedupeKey}` : newEventId();
    let queued = 0;
    for (const endpoint of endpoints) {
      if (
        input.dedupeKey &&
        (await db.supportEventDelivery.findFirst({ where: { endpointId: endpoint.id, eventId }, select: { id: true } }))
      )
        continue;
      const payload =
        endpoint.kind === "slack"
          ? ({ slack: true, ticketId: ticket.id } as const)
          : buildWebhookPayload({ id: eventId, type, ticket, message, now });
      // Two requests can pass the check above together; the unique index lets only one of them queue the event.
      const delivery = await db.supportEventDelivery
        .create({
          data: {
            workspaceId: tenant.workspaceId,
            endpointId: endpoint.id,
            eventId,
            eventType: type,
            payload: payload as unknown as Prisma.InputJsonValue,
          },
        })
        .catch((error: unknown) => {
          if ((error as { code?: string } | null)?.code === "P2002") return null;
          throw error;
        });
      if (!delivery) continue;
      await enqueueDelivery({
        workspaceId: tenant.workspaceId,
        deliveryId: delivery.id,
        delayMs: endpoint.kind === "slack" && type === "conversation.created" ? SLACK_CREATED_DELAY_MS : undefined,
      });
      queued += 1;
    }
    return queued;
  } catch (error) {
    // The ids are enough to find it; message text and URLs stay out of the log.
    console.error(
      `[support-events] could not queue ${type} for ${input.ticketId}`,
      error instanceof Error ? error.message.slice(0, 200) : "unknown error",
    );
    return 0;
  }
}

/** What a Slack message needs at send time: the conversation as it is now and the visitor's latest words. */
export async function loadSlackContext(workspaceId: string, ticketId: string) {
  const db = workspaceDb(workspaceId);
  const ticket = await db.supportTicket.findFirst({ where: { id: ticketId, workspaceId }, select: TICKET_SELECT });
  if (!ticket) return null;
  const [latest, assignee] = await Promise.all([
    db.supportMessage.findFirst({
      where: { ticketId, workspaceId, authorType: "VISITOR" },
      orderBy: { createdAt: "desc" },
      select: { body: true, translation: true },
    }),
    ticket.assigneeId ? db.user.findUnique({ where: { id: ticket.assigneeId }, select: { name: true, email: true } }) : null,
  ]);
  return {
    ticket,
    preview: latest ? teamText(latest.body, latest.translation) : null,
    assigneeName: assignee ? (assignee.name ?? assignee.email) : null,
  };
}

/** A made-up conversation for "Send test", so a test never carries a real visitor's words. */
export function sampleTicket(websiteName = "Your website"): TicketSnapshot {
  return {
    id: "test_conversation",
    websiteId: 0,
    number: 0,
    subject: "Test event from Invizo Support",
    translatedSubject: null,
    status: "OPEN",
    priority: "NORMAL",
    channel: "CHAT",
    requesterName: "Test visitor",
    requesterEmail: "visitor@example.com",
    assigneeId: null,
    tags: [],
    createdAt: new Date(),
    website: { name: websiteName },
  };
}
