import type { Prisma } from "@prisma/client";
import { MailboxError } from "@/lib/mailbox/imap";
import { OutsideCalendarError } from "@/lib/calendar/outside/providers";

/** One interface for every kind of mailbox. Nothing outside the adapters knows whether it is IMAP, Google or Microsoft. */

export type Address = { name: string | null; address: string };
/** What is known about a message without reading it. */
export type MailHead = {
  outsideId: string;
  messageId: string | null;
  /** The conversation as the provider sees it. Null where only the references say it. */
  threadKey: string | null;
  /** Message ids it answers, the oldest first. */
  references: string[];
  from: Address;
  /** Where answers go when that is not the sender. */
  replyTo: string | null;
  to: string[];
  cc: string[];
  subject: string;
  sentAt: Date;
  seen: boolean;
  /** True when it was sent from this mailbox. */
  sent: boolean;
  /** Newsletters, notices of absence and other mail nobody wrote by hand. */
  automatic: boolean;
};
export type MailFolder = { id: string; name: string; kind: "inbox" | "sent" | null };
export type Position = Prisma.InputJsonValue;

export type MailClient = {
  folders(): Promise<MailFolder[]>;
  /**
   * What is new in a folder. `saved` is the last position this gave out, or null for the first time. After a position is
   * kept, everything before it counts as read. `known` says which messages are already here.
   */
  changes(
    folder: MailFolder,
    saved: unknown,
    since: Date,
    known: (outsideIds: string[]) => Promise<Set<string>>,
  ): AsyncGenerator<{ heads: MailHead[]; position: Position | null }>;
  /** The whole message as it was received. */
  raw(outsideId: string): Promise<Buffer>;
  /** Sends a finished message and sees to it that it is in the mailbox's own sent folder. Throws a `MailError`. */
  send(message: Outgoing): Promise<void>;
};
export type Outgoing = {
  raw: Buffer;
  envelope: { from: string | false; to: string[] };
  messageId: string;
  /** The conversation it continues, for providers that want to be told. */
  threadKey: string | null;
};

export const plain = (text: string, most: number) => text.replaceAll("\u0000", "").slice(0, most);
export const lower = (address: string | undefined | null) => plain((address ?? "").trim().toLowerCase(), 320);

/** Whether the headers say that a machine wrote it. Names in lower case. */
export function isAutomatic(headers: Map<string, string>): boolean {
  const auto = headers.get("auto-submitted")?.toLowerCase();
  if (auto && !auto.startsWith("no")) return true;
  if (/bulk|list|junk|auto_reply/i.test(headers.get("precedence") ?? "")) return true;
  return headers.has("list-id") || headers.has("list-unsubscribe") || headers.has("x-autoreply");
}

export const messageIds = (text: string | undefined): string[] =>
  [...(text ?? "").matchAll(/<[^<>\s]{1,490}>/g)].map((found) => found[0]).slice(0, 100);

/** Says in one way what went wrong, whichever provider it was. */
export function mailProblem(error: unknown): MailboxError {
  if (error instanceof MailboxError) return error;
  if (error instanceof OutsideCalendarError) {
    if (error.kind === "access") return new MailboxError("access", "The access was withdrawn or has run out.");
    if (error.kind === "gone") return new MailboxError("gone", "This is not in the mailbox any more.");
    if (error.kind === "refused") return new MailboxError("refused", error.message);
    return new MailboxError("busy", error.message);
  }
  return new MailboxError("busy", "The mailbox could not be read.");
}
