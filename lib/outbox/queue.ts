import { randomUUID } from "node:crypto";
import type { MessageChannel, Prisma } from "@prisma/client";
import { workspaceDb, type Tx } from "@/lib/db";
import type { Locale } from "@/lib/i18n/locales";
import { base64Of, type Mail } from "@/lib/mail/types";
import { enqueue } from "@/lib/queue/jobs";
import { decrypt, seal } from "@/lib/security/encrypt";
import type { MailBlock } from "@/lib/templates/blocks";
import type { Letter } from "@/lib/templates/render";

/**
 * The outbox: everything the CRM sends to people is a row here first, written in the transaction of the action that
 * causes it. The worker sends it (./run) and checks consent, quiet hours and limits at that moment, not before.
 */

type StoredFile = { filename: string; contentType: string } & ({ content: string } | { fileId: string });
type MailExtras = {
  replyTo?: string;
  headers?: Record<string, string>;
  files?: StoredFile[];
  cc?: string[];
  bcc?: string[];
  /** From a mailbox: everybody it is addressed to. The row itself holds one of them. */
  toAll?: string[];
  /** From a mailbox: these people did not write first, so they are asked about consent again when it is sent. */
  asked?: string[];
  /** From a mailbox: a message there whose files go along. */
  passOn?: string;
  /** From a mailbox: the conversation it continues. */
  threadKey?: string;
};
export type Content =
  | ({ kind: "mail"; html: string; text: string } & MailExtras)
  /** Rendered when it is sent, so property blocks show the values of that moment. */
  | ({ kind: "blocks"; blocks: MailBlock[]; footer: string; lang?: Locale; letter?: Letter } & MailExtras)
  | { kind: "text"; text: string }
  | { kind: "template"; templateId: string; values: string[]; text: string };
/** What was handed over is kept until the outcome is known: a second try with the same key must be the same message. */
export type Payload = { content: Content; rendered?: Content; round: number };

export type Draft = {
  channel?: MessageChannel;
  purpose: string;
  to: string;
  subject?: string;
  content: Content;
  /** Who wrote or caused it. */
  by: { id: string | null; name: string };
  record?: { type: string; id: string };
  /** False only for colleagues: consent is not asked for. */
  personal?: boolean;
  /** Written by a machine: waits for the end of the quiet hours and counts for the limit per person. */
  quiet?: boolean;
  /** Sent once, however often it is queued. */
  key?: string;
  sendAfter?: Date;
  validUntil?: Date;
} & Partial<Record<"ticketId" | "supportMessageId" | "runId" | "mailboxId" | "channelNumberId" | "templateId", string>>;

const purposeOf = (id: string) => `outbox:${id}`;
export const packPayload = (id: string, payload: Payload) => seal(JSON.stringify(payload), purposeOf(id));
export const unpackPayload = (id: string, stored: string) => JSON.parse(decrypt(stored, purposeOf(id))) as Payload;

/** Writes the message down. Returns its id, or null when the same key was queued before. */
export async function queueMessage(db: Pick<Tx, "outboxMessage">, workspaceId: string, draft: Draft): Promise<string | null> {
  const id = randomUUID();
  const { by, content, record, to, channel = "EMAIL", sendAfter = new Date(), ...rest } = draft;
  const data: Prisma.OutboxMessageUncheckedCreateInput = {
    ...rest,
    ...{ id, workspaceId, channel, sendAfter },
    toAddress: channel === "EMAIL" ? to.trim().toLowerCase() : to,
    ...{ recordType: record?.type, recordId: record?.id, createdById: by.id, byName: by.name },
    payload: packPayload(id, { content, round: 0 }),
  };
  const { count } = await db.outboxMessage.createMany({ data: [data], skipDuplicates: true });
  if (!count) return null;
  wakeOutbox(workspaceId, Math.max(0, sendAfter.getTime() - Date.now()) + 1000);
  return id;
}

/** Asks the worker to look. Without it the regular check, which runs every minute, finds the message. */
export function wakeOutbox(workspaceId: string, delay = 0): void {
  // Later than an hour is left to the regular check, so the queue is not filled with timers.
  if (delay > 3_600_000) return;
  enqueue("outbox.run", { workspaceId }, { delay, attempts: 1 }).catch((error: unknown) =>
    console.warn("[outbox] could not wake the worker", error instanceof Error ? error.message : ""),
  );
}

export const mailContent = ({ html, text, replyTo, headers, attachments }: Omit<Mail, "to" | "subject">): Content => ({
  ...{ kind: "mail", html, text, replyTo, headers },
  files: attachments?.map((file) => ({ filename: file.filename, contentType: file.contentType, content: base64Of(file) })),
});

type About = Omit<Draft, "to" | "subject" | "content" | "channel">;

/** One finished email into the outbox. */
export const queueMail = (db: Pick<Tx, "outboxMessage">, workspaceId: string, { to, subject, ...mail }: Mail, about: About) =>
  queueMessage(db, workspaceId, { ...about, to, subject, content: mailContent(mail) });

export type QueueStaffMail = (mail: Mail, workspaceId: string) => Promise<unknown>;

/** Mail to colleagues that belongs to no other change. */
export const queueStaffMail =
  (purpose: string): QueueStaffMail =>
  (mail, workspaceId) =>
    queueMail(workspaceDb(workspaceId) as unknown as Tx, workspaceId, mail, {
      ...{ purpose, personal: false, by: { id: null, name: "InvizoCRM" } },
    });

/** Takes back what is still waiting, for example a reminder for an event that was moved. */
export async function cancelWaiting(db: Pick<Tx, "outboxMessage">, where: Prisma.OutboxMessageWhereInput): Promise<number> {
  const { count } = await db.outboxMessage.updateMany({
    where: { ...where, status: { in: ["QUEUED", "HELD"] } },
    data: { status: "CANCELLED", payload: null },
  });
  return count;
}
