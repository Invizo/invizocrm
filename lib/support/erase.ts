import { Prisma } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { toInternational } from "@/lib/records/values";
import { filesOf } from "@/lib/support/attachments";

export const ERASED_SUBJECT = "Erased conversation";

type Person = { contactIds: string[]; leadIds: string[]; emails: string[]; phones: string[]; country: string; before?: Date };
type WithPhone = { id: string; phone: string };

/** Visitors type a number in any form, so the digits narrow it down and the international form decides. */
async function byPhone(db: Tx, table: "SupportTicket" | "SupportVisitor", { phones, country }: Person): Promise<string[]> {
  const column = Prisma.raw(table === "SupportTicket" ? `"requesterPhone"` : `"phone"`);
  const ids: string[] = [];
  for (const phone of phones) {
    const rows = await db.$queryRaw<WithPhone[]>`
      SELECT "id", ${column} AS "phone" FROM ${Prisma.raw(`"${table}"`)}
      WHERE regexp_replace(${column}, '[^0-9]', '', 'g') LIKE ${`%${phone.replace(/\D/g, "").slice(-6)}`}`;
    ids.push(...rows.filter((row) => toInternational(row.phone, country) === phone).map((row) => row.id));
  }
  return ids;
}

/**
 * Empties every conversation of a person: linked to them, under one of their addresses, or from the same visitor.
 * The row stays with its number and dates, so the figures of the team stay right.
 */
export async function eraseConversations(db: Tx, person: Person): Promise<string[]> {
  const { contactIds, leadIds, emails, before } = person;
  const quiet = before && { lastActivityAt: { lt: before } };
  const same = (field: string) => emails.map((email) => ({ [field]: { equals: email, mode: "insensitive" as const } }));
  const visitors = await db.supportVisitor.findMany({
    where: { OR: [...same("email"), { id: { in: await byPhone(db, "SupportVisitor", person) } }] },
    select: { id: true },
  });
  const direct = await db.supportTicket.findMany({
    where: {
      ...quiet,
      OR: [
        { contactId: { in: contactIds } },
        { leadId: { in: leadIds } },
        { visitorId: { in: visitors.map((visitor) => visitor.id) } },
        { id: { in: await byPhone(db, "SupportTicket", person) } },
        ...same("requesterEmail"),
      ],
    },
    select: { id: true, websiteId: true, visitorKey: true },
  });
  const keys = direct.filter((ticket) => ticket.visitorKey).map(({ websiteId, visitorKey }) => ({ websiteId, visitorKey }));
  const tickets = await db.supportTicket.findMany({
    where: { ...quiet, OR: [{ id: { in: direct.map((ticket) => ticket.id) } }, ...keys] },
    select: { id: true, websiteId: true, visitorKey: true, visitorId: true },
  });
  const pictures = await emptyTickets(db, tickets, Boolean(before));
  await db.supportIdentity.deleteMany({ where: { OR: same("email") } });
  const seen = visitors.map((visitor) => visitor.id);
  await db.supportVisitor.deleteMany({ where: { id: { in: before ? await withoutConversation(db, seen) : seen } } });
  return pictures;
}

export type EmptyTicket = { id: string; websiteId: number; visitorKey: string | null; visitorId: string | null };

async function withoutConversation(db: Tx, visitorIds: string[], ticketIds: string[] = []): Promise<string[]> {
  const where = { visitorId: { in: visitorIds }, id: { notIn: ticketIds } };
  const busy = await db.supportTicket.findMany({ where, select: { visitorId: true } });
  return visitorIds.filter((id) => !busy.some((ticket) => ticket.visitorId === id));
}

/**
 * Removes what was said and who said it. With `keepOthers` a visitor who also has other conversations stays known in
 * those. Returns the keys of the pictures to delete from storage after the transaction.
 */
export async function emptyTickets(db: Tx, tickets: EmptyTicket[], keepOthers: boolean): Promise<string[]> {
  const ticketId = { in: tickets.map((ticket) => ticket.id) };
  const messages = await db.supportMessage.findMany({ where: { ticketId }, select: { attachments: true } });
  const turns = await db.botTurn.findMany({ where: { ticketId }, select: { question: true } });

  await db.supportMessage.deleteMany({ where: { ticketId } });
  await db.supportMention.deleteMany({ where: { ticketId } });
  await db.supportRating.deleteMany({ where: { ticketId } });
  await db.supportFlowRun.deleteMany({ where: { ticketId } });
  await db.supportTyping.deleteMany({ where: { ticketId } });
  await db.botCheck.deleteMany({ where: { ticketId } });
  await db.botReview.deleteMany({ where: { ticketId } });
  await db.botTurn.deleteMany({ where: { ticketId } });
  await db.botActionRun.deleteMany({ where: { ticketId } });
  await db.botUnanswered.deleteMany({ where: { sample: { in: turns.map((turn) => turn.question) } } });
  for (const { id } of tickets) {
    await db.$executeRaw`DELETE FROM "SupportEventDelivery" WHERE strpos("payload"::text, ${id}) > 0`;
    await db.$executeRaw`DELETE FROM "FailedJob" WHERE strpos("data"::text, ${id}) > 0`;
  }
  await db.supportTicket.updateMany({
    where: { id: ticketId },
    data: {
      ...{ requesterName: null, requesterEmail: null, requesterPhone: null, visitorKey: null, page: null },
      ...{ subject: ERASED_SUBJECT, translatedSubject: null, summary: Prisma.DbNull, tags: [] },
    },
  });
  for (const { websiteId, visitorKey } of tickets)
    if (visitorKey && !(keepOthers && (await db.supportTicket.count({ where: { websiteId, visitorKey } }))))
      await db.supportIdentity.deleteMany({ where: { websiteId, userKey: visitorKey } });
  const visitorIds = tickets.flatMap((ticket) => ticket.visitorId ?? []);
  const gone = keepOthers
    ? await withoutConversation(
        db,
        visitorIds,
        tickets.map((ticket) => ticket.id),
      )
    : visitorIds;
  await db.supportVisitor.deleteMany({ where: { id: { in: gone } } });
  return messages.flatMap((message) => filesOf(message.attachments).map((file) => file.key));
}
