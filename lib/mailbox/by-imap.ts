import type { FetchMessageObject, ImapFlow } from "imapflow";
import { setTimeout as pause } from "node:timers/promises";
import { sendRaw, type SmtpServer } from "@/lib/mail/smtp";
import {
  isAutomatic,
  lower,
  messageIds,
  plain,
  type Address,
  type MailClient,
  type MailFolder,
  type MailHead,
} from "@/lib/mailbox/client";
import {
  closeImap,
  inFolder,
  MailboxError,
  mailboxProblem,
  MOST_MAIL_BYTES,
  openImap,
  type ImapServer,
} from "@/lib/mailbox/imap";

/** Any mailbox with IMAP for reading and SMTP for sending. */

export type ImapAccess = { imap: ImapServer; smtp: SmtpServer };
type Saved = { validity: string; uid: number };

const BATCH = 200;
const HEADERS = ["references", "in-reply-to", "auto-submitted", "precedence", "list-id", "list-unsubscribe", "x-autoreply"];
/** Folder names of servers that do not say which folder is which. */
const SENT_NAMES = /^(?:inbox[./])?(?:sent|sent items|sent messages|sent mail|gesendet|envoyés|enviados|inviati|verzonden)$/i;
/** These put a copy into the sent folder on their own. */
const FILES_ITSELF = /(?:^|\.)(?:gmail\.com|googlemail\.com|office365\.com|outlook\.com)$/i;

export const imapId = (validity: string, uid: number, folder: string) => `${validity}.${uid}.${folder}`;
function readId(outsideId: string) {
  const [validity, uid, ...folder] = outsideId.split(".");
  return { validity, uid: Number(uid), folder: folder.join(".") };
}

function headersOf(message: FetchMessageObject): Map<string, string> {
  const lines = (message.headers?.toString("utf8") ?? "").replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/);
  return new Map(
    lines.flatMap((line) => {
      const at = line.indexOf(":");
      return at > 0 ? [[line.slice(0, at).toLowerCase(), line.slice(at + 1).trim()] as const] : [];
    }),
  );
}

type EnvelopeAddress = { name?: string; address?: string };
const addressOf = (entry: EnvelopeAddress | undefined): Address => ({
  name: plain(entry?.name ?? "", 200) || null,
  address: lower(entry?.address),
});
const listOf = (entries: EnvelopeAddress[] | undefined) =>
  (entries ?? [])
    .map((entry) => lower(entry.address))
    .filter(Boolean)
    .slice(0, 200);

function headOf(message: FetchMessageObject, validity: string, folder: MailFolder): MailHead {
  const { envelope = {} as NonNullable<FetchMessageObject["envelope"]> } = message;
  const headers = headersOf(message);
  const references = messageIds(headers.get("references"));
  const date = [envelope.date, message.internalDate].map((value) => (value ? new Date(value) : null));
  // The date in a message is whatever its sender wrote. One from the future would stay on top for ever.
  const sentAt = date.find((value) => value && !Number.isNaN(+value) && +value < Date.now() + 86_400_000);
  return {
    outsideId: imapId(validity, message.uid, folder.id),
    messageId: messageIds(envelope.messageId)[0] ?? null,
    threadKey: null,
    references: references.length ? references : messageIds(headers.get("in-reply-to")),
    ...{
      from: addressOf(envelope.from?.[0]),
      replyTo: addressOf(envelope.replyTo?.[0]).address || null,
      to: listOf(envelope.to),
      cc: listOf(envelope.cc),
    },
    subject: plain(envelope.subject ?? "", 500),
    sentAt: sentAt ?? new Date(),
    seen: message.flags?.has("\\Seen") ?? true,
    sent: folder.kind === "sent",
    automatic: isAutomatic(headers),
  };
}

export function imapClient(access: ImapAccess): { client: MailClient; close: () => Promise<void> } {
  let open: Promise<ImapFlow> | undefined;
  const connection = () => (open ??= openImap(access.imap));
  const run = async <T>(work: (imap: ImapFlow) => Promise<T>): Promise<T> => {
    try {
      return await work(await connection());
    } catch (error) {
      throw mailboxProblem(error, access.imap.host);
    }
  };

  const folders = () =>
    run(async (imap) => {
      const all = (await imap.list()).filter((folder) => !folder.flags.has("\\Noselect") && !folder.flags.has("\\NonExistent"));
      const sent = all.find((folder) => folder.specialUse === "\\Sent") ?? all.find((folder) => SENT_NAMES.test(folder.path));
      return all.map((folder): MailFolder => {
        const inbox = folder.path.toUpperCase() === "INBOX";
        return { id: folder.path, name: inbox ? "Inbox" : folder.path, kind: inbox ? "inbox" : folder === sent ? "sent" : null };
      });
    });

  /** After sending. A copy that could not be filed is no reason to send the message again. */
  async function fileCopy(raw: Buffer, messageId: string): Promise<void> {
    if (FILES_ITSELF.test(access.smtp.host)) return;
    try {
      const sent = (await folders()).find((folder) => folder.kind === "sent");
      if (!sent) return;
      await run(async (imap) => {
        // Some servers file it themselves, a moment later.
        await pause(1000);
        const there = await inFolder(imap, sent.id, () => imap.search({ header: { "message-id": messageId } }, { uid: true }));
        if (!there || !there.length) await imap.append(sent.id, raw, ["\\Seen"]);
      });
    } catch (error) {
      console.warn("[mailbox] no copy in the sent folder:", error instanceof Error ? error.message.slice(0, 200) : "");
    }
  }

  const client: MailClient = {
    folders,

    async *changes(folder, saved, since) {
      const imap = await run(async (opened) => opened);
      let lock;
      try {
        lock = await imap.getMailboxLock(folder.id);
        const box = imap.mailbox;
        if (!box) throw new MailboxError("busy", "The folder could not be opened.");
        const validity = String(box.uidValidity);
        // Numbers are only worth something while this value stays the same. After that the folder is read again.
        const before = (saved as Saved | null)?.validity === validity ? (saved as Saved).uid : 0;
        const found = box.exists ? await imap.search(before ? { uid: `${before + 1}:*` } : { since }, { uid: true }) : [];
        // "n:*" always gives the last message, even when its number is lower.
        const uids = (found || []).filter((uid) => uid > before).sort((a, b) => a - b);
        if (!uids.length) yield { heads: [], position: { validity, uid: before || Math.max(0, Number(box.uidNext) - 1) } };
        for (let at = 0; at < uids.length; at += BATCH) {
          const part = uids.slice(at, at + BATCH);
          const heads: MailHead[] = [];
          const query = { uid: true, envelope: true, flags: true, internalDate: true, headers: HEADERS };
          for (const message of await imap.fetchAll(part.join(","), query, { uid: true }))
            if (!message.flags?.has("\\Draft")) heads.push(headOf(message, validity, folder));
          yield { heads, position: { validity, uid: part.at(-1)! } };
        }
      } catch (error) {
        throw mailboxProblem(error, access.imap.host);
      } finally {
        lock?.release();
      }
    },

    raw: (outsideId) =>
      run(async (imap) => {
        const { validity, uid, folder } = readId(outsideId);
        const source = await inFolder(imap, folder, async () => {
          if (!imap.mailbox || String(imap.mailbox.uidValidity) !== validity) return null;
          const message = await imap.fetchOne(String(uid), { source: { maxLength: MOST_MAIL_BYTES } }, { uid: true });
          return message ? message.source : null;
        });
        if (!source) throw new MailboxError("gone", "This message is not in the mailbox any more.");
        return source;
      }),

    async send({ raw, envelope, messageId }) {
      await sendRaw(access.smtp, { raw, envelope, messageId });
      await fileCopy(raw, messageId);
    },
  };
  return { client, close: async () => void (open && (await open.then(closeImap, () => undefined))) };
}
