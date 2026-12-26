import { workspaceTx, type Tx } from "@/lib/db";
import type { Actor } from "@/lib/history/record";
import { publishTicketChange } from "@/lib/support/live";

/**
 * The conversation a skill works for. The server fills it in from the signed session of the visitor; nothing in it
 * comes from the model. Who the person is, is read from the conversation itself inside each transaction.
 */
export type Talk = {
  workspaceId: string;
  websiteId: number;
  channel: "chat";
  ticketId: string;
  visitorKey: string;
  /** Who the history names. Left out: the chatbot. */
  actor?: Actor;
  now?: Date;
};

export const CHATBOT: Actor = { kind: "CHATBOT", id: null, name: "Chatbot" };
export const actorOf = (talk: Talk): Actor => talk.actor ?? CHATBOT;
export const SOURCES = { chat: { booking: "chatbot", lead: "Website chat" } } as const;

/** What the conversation says about the person in it. */
export type Speaker = {
  name: string | null;
  email: string | null;
  phone: string | null;
  leadId: string | null;
  contactId: string | null;
  /** The home the conversation started from. */
  propertyId: string | null;
  assigneeId: string | null;
};

/** Locks the conversation, so two requests in it follow each other, and reads who is speaking. */
export async function readSpeaker(db: Tx, talk: Talk): Promise<Speaker> {
  await db.$executeRaw`SELECT 1 FROM "SupportTicket" WHERE "id" = ${talk.ticketId} FOR UPDATE`;
  const ticket = await db.supportTicket.findFirstOrThrow({
    where: { id: talk.ticketId, websiteId: talk.websiteId, visitorKey: talk.visitorKey },
  });
  const { requesterName: name, requesterEmail: email, requesterPhone: phone, leadId, contactId, propertyId, assigneeId } = ticket;
  return { name, email, phone, leadId, contactId, propertyId, assigneeId };
}

export async function saveSpeaker(
  db: Tx,
  talk: Talk,
  person: Partial<Pick<Speaker, "name" | "email" | "phone" | "leadId">>,
): Promise<void> {
  const { name, email, phone, leadId } = person;
  await db.supportTicket.update({
    where: { id: talk.ticketId },
    data: { requesterName: name, requesterEmail: email, requesterPhone: phone, leadId },
  });
}

/** Runs a skill that changes something, then tells open screens. */
export async function within<T>(talk: Talk, work: (db: Tx) => Promise<T>): Promise<T> {
  const result = await workspaceTx(talk.workspaceId, work);
  await publishTicketChange(talk.workspaceId, talk.ticketId);
  return result;
}
