import type { Prisma } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { boxesFor, personRef, seenPeople, visibleMail, withAddress, type Viewer } from "@/lib/mailbox/access";
import { matching } from "@/lib/mailbox/read";
import type { FoundRecord } from "@/lib/search/types";

/** Where messages show up outside the mail page: on the timeline of a record, and in the search. */

export type MailEntry = {
  id: string;
  at: string;
  by: string;
  kind: "mail";
  /** The newest message this person may see. Opens the conversation. */
  messageId: string;
  subject: string;
  snippet: string;
  incoming: boolean;
  count: number;
};

/** One entry per conversation, at the time of its newest message. The caller has checked the rights to the record. */
export async function mailEntries(
  db: Tx,
  viewer: Viewer,
  subjects: readonly { recordType: string; recordId: string }[],
  until: Date | null,
  most: number,
): Promise<MailEntry[]> {
  const refs = subjects.map((subject) => personRef(subject.recordType, subject.recordId));
  const where: Prisma.MailMessageWhereInput = {
    AND: [{ people: { hasSome: refs } }, visibleMail(await boxesFor(db, viewer.access))],
  };
  const threads = await db.mailMessage.groupBy({
    by: ["mailboxId", "threadKey"],
    where,
    _max: { sentAt: true },
    _count: { _all: true },
    ...(until && { having: { sentAt: { _max: { lt: until } } } }),
    orderBy: [{ _max: { sentAt: "desc" } }, { threadKey: "desc" }],
    take: most,
  });
  if (!threads.length) return [];
  const newest = await db.mailMessage.findMany({
    where: {
      AND: [where, { OR: threads.map(({ mailboxId, threadKey, _max }) => ({ mailboxId, threadKey, sentAt: _max.sentAt! })) }],
    },
    orderBy: { id: "asc" },
    omit: { text: true, html: true },
  });
  return threads.flatMap(({ mailboxId, threadKey, _count }): MailEntry[] => {
    const message = newest.find((one) => one.mailboxId === mailboxId && one.threadKey === threadKey);
    if (!message) return [];
    const { id, subject, snippet, incoming } = message;
    const by = message.fromName || message.fromAddress;
    return [
      {
        kind: "mail",
        id,
        messageId: id,
        at: message.sentAt.toISOString(),
        ...{ by, subject, snippet, incoming },
        count: _count._all,
      },
    ];
  });
}

/** Messages that hold the words, newest first, one per conversation. */
export async function searchMail(db: Tx, viewer: Viewer, query: string, most: number): Promise<FoundRecord[]> {
  const boxes = await boxesFor(db, viewer.access);
  if (!boxes.mine.length && !boxes.others.length) return [];
  const found = await db.mailMessage.findMany({
    where: { AND: [matching(query), visibleMail(boxes)] },
    orderBy: { sentAt: "desc" },
    // Some fall away below, because the person may not see the record they are linked to.
    take: most * 10,
    omit: { text: true, html: true },
  });
  const seen = await seenPeople(db, viewer.access, [...new Set(found.flatMap((message) => message.people))]);
  const mine = new Set(boxes.mine.map((box) => box.id));
  const allowed = found.filter((message) => mine.has(message.mailboxId) || message.people.some((ref) => seen.has(ref)));
  const threads = new Map(allowed.toReversed().map((message) => [`${message.mailboxId}\n${message.threadKey}`, message]));
  return [...threads.values()]
    .sort((a, b) => +b.sentAt - +a.sentAt)
    .slice(0, most)
    .map((message) => ({
      ...{ type: "mail", id: message.id, label: message.subject || message.snippet.slice(0, 60), group: "mail" as const },
      ...{ detail: message.fromName || message.fromAddress, href: `/mail?message=${message.id}` },
    }));
}

/** Takes everything away that was written with or about people who asked to be forgotten. Returns the drafts, whose files go too. */
export async function eraseMail(db: Tx, refs: string[], addresses: string[]): Promise<string[]> {
  await db.mailMessage.deleteMany({ where: { OR: [{ people: { hasSome: refs } }, withAddress(addresses)] } });
  const drafts = await db.mailDraft.findMany({
    where: {
      OR: [
        ...[{ toAddresses: { hasSome: addresses } }, { ccAddresses: { hasSome: addresses } }],
        ...refs.map((ref) => ({ recordType: ref.split(":")[0], recordId: ref.slice(ref.indexOf(":") + 1) })),
      ],
    },
    select: { id: true },
  });
  const ids = drafts.map((draft) => draft.id);
  await db.mailDraft.deleteMany({ where: { id: { in: ids } } });
  return ids;
}
