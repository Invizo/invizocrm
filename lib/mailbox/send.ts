import type { OutboxMessage } from "@prisma/client";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { removeFiles } from "@/lib/files/upload";
import { composeMail } from "@/lib/mail/smtp";
import { MailError, stopsAll, type Mail, type SentMail } from "@/lib/mail/types";
import { syncMailboxSoon, withMailbox } from "@/lib/mailbox/accounts";
import { readFiles } from "@/lib/mailbox/content";
import { MailboxError } from "@/lib/mailbox/imap";
import { markBroken } from "@/lib/mailbox/sync";
import { mayContact } from "@/lib/records/consent";
import { notify } from "@/lib/records/notifications";

type Deps = Parameters<typeof withMailbox>[1];
type Letter = Mail & { cc?: string[]; bcc?: string[] };
type About = { toAll?: string[]; asked?: string[]; passOn?: string; threadKey?: string };

/** The id every mail program sees. Made from the row, so a second try is recognized as the same message. */
export const letterId = (rowId: string, address: string) => `<${rowId}@${address.split("@")[1]}>`;

/** Sends through a connected mailbox, so the message is in its sent folder like any other. */
export async function sendFromMailbox(
  row: OutboxMessage,
  letter: Letter,
  { toAll, asked = [], passOn, threadKey }: About = {},
  deps: Deps = {},
): Promise<SentMail & { service: string }> {
  const db = workspaceDb(row.workspaceId);
  const box = await db.mailbox.findFirst({ where: { id: row.mailboxId! }, include: { account: true } });
  if (!box?.account.mail || box.account.brokenAt) throw new MailError("message", "This mailbox is not connected any more.");
  const writer = row.createdById;
  // A letter planned for later must not go out in the name of someone who left in the meantime.
  const works = writer && (await db.membership.count({ where: { userId: writer, deactivatedAt: null } }));
  if (!works || !(box.ownerId ? box.ownerId === writer : box.memberIds.includes(writer)))
    throw new MailError("message", "You may not send from this mailbox any more.");
  for (const address of asked)
    if (!(await mayContact(db as unknown as Tx, "EMAIL", address)))
      throw new MailError("message", `${address} does not want emails.`);
  try {
    return await withMailbox(box.account, deps, async (client) => {
      const passed = passOn ? await readFiles(await client.raw(passOn)) : [];
      const attachments = [...(letter.attachments ?? []), ...passed];
      const messageId = letterId(row.id, box.address);
      const { raw, envelope } = await composeMail(
        { ...letter, to: toAll?.join(", ") ?? letter.to, attachments, messageId },
        { name: box.name === box.address ? "" : box.name, email: box.address },
      );
      await client.send({ raw, messageId, envelope, threadKey: threadKey ?? null });
      return { providerId: messageId, service: box.account.provider };
    });
  } catch (error) {
    if (error instanceof MailboxError) {
      if (error.kind === "access") await markBroken(box, error.message);
      if (error.kind === "busy") throw new MailError("busy", error.message);
      throw new MailError("message", passOn && error.kind === "gone" ? "The message you pass on is gone." : error.message);
    }
    // What stops one mailbox is told to the person who writes. Their email goes back to the drafts instead of waiting.
    if (error instanceof MailError && stopsAll(error.kind)) {
      if (error.kind === "key") await markBroken(box, error.message);
      throw new MailError("message", error.message);
    }
    throw error;
  }
}

/** Once it is known what came of a message: the draft goes, or comes back with the reason. */
export async function settleLetter(row: OutboxMessage, sent: boolean, reason: string): Promise<void> {
  const { workspaceId, id: outboxId, mailboxId } = row;
  const db = workspaceDb(workspaceId);
  const draft = await db.mailDraft.findFirst({ where: { outboxId } });
  if (sent) {
    if (draft) await removeDraft(workspaceId, draft.id);
    return syncMailboxSoon(workspaceId, mailboxId!, 3000);
  }
  if (!draft) return;
  const error = reason.slice(0, 500);
  await workspaceTx(workspaceId, async (tx) => {
    await tx.mailDraft.updateMany({ where: { id: draft.id }, data: { outboxId: null, sendAt: null, error } });
    await notify(tx, workspaceId, { id: null, name: "InvizoCRM" }, [draft.userId], "mail_not_sent", {
      ...{ recordType: "mail_draft", recordId: draft.id, label: `${row.subject || row.toAddress}. ${error}` },
    });
  });
}

/** Takes a draft away with its files, and the sign that somebody is writing. */
export async function removeDraft(workspaceId: string, id: string): Promise<void> {
  const db = workspaceDb(workspaceId);
  const draft = await db.mailDraft.findFirst({ where: { id } });
  if (!draft) return;
  const files = await db.file.findMany({ where: { recordType: "mailDraft", recordId: id }, select: { id: true } });
  await db.mailDraft.deleteMany({ where: { id } });
  await stopTyping(db as unknown as Tx, draft);
  await removeFiles(
    workspaceId,
    files.map((file) => file.id),
  );
}

export async function stopTyping(db: Tx, draft: { mailboxId: string; answersId: string | null; userId: string }): Promise<void> {
  if (!draft.answersId) return;
  const message = await db.mailMessage.findFirst({ where: { id: draft.answersId }, select: { threadKey: true } });
  if (!message) return;
  await db.mailThread.updateMany({
    where: { mailboxId: draft.mailboxId, threadKey: message.threadKey, typingById: draft.userId },
    data: { typingById: null, typingAt: null },
  });
}
