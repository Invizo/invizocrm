import type { SupportTicketChannel } from "@prisma/client";
import { answerAddress } from "@/lib/channels/access";
import { filledTemplate, gapsOf, templateOf } from "@/lib/channels/templates";
import { homeLine, phoneText } from "@/lib/channels/phone-text";
import { consentChannel } from "@/lib/channels/stop";
import type { Channel } from "@/lib/channels/types";
import { workspaceDb, type Tx } from "@/lib/db";
import { conflict, invalid, notFound } from "@/lib/http/errors";
import { queueMessage } from "@/lib/outbox/queue";
import { propertyCards } from "@/lib/properties/cards";
import { mayContact } from "@/lib/records/consent";
import type { Tenant } from "@/lib/support/tenant";
import { appendMessage } from "@/lib/support/tickets";
import type { FieldName } from "@/lib/templates/fields";
import { templateFacts } from "@/lib/templates/values";

/** Answers of the team in a WhatsApp or SMS conversation. */

/** WhatsApp allows free text this long after the client's last message. */
export const WINDOW = 24 * 60 * 60_000;

export type LineTicket = {
  id: string;
  channel: SupportTicketChannel;
  channelNumberId: string | null;
  requesterPhone: string | null;
  visitorKey: string | null;
};
/** Why nothing, or only a template, can be written now. */
export type Closed = "window" | "stopped" | "number";
export type LineState = {
  channel: Channel;
  /** The agency's own number. Null when it was removed. */
  number: string | null;
  until: string | null;
  closed: Closed | null;
  waited: boolean;
};

const REASONS: Record<Closed, string> = {
  window: "The client last wrote more than 24 hours ago. WhatsApp now allows only an approved template.",
  stopped: "This person does not want messages on this channel.",
  number: "The number of this conversation is not connected, or it cannot send yet.",
};

/** Null for a chat on the website. */
export async function lineState(db: Tx, ticket: LineTicket, now = new Date()): Promise<LineState | null> {
  if (ticket.channel === "CHAT") return null;
  const { channel } = ticket;
  const address = answerAddress(ticket);
  const [number, last, account] = await Promise.all([
    ticket.channelNumberId ? db.channelNumber.findFirst({ where: { id: ticket.channelNumberId } }) : null,
    db.supportMessage.findFirst({
      where: { ticketId: ticket.id, authorType: "VISITOR" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
    db.channelAccount.findFirst({ select: { id: true } }),
  ]);
  const until = channel === "WHATSAPP" && last ? new Date(last.createdAt.getTime() + WINDOW) : null;
  const allowed = address ? await mayContact(db, consentChannel(channel), address) : false;
  const closed: Closed | null =
    !account || number?.state !== "ready" || !address
      ? "number"
      : !allowed
        ? "stopped"
        : channel === "WHATSAPP" && (!until || until <= now)
          ? "window"
          : null;
  return { channel, number: number?.number ?? null, until: until?.toISOString() ?? null, closed, waited: Boolean(last) };
}

/** Refuses before anything is stored, so a message that cannot go never looks sent. */
export async function assertCanReply(db: Tx, ticket: LineTicket): Promise<void> {
  const state = await lineState(db, ticket);
  if (state?.closed) throw conflict(state.closed === "stopped" ? "no_consent" : state.closed, REASONS[state.closed]);
}

type Message = { id: string; body: string; propertyIds: string[] };

/** The stored reply goes to the phone through the outbox. Its id is the key, so it leaves once. */
export async function sendReply(tenant: Tenant, ticket: LineTicket, message: Message, by: { id: string; name: string }) {
  if (ticket.channel === "CHAT") return;
  const db = workspaceDb(tenant.workspaceId);
  const cards = await propertyCards(db, message.propertyIds);
  const lines = message.propertyIds.flatMap((id) => cards.get(id) ?? []).map((card) => homeLine(card));
  await queueMessage(db, tenant.workspaceId, {
    ...{
      channel: ticket.channel,
      purpose: "reply",
      to: answerAddress(ticket)!,
      channelNumberId: ticket.channelNumberId ?? undefined,
    },
    content: { kind: "text", text: [phoneText(message.body), ...lines].filter(Boolean).join("\n") },
    ...{ by, ticketId: ticket.id, supportMessageId: message.id, key: `reply:${message.id}` },
  });
}

const subjectOf = async (db: Tx, ticketId: string) => {
  const ticket = await db.supportTicket.findFirstOrThrow({
    where: { id: ticketId },
    select: { contactId: true, leadId: true, propertyId: true, requesterName: true },
  });
  const { contactId, leadId } = ticket;
  return { ticket, subject: contactId ? { type: "contact", id: contactId } : leadId ? { type: "lead", id: leadId } : null };
};

/** The approved templates, with each gap filled as far as the CRM knows the value. */
export async function replyTemplates(db: Tx, ticketId: string, agentId: string) {
  const rows = await db.messageTemplate.findMany({
    where: { channel: "WHATSAPP", state: "approved" },
    orderBy: { name: "asc" },
    take: 200,
  });
  const { ticket, subject } = await subjectOf(db, ticketId);
  const facts = rows.length && subject ? await templateFacts(db, subject, agentId) : null;
  return rows.map(templateOf).map(({ id, name, language, text, fields }) => ({
    ...{ id, name, language, text },
    values: fields.map((field) => {
      if (!field) return "";
      if (facts) return facts.values[field as FieldName] ?? "";
      const known = ticket.requesterName ?? "";
      return field === "contact.name" ? known : field === "contact.first_name" ? (known.split(/\s+/)[0] ?? "") : "";
    }),
  }));
}

export async function sendTemplateReply(
  tenant: Tenant,
  ticket: LineTicket,
  input: { templateId: string; values: string[] },
  by: { id: string; name: string },
) {
  const db = workspaceDb(tenant.workspaceId);
  const state = await lineState(db, ticket);
  if (ticket.channel !== "WHATSAPP" || !state) throw conflict("no_template", "Templates are for WhatsApp conversations.");
  if (state.closed && state.closed !== "window")
    throw conflict(state.closed === "stopped" ? "no_consent" : state.closed, REASONS[state.closed]);
  const row = await db.messageTemplate.findFirst({ where: { id: input.templateId, channel: "WHATSAPP", state: "approved" } });
  if (!row) throw notFound("This template");
  const { text } = templateOf(row);
  // WhatsApp refuses a value that is empty or has line breaks.
  const values = input.values.map((value) => value.replace(/\s+/g, " ").trim());
  if (values.length !== gapsOf(text) || values.some((value) => !value)) throw invalid("Fill every gap first.");
  const body = filledTemplate(text, values);
  const message = await appendMessage(tenant, ticket.id, { authorType: "AGENT", authorUserId: by.id, body, setPending: true });
  await queueMessage(db, tenant.workspaceId, {
    ...{
      channel: "WHATSAPP",
      purpose: "reply",
      to: answerAddress(ticket)!,
      channelNumberId: ticket.channelNumberId ?? undefined,
    },
    content: { kind: "template", templateId: row.id, values, text: body },
    ...{ by, ticketId: ticket.id, supportMessageId: message.id, key: `reply:${message.id}`, templateId: row.id },
  });
}
