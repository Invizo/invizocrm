import { caller, type Access, type Deps } from "@/lib/calendar/outside/providers";
import { MailError } from "@/lib/mail/types";
import { MOST_ANSWER_BYTES, OVERLAP, sendingProblem } from "@/lib/mailbox/by-google";
import { isAutomatic, lower, messageIds, plain, type MailClient, type MailFolder, type MailHead } from "@/lib/mailbox/client";

/** Microsoft 365 and Outlook.com through Microsoft Graph. */

type Person = { emailAddress?: { name?: string; address?: string } };
type Message = {
  id: string;
  internetMessageId?: string;
  conversationId?: string;
  subject?: string;
  from?: Person;
  replyTo?: Person[];
  toRecipients?: Person[];
  ccRecipients?: Person[];
  receivedDateTime: string;
  sentDateTime?: string;
  isRead?: boolean;
  isDraft?: boolean;
  internetMessageHeaders?: { name: string; value: string }[];
};
type Page<T> = { value: T[]; "@odata.nextLink"?: string };

const FIELDS = [
  ...["id", "internetMessageId", "conversationId", "subject", "from", "replyTo", "toRecipients", "ccRecipients"],
  ...["receivedDateTime", "sentDateTime", "isRead", "isDraft", "internetMessageHeaders"],
].join(",");
/** The service takes finished messages up to 4 MB, counted after they were made a third longer for the way. */
const MOST_BYTES = 3_000_000;
/** Ids that stay when somebody moves a message to another folder. */
const headers = { prefer: 'IdType="ImmutableId"' };

const listOf = (people: Person[] = []) =>
  people
    .map((person) => lower(person.emailAddress?.address))
    .filter(Boolean)
    .slice(0, 200);

function headOf(message: Message, folder: MailFolder): MailHead {
  const lines = new Map((message.internetMessageHeaders ?? []).map(({ name, value }) => [name.toLowerCase(), value]));
  const references = messageIds(lines.get("references"));
  const from = message.from?.emailAddress;
  return {
    outsideId: message.id,
    messageId: messageIds(message.internetMessageId)[0] ?? null,
    threadKey: message.conversationId ? plain(message.conversationId, 200) : null,
    references: references.length ? references : messageIds(lines.get("in-reply-to")),
    from: { name: plain(from?.name ?? "", 200) || null, address: lower(from?.address) },
    replyTo: listOf(message.replyTo)[0] ?? null,
    ...{ to: listOf(message.toRecipients), cc: listOf(message.ccRecipients), subject: plain(message.subject ?? "", 500) },
    sentAt: new Date(folder.kind === "sent" ? (message.sentDateTime ?? message.receivedDateTime) : message.receivedDateTime),
    seen: message.isRead ?? true,
    sent: folder.kind === "sent",
    automatic: isAutomatic(lines),
  };
}

export function microsoftClient(access: Access, deps: Deps): MailClient {
  const call = caller("https://graph.microsoft.com/v1.0", access, deps, MOST_ANSWER_BYTES);
  return {
    async folders() {
      const well = (["inbox", "sentitems"] as const).map((id) => call<{ id: string }>(`/me/mailFolders/${id}?$select=id`));
      const [inbox, sent] = await Promise.all(well);
      const found: MailFolder[] = [
        { id: "inbox", name: "Inbox", kind: "inbox" },
        { id: "sentitems", name: "Sent", kind: "sent" },
      ];
      let next: string | undefined = "/me/mailFolders?$select=id,displayName&$top=100";
      for (let pages = 0; next && pages < 5; pages += 1) {
        const page: Page<{ id: string; displayName: string }> = await call(next);
        for (const { id, displayName } of page.value)
          if (id !== inbox.id && id !== sent.id) found.push({ id, name: displayName, kind: null });
        next = page["@odata.nextLink"];
      }
      return found;
    },

    async *changes(folder, saved, since, known) {
      const from = new Date(Math.max(+since, saved ? Number((saved as { at: number }).at) - OVERLAP : 0));
      const query = new URLSearchParams({
        $filter: `receivedDateTime ge ${from.toISOString()}`,
        $orderby: "receivedDateTime asc",
        ...{ $select: FIELDS, $top: "100" },
      });
      let last = saved ? Number((saved as { at: number }).at) : +from;
      let next: string | undefined = `/me/mailFolders/${encodeURIComponent(folder.id)}/messages?${query}`;
      while (next) {
        const page: Page<Message> = await call(next, { headers });
        const here = await known(page.value.map((message) => message.id));
        const heads = page.value.filter((message) => !message.isDraft && !here.has(message.id)).map((one) => headOf(one, folder));
        // The oldest come first, so everything up to here is done.
        for (const message of page.value) last = Math.max(last, Date.parse(message.receivedDateTime));
        yield { heads, position: { at: last } };
        next = page["@odata.nextLink"];
      }
    },

    raw: (outsideId) => call<Buffer>(`/me/messages/${encodeURIComponent(outsideId)}/$value`, { headers, bytes: true }),

    async send({ raw }) {
      if (raw.length > MOST_BYTES)
        throw new MailError("message", "Microsoft takes emails up to 3 MB this way. Send fewer or smaller files.");
      try {
        await call("/me/sendMail", {
          ...{ method: "POST", raw: raw.toString("base64"), headers: { "content-type": "text/plain" } },
        });
      } catch (error) {
        throw sendingProblem(error, "Microsoft");
      }
    },
  };
}
