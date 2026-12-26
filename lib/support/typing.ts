import { workspaceDb } from "@/lib/db";
import { canHandle, type SupportPermissions } from "@/lib/support/permissions";
import { websitesBeingWritten } from "@/lib/support/early-typing";
import { publishChange, ticketChannel } from "@/lib/support/live";
import { scopeWhere, type InboxScope } from "@/lib/support/tenant";

export type TypingSide = "visitor" | "agent";

/** Clients repeat the signal every few seconds while writing; silence for this long means they stopped. */
export const TYPING_TTL_MS = 6000;

export async function setTyping(workspaceId: string, ticketId: string, side: TypingSide, on: boolean, now = new Date()) {
  if (!on) {
    await workspaceDb(workspaceId).supportTyping.deleteMany({ where: { ticketId, side } });
  } else {
    await workspaceDb(workspaceId).supportTyping.upsert({
      where: { ticketId_side: { ticketId, side } },
      create: { workspaceId, ticketId, side, at: now },
      update: { at: now },
    });
  }
  // Whoever has this conversation open fetches the dots now instead of at the next poll.
  publishChange(ticketChannel(ticketId));
}

export async function isTyping(workspaceId: string, ticketId: string, side: TypingSide, now = new Date()) {
  const row = await workspaceDb(workspaceId).supportTyping.findUnique({
    where: { ticketId_side: { ticketId, side } },
    select: { at: true },
  });
  return Boolean(row && now.getTime() - row.at.getTime() < TYPING_TTL_MS);
}

/** A chat that is open anywhere asks for replies every few seconds; background tabs ask less often. */
export const PRESENT_TTL_MS = 90_000;
const PRESENT_EVERY_MS = 15_000;

/** Notes that the visitor's chat is open, writing at most every few polls. Kept beside the typing rows, under its own side. */
export async function markPresent(workspaceId: string, ticketId: string, now = new Date()) {
  const where = { ticketId_side: { ticketId, side: "present" } };
  const row = await workspaceDb(workspaceId).supportTyping.findUnique({ where, select: { at: true } });
  if (row && now.getTime() - row.at.getTime() < PRESENT_EVERY_MS) return;
  const db = workspaceDb(workspaceId);
  await db.supportTyping.upsert({ where, create: { workspaceId, ticketId, side: "present", at: now }, update: { at: now } });
  // They read the replies in the chat now, so no email is due, and a later absence gets its own.
  await db.supportTicket.updateMany({
    where: { id: ticketId, awayEmailAt: { not: null } },
    data: { awayEmailAt: null, awayEmailState: null },
  });
}

export async function visitorPresent(workspaceId: string, ticketId: string, now = new Date()) {
  const row = await workspaceDb(workspaceId).supportTyping.findUnique({
    where: { ticketId_side: { ticketId, side: "present" } },
    select: { at: true },
  });
  return Boolean(row && now.getTime() - row.at.getTime() < PRESENT_TTL_MS);
}

const STATUSES = ["OPEN", "PENDING", "SOLVED"] as const;

const COLLEAGUE = "person:";

/** Notes that this member is writing a reply, for the others who have the conversation open. */
export async function markColleagueTyping(workspaceId: string, ticketId: string, userId: string, now = new Date()) {
  const side = `${COLLEAGUE}${userId}`;
  await workspaceDb(workspaceId).supportTyping.upsert({
    where: { ticketId_side: { ticketId, side } },
    create: { workspaceId, ticketId, side, at: now },
    update: { at: now },
  });
}

/** The name of someone else on the team who is writing in this conversation right now. */
async function colleagueTyping(workspaceId: string, ticketId: string, userId: string, now: Date) {
  const db = workspaceDb(workspaceId);
  const row = await db.supportTyping.findFirst({
    where: {
      ticketId,
      side: { startsWith: COLLEAGUE, not: `${COLLEAGUE}${userId}` },
      at: { gt: new Date(now.getTime() - TYPING_TTL_MS) },
    },
    orderBy: { at: "desc" },
    select: { side: true },
  });
  const member = row
    ? await db.membership.findFirst({
        where: { workspaceId, userId: row.side.slice(COLLEAGUE.length) },
        select: { user: { select: { name: true } } },
      })
    : null;
  return member?.user.name ?? null;
}

type Asker = { workspaceId: string; userId: string; permissions: SupportPermissions };
/** The open conversation, when this member may work on it: who writes in it is not told to anyone else. */
export async function openTicket(asker: Asker, asked: string | null): Promise<string | null> {
  if (!asked) return null;
  const ticket = await workspaceDb(asker.workspaceId).supportTicket.findFirst({
    where: { id: asked.slice(0, 60), workspaceId: asker.workspaceId },
    select: { id: true, assigneeId: true, tags: true },
  });
  return ticket && canHandle(asker.permissions, asker.userId, ticket) ? ticket.id : null;
}

/** What an open inbox asks every few seconds: a stamp that changes when any conversation does, who is writing in the open one, and where a first message is being written. */
export async function inboxPulse(scope: InboxScope, ticketId: string | null, userId: string | null = null, now = new Date()) {
  const db = workspaceDb(scope.workspaceId);
  const [latest, open, writing] = await Promise.all([
    // One lookup per status keeps each on the status and activity index.
    Promise.all(
      STATUSES.map((status) =>
        db.supportTicket.findFirst({
          where: { ...scopeWhere(scope), status },
          orderBy: { lastActivityAt: "desc" },
          select: { id: true, lastActivityAt: true },
        }),
      ),
    ),
    // The open conversation may sit outside the website filter, so it is matched on the workspace alone.
    ticketId
      ? db.supportTicket.findFirst({ where: { id: ticketId, workspaceId: scope.workspaceId }, select: { updatedAt: true } })
      : null,
    websitesBeingWritten(scope, now),
  ]);
  const stamp = [...latest.map((t) => (t ? `${t.id}:${t.lastActivityAt.getTime()}` : "")), open?.updatedAt.getTime() ?? ""].join(
    "|",
  );
  const [typing, colleague] =
    open && ticketId
      ? await Promise.all([
          isTyping(scope.workspaceId, ticketId, "visitor", now),
          userId ? colleagueTyping(scope.workspaceId, ticketId, userId, now) : null,
        ])
      : [false, null];
  return { stamp, typing, colleague, writing };
}
