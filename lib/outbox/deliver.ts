import type { Deps } from "@/lib/calendar/outside/providers";
import type { OutboxMessage } from "@prisma/client";
import { workspaceDb } from "@/lib/db";
import { getObject } from "@/lib/files/storage";
import { chosenService, sendThrough } from "@/lib/mail/send";
import { MailError, type Mail, type SentMail } from "@/lib/mail/types";
import type { Content } from "@/lib/outbox/queue";
import { renderBlocks } from "@/lib/templates/render";

type Sent = SentMail & { service: string };

/** Puts current values into property blocks. Other content is already finished. */
export async function renderContent(workspaceId: string, content: Content): Promise<Content> {
  if (content.kind !== "blocks") return content;
  const { blocks, footer, lang, letter, ...extras } = content;
  return { ...extras, ...(await renderBlocks(workspaceDb(workspaceId), blocks, footer, lang, letter)), kind: "mail" };
}

async function filesOf(workspaceId: string, files: (Content & { kind: "mail" })["files"] = []): Promise<Mail["attachments"]> {
  return Promise.all(
    files.map(async (file) => {
      if ("content" in file) return { ...file, content: Buffer.from(file.content, "base64") };
      const stored = await workspaceDb(workspaceId).file.findFirst({ where: { id: file.fileId, status: "READY" } });
      const bytes = stored && (await getObject(stored.visibility, stored.key));
      if (!bytes) throw new MailError("message", `The file "${file.filename}" is no longer there.`);
      return { filename: file.filename, contentType: file.contentType, content: bytes };
    }),
  );
}

/** Hands one message to its service. Throws a `MailError` when it was not taken. */
export async function deliver(row: OutboxMessage, content: Content, key: string, deps: Deps = {}): Promise<Sent> {
  if (row.channel !== "EMAIL") {
    const { sendOnChannel } = await import("@/lib/channels/send");
    return sendOnChannel(row, content, key);
  }
  if (content.kind !== "mail") throw new MailError("message", "This is not an email.");
  const { kind: _, files, cc, bcc, toAll, asked, passOn, threadKey, ...body } = content;
  const mail = { ...body, to: row.toAddress, subject: row.subject ?? "", attachments: await filesOf(row.workspaceId, files) };
  if (row.mailboxId) {
    const { sendFromMailbox } = await import("@/lib/mailbox/send");
    return sendFromMailbox(row, { ...mail, cc, bcc }, { toAll, asked, passOn, threadKey }, deps);
  }
  const service = await chosenService(row.workspaceId);
  return { ...(await sendThrough(service, mail, key)), service: service?.kind ?? "smtp" };
}
