import { simpleParser } from "mailparser";
import { caller, OutsideCalendarError, type Access, type Deps } from "@/lib/calendar/outside/providers";
import { MailError } from "@/lib/mail/types";
import { isAutomatic, lower, messageIds, plain, type MailClient, type MailFolder, type MailHead } from "@/lib/mailbox/client";

/** Gmail and Google Workspace. Asks for reading and sending only, so nothing in the mailbox can be changed from here. */

export const MOST_ANSWER_BYTES = 40 * 1024 * 1024;
const AT_ONCE = 8;
/** Messages are looked for again this far back, because the list is sorted by a date and not by when they arrived. */
export const OVERLAP = 86_400_000;
/** Above this the message goes to the address for uploads. */
const SMALL = 3_000_000;

type Label = { id: string; name: string; type?: string };
type Listed = { messages?: { id: string }[]; nextPageToken?: string };
type Message = {
  id: string;
  threadId: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: { headers?: { name: string; value: string }[] };
  raw?: string;
};
const WANTED = [
  ...["From", "Reply-To", "To", "Cc", "Subject", "Date", "Message-ID", "References", "In-Reply-To"],
  ...["Auto-Submitted", "Precedence", "List-Id", "List-Unsubscribe", "X-Autoreply"],
];

async function headOf(message: Message): Promise<MailHead | null> {
  const labels = message.labelIds ?? [];
  if (labels.some((label) => ["DRAFT", "SPAM", "TRASH", "CHAT"].includes(label))) return null;
  const headers = new Map((message.payload?.headers ?? []).map(({ name, value }) => [name.toLowerCase(), value]));
  const line = (name: string) => `${name}: ${(headers.get(name) ?? "").replace(/[\r\n]+/g, " ")}\r\n`;
  const read = await simpleParser(`${["from", "reply-to", "to", "cc", "subject"].map(line).join("")}\r\n`);
  const all = (field: typeof read.to) =>
    [field ?? []]
      .flat()
      .flatMap((group) => group.value.flatMap((entry) => entry.group ?? [entry]))
      .map((entry) => lower(entry.address))
      .filter(Boolean)
      .slice(0, 200);
  const from = read.from?.value[0];
  const references = messageIds(headers.get("references"));
  return {
    outsideId: message.id,
    messageId: messageIds(headers.get("message-id"))[0] ?? null,
    threadKey: message.threadId,
    references: references.length ? references : messageIds(headers.get("in-reply-to")),
    from: { name: plain(from?.name ?? "", 200) || null, address: lower(from?.address) },
    replyTo: lower(read.replyTo?.value[0]?.address) || null,
    ...{ to: all(read.to), cc: all(read.cc), subject: plain(read.subject ?? "", 500) },
    sentAt: new Date(Number(message.internalDate) || Date.now()),
    seen: !labels.includes("UNREAD"),
    sent: labels.includes("SENT"),
    automatic: isAutomatic(headers),
  };
}

export function googleClient(access: Access, deps: Deps): MailClient {
  const call = caller("https://gmail.googleapis.com/gmail/v1/users/me", access, deps, MOST_ANSWER_BYTES);
  return {
    async folders() {
      const { labels = [] } = await call<{ labels?: Label[] }>("/labels");
      return labels.flatMap((label): MailFolder[] => {
        if (label.id === "INBOX") return [{ id: label.id, name: "Inbox", kind: "inbox" }];
        if (label.id === "SENT") return [{ id: label.id, name: "Sent", kind: "sent" }];
        return label.type === "user" ? [{ id: label.id, name: label.name, kind: null }] : [];
      });
    },

    async *changes(folder, saved, since, known) {
      const startedAt = Date.now();
      const from = Math.max(+since, saved ? Number((saved as { at: number }).at) - OVERLAP : 0);
      const query = new URLSearchParams({ labelIds: folder.id, maxResults: "200", q: `after:${Math.floor(from / 1000)}` });
      for (let token: string | undefined, first = true; first || token; first = false) {
        if (token) query.set("pageToken", token);
        const page = await call<Listed>(`/messages?${query}`);
        const ids = (page.messages ?? []).map((message) => message.id);
        const here = await known(ids);
        const fresh = ids.filter((id) => !here.has(id));
        const heads: MailHead[] = [];
        const fields = new URLSearchParams([["format", "metadata"], ...WANTED.map((name) => ["metadataHeaders", name])]);
        for (let at = 0; at < fresh.length; at += AT_ONCE) {
          const read = fresh.slice(at, at + AT_ONCE).map(async (id) => {
            try {
              return await headOf(await call<Message>(`/messages/${encodeURIComponent(id)}?${fields}`));
            } catch (error) {
              // Deleted between the list and now.
              if (error instanceof OutsideCalendarError && error.kind === "gone") return null;
              throw error;
            }
          });
          for (const head of await Promise.all(read)) if (head) heads.push(head);
        }
        token = page.nextPageToken;
        // The newest come first, so the position moves on only after the last page.
        yield { heads, position: token ? null : { at: startedAt } };
      }
    },

    async raw(outsideId) {
      const { raw = "" } = await call<Message>(`/messages/${encodeURIComponent(outsideId)}?format=raw`);
      return Buffer.from(raw, "base64url");
    },

    async send({ raw, threadKey }) {
      try {
        if (raw.length > SMALL)
          await call("https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media", {
            ...{ method: "POST", raw: new Uint8Array(raw), headers: { "content-type": "message/rfc822" } },
          });
        else
          await call("/messages/send", {
            method: "POST",
            body: { raw: raw.toString("base64url"), ...(threadKey && { threadId: threadKey }) },
          });
      } catch (error) {
        throw sendingProblem(error, "Google");
      }
    },
  };
}

export function sendingProblem(error: unknown, name: string): MailError {
  if (error instanceof MailError) return error;
  if (error instanceof OutsideCalendarError) {
    if (error.kind === "access") return new MailError("key", `${name} does not accept the connection any more.`);
    if (error.kind !== "down") return new MailError("message", `${name} refused this email. ${error.message}`);
    // An answer that says "not now" means nothing was sent. No answer at all may mean anything.
    if (/answered (?:403|429|503)/.test(error.message) || /sign-in/.test(error.message))
      return new MailError("busy", `${name} asks to try again later.`);
  }
  return new MailError("unknown", `${name} did not answer after the email was handed over.`);
}
