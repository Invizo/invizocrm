import type { Mailbox, MailMessage, Prisma } from "@prisma/client";
import type { CrmContext } from "@/lib/access/context";
import { may, type Access } from "@/lib/access/permissions";
import type { Tx } from "@/lib/db";
import { factsOf, type Row } from "@/lib/records/engine";

/**
 * Who sees which message. Every way to a message asks here: the mail page, the timeline, the search and the files.
 *
 * - The owner of a mailbox, or the members of a shared one, see everything in it.
 * - Colleagues see messages that are linked to a record whose activity they may see, unless the owner keeps the
 *   mailbox, the message or an address in it to themself.
 * - Admins have no special right.
 */

export type Viewer = Pick<CrmContext, "workspaceId" | "access">;

export const readsMailbox = (box: Pick<Mailbox, "ownerId" | "memberIds">, access: Access): boolean =>
  box.ownerId ? box.ownerId === access.userId : box.memberIds.includes(access.userId);

export type Boxes = { mine: Mailbox[]; others: Mailbox[] };

/** The mailboxes a person reads, and those of others that show linked messages to them. */
export async function boxesFor(db: Pick<Tx, "mailbox">, access: Access): Promise<Boxes> {
  const all = await db.mailbox.findMany({ orderBy: { createdAt: "asc" } });
  const mine = all.filter((box) => readsMailbox(box, access));
  const others = all.filter((box) => {
    if (mine.includes(box)) return false;
    if (box.visibility === "team") return box.ownerId !== null && access.teamUserIds.includes(box.ownerId);
    return box.visibility === "record";
  });
  return { mine, others };
}

const names = (addresses: string[]): Prisma.MailMessageWhereInput => ({
  OR: [{ fromAddress: { in: addresses } }, { toAddresses: { hasSome: addresses } }, { ccAddresses: { hasSome: addresses } }],
});
export { names as withAddress };

/**
 * Messages of these mailboxes a person may see, as far as the mailbox decides it. For messages of `others` the caller
 * must also check that the person may see the activity of a linked record.
 */
export function visibleMail({ mine, others }: Boxes): Prisma.MailMessageWhereInput {
  return {
    OR: [
      { mailboxId: { in: mine.map((box) => box.id) } },
      ...others.map((box): Prisma.MailMessageWhereInput => ({
        ...{ mailboxId: box.id, isPrivate: false, people: { isEmpty: false } },
        ...(box.privateAddresses.length > 0 && { NOT: names(box.privateAddresses) }),
      })),
    ],
  };
}

export type LinkedType = "lead" | "contact" | "company";
export const personRef = (type: string, id: string) => `${type}:${id}`;
export type LinkedPerson = { type: LinkedType; id: string; name: string };

/** The linked records whose activity a person may see, by their reference. */
export async function seenPeople(db: Tx, access: Access, refs: readonly string[]): Promise<Map<string, LinkedPerson>> {
  const idsOf = (type: LinkedType) => [
    ...new Set(refs.filter((ref) => ref.startsWith(`${type}:`)).map((ref) => ref.slice(type.length + 1))),
  ];
  const [leads, contacts, companies] = await Promise.all([
    db.lead.findMany({ where: { id: { in: idsOf("lead") } } }),
    db.contact.findMany({ where: { OR: [{ id: { in: idsOf("contact") } }, { mergedIds: { hasSome: idsOf("contact") } }] } }),
    db.company.findMany({ where: { id: { in: idsOf("company") } } }),
  ]);
  const seen = new Map<string, LinkedPerson>();
  const add = (type: LinkedType, row: { id: string; name: string }, ids: string[]) => {
    if (!may(access, type, "stream", factsOf(row as unknown as Row))) return;
    for (const id of ids) seen.set(personRef(type, id), { type, id: row.id, name: row.name });
  };
  for (const lead of leads) add("lead", lead, [lead.id]);
  for (const contact of contacts) add("contact", contact, [contact.id, ...contact.mergedIds]);
  for (const company of companies) add("company", company, [company.id]);
  return seen;
}

/** One message, or null when it does not exist or this person may not see it. */
export async function visibleMessage(
  db: Tx,
  viewer: Viewer,
  id: string,
): Promise<{ message: MailMessage; box: Mailbox; reads: boolean } | null> {
  const boxes = await boxesFor(db, viewer.access);
  const message = await db.mailMessage.findFirst({ where: { AND: [{ id }, visibleMail(boxes)] } });
  if (!message) return null;
  const box = boxes.mine.find((one) => one.id === message.mailboxId);
  if (box) return { message, box, reads: true };
  if (!(await seenPeople(db, viewer.access, message.people)).size) return null;
  return { message, box: boxes.others.find((one) => one.id === message.mailboxId)!, reads: false };
}
