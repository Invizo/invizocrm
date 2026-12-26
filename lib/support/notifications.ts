import { teamText } from "@/lib/support/languages";
import { HELD_BY_FLOW } from "@/lib/support-flows/record";
import { levelOfMember, type SupportLevel } from "@/lib/support/permissions";
import { workspaceDb } from "@/lib/db";
import { supportRules } from "@/lib/support/effective-settings";
import { websiteCodes } from "@/lib/support/website-codes";
import { formatReference } from "@/lib/support/reference";
import { visitorName } from "@/lib/support/format";
import { firstReplyStatus } from "@/lib/support/targets";

export type NotificationKind = "NEW" | "REPLY" | "ASSIGNED" | "ESCALATED" | "UNASSIGNED" | "PROPERTY" | "BREACHING" | "UNSNOOZED";

export type SupportNotification = {
  /** Stable per ticket and event, so tabs and polls recognise the same alert. */
  id: string;
  kind: NotificationKind;
  ticketId: string;
  websiteId: number;
  websiteName: string;
  number: number;
  reference: string;
  subject: string;
  sender: string;
  snippet: string;
  at: string;
};

export type NotificationFeed = { unread: number; entries: SupportNotification[] };

const PRIORITY: Record<NotificationKind, number> = {
  ASSIGNED: 4,
  ESCALATED: 3,
  UNASSIGNED: 3,
  BREACHING: 2,
  UNSNOOZED: 2,
  PROPERTY: 1,
  REPLY: 1,
  NEW: 1,
};
const STORED: readonly string[] = ["ASSIGNED", "ESCALATED", "UNASSIGNED", "PROPERTY", "UNSNOOZED", "BREACHING"];
const FEED_LIMIT = 20;
/** The first message lands a moment after the ticket row; anything later is a reply. */
const NEW_WINDOW_MS = 5000;
const BREACH_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Visitor messages the member has not read, across every website of the workspace. A conversation nobody holds yet
 * is left out when the member is responsible for other websites and not for this one; assigned ones always count.
 */
async function unreadVisitorTickets(userId: string, workspaceId: string) {
  const db = workspaceDb(workspaceId);
  return db.$queryRaw<{ id: string }[]>`
    SELECT t."id" FROM "SupportTicket" t
    LEFT JOIN "SupportReadState" r ON r."ticketId" = t."id" AND r."userId" = ${userId}
    WHERE t."workspaceId" = ${workspaceId}
      AND t."lastMessageAuthor" = 'VISITOR' AND t."status" IN ('OPEN', 'PENDING') AND t."isSpam" = false
      AND (r."readAt" IS NULL OR r."readAt" < t."lastActivityAt")
      AND (
        t."assigneeId" IS NOT NULL
        OR EXISTS (SELECT 1 FROM "SupportWebsiteMember" m WHERE m."websiteId" = t."websiteId" AND m."userId" = ${userId})
        OR NOT EXISTS (SELECT 1 FROM "SupportWebsiteMember" m JOIN "Website" a ON a."id" = m."websiteId" WHERE m."workspaceId" = ${workspaceId} AND m."userId" = ${userId} AND a."archivedAt" IS NULL)
      )
    ORDER BY t."lastActivityAt" DESC
    LIMIT 200`;
}

/** Records one BREACHING notice per ticket the first time it nears or passes its first-reply target. */
export async function recordBreaching(userId: string, workspaceId: string, now = new Date()) {
  const db = workspaceDb(workspaceId);
  const tickets = await db.supportTicket.findMany({
    where: {
      workspaceId,
      status: "OPEN",
      isSpam: false,
      firstResponseAt: null,
      NOT: HELD_BY_FLOW,
      createdAt: { gte: new Date(now.getTime() - BREACH_LOOKBACK_MS) },
      OR: [{ assigneeId: null }, { assigneeId: userId }],
    },
    select: { id: true, websiteId: true, createdAt: true, priority: true },
    take: 200,
  });
  if (!tickets.length) return;
  const rulesOf = await supportRules(
    workspaceId,
    tickets.map((t) => t.websiteId),
  );
  const due = tickets.filter((t) => {
    const { targets, hours } = rulesOf(t.websiteId);
    const state = firstReplyStatus({
      createdAt: t.createdAt,
      firstResponseAt: null,
      priority: t.priority,
      now,
      targets,
      hours,
    }).state;
    return state === "breaching" || state === "breached";
  });
  if (!due.length) return;
  const { count } = await db.supportNotificationState.createMany({
    data: due.map((t) => ({ workspaceId, websiteId: t.websiteId, ticketId: t.id, userId, kind: "BREACHING" })),
    skipDuplicates: true,
  });
  // Something new for this member: Slack hears about each conversation once, whoever's feed noticed it first.
  if (count) {
    const { emitSupportEvent } = await import("@/lib/support/events");
    for (const t of due)
      await emitSupportEvent({ workspaceId, websiteId: t.websiteId }, "conversation.first_reply_due", {
        ticketId: t.id,
        dedupeKey: `first_reply_due_${t.id}`,
      });
  }
}

/** One entry per ticket, highest-priority event first; the count is the number of such tickets. */
export async function loadNotificationFeed(userId: string, workspaceId: string, now = new Date()): Promise<NotificationFeed> {
  const db = workspaceDb(workspaceId);
  await recordBreaching(userId, workspaceId, now);
  const [visitor, states] = await Promise.all([
    unreadVisitorTickets(userId, workspaceId),
    db.supportNotificationState.findMany({
      where: { userId, workspaceId, readAt: null },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
  ]);
  const kinds = new Map<string, { kind: NotificationKind; at?: Date }>();
  const put = (ticketId: string, kind: NotificationKind, at?: Date) => {
    const current = kinds.get(ticketId);
    if (!current || PRIORITY[kind] > PRIORITY[current.kind]) kinds.set(ticketId, { kind, at });
  };
  for (const c of visitor) put(c.id, "REPLY");
  for (const s of states) if (STORED.includes(s.kind)) put(s.ticketId, s.kind as NotificationKind, s.createdAt);
  const ids = [...kinds.keys()];
  if (!ids.length) return { unread: 0, entries: [] };

  const tickets = await db.supportTicket.findMany({
    where: { id: { in: ids }, workspaceId, isSpam: false, status: { not: "SOLVED" } },
    select: {
      id: true,
      websiteId: true,
      number: true,
      subject: true,
      translatedSubject: true,
      requesterName: true,
      requesterEmail: true,
      requesterPhone: true,
      createdAt: true,
      lastActivityAt: true,
      website: { select: { name: true } },
    },
    orderBy: { lastActivityAt: "desc" },
  });
  const previews = await db.supportMessage.findMany({
    where: { ticketId: { in: tickets.map((t) => t.id) }, authorType: "VISITOR" },
    orderBy: { createdAt: "desc" },
    distinct: ["ticketId"],
    select: { ticketId: true, body: true, translation: true },
  });
  const preview = new Map(previews.map((m) => [m.ticketId, teamText(m.body, m.translation)]));
  const codes = await websiteCodes(workspaceId);
  const entries: SupportNotification[] = tickets.map((t) => {
    const hit = kinds.get(t.id)!;
    // A reply on a ticket nobody has opened yet is a new ticket.
    const kind: NotificationKind =
      hit.kind === "REPLY" && t.lastActivityAt.getTime() - t.createdAt.getTime() < NEW_WINDOW_MS ? "NEW" : hit.kind;
    const stamp = hit.at ?? t.lastActivityAt;
    return {
      id: `${t.id}:${kind}:${stamp.getTime()}`,
      kind,
      ticketId: t.id,
      websiteId: t.websiteId,
      websiteName: t.website.name,
      number: t.number,
      reference: formatReference(codes.get(t.websiteId), t.number),
      subject: t.translatedSubject ?? t.subject,
      sender: visitorName(t),
      snippet: (preview.get(t.id) ?? "").replace(/\s+/g, " ").slice(0, 120),
      at: stamp.toISOString(),
    };
  });
  entries.sort((a, b) => b.at.localeCompare(a.at));
  return { unread: entries.length, entries: entries.slice(0, FEED_LIMIT) };
}

/** Opening a ticket clears its assignment and breaching notices; replies clear through the read state. */
export async function markTicketNotificationsRead(workspaceId: string, userId: string, ticketId: string) {
  await workspaceDb(workspaceId).supportNotificationState.updateMany({
    where: { userId, ticketId, readAt: null },
    data: { readAt: new Date() },
  });
}

/** Tells the new assignee, unless they assigned it to themself. Re-assigning re-opens an earlier notice. */
export async function notifyAssigned(input: {
  workspaceId: string;
  websiteId: number;
  ticketId: string;
  assigneeId: string | null;
  byUserId: string | null;
}) {
  const db = workspaceDb(input.workspaceId);
  if (!input.assigneeId || input.assigneeId === input.byUserId) return;
  await db.supportNotificationState.upsert({
    where: { userId_ticketId_kind: { userId: input.assigneeId, ticketId: input.ticketId, kind: "ASSIGNED" } },
    create: {
      workspaceId: input.workspaceId,
      websiteId: input.websiteId,
      ticketId: input.ticketId,
      userId: input.assigneeId,
      kind: "ASSIGNED",
    },
    update: { readAt: null, createdAt: new Date() },
  });
}

/** An escalation nobody of that level was online to take: each of them is told it is waiting. Escalating again re-opens it. */
export async function notifyEscalated(input: {
  workspaceId: string;
  websiteId: number;
  ticketId: string;
  level: SupportLevel;
  byUserId: string;
}) {
  const db = workspaceDb(input.workspaceId);
  const members = await db.membership.findMany({
    where: { workspaceId: input.workspaceId, deactivatedAt: null },
    select: { userId: true, kind: true, supportLevel: true },
  });
  const waiting = members.filter((member) => member.userId !== input.byUserId && levelOfMember(member) === input.level);
  await tell(
    input,
    waiting.map((member) => member.userId),
    "ESCALATED",
  );
}

type About = { workspaceId: string; websiteId: number; ticketId: string };

/** One notice of a kind per person and conversation; the same thing happening again shows it again. */
async function tell(about: About, userIds: string[], kind: NotificationKind) {
  const db = workspaceDb(about.workspaceId);
  const { workspaceId, websiteId, ticketId } = about;
  await Promise.all(
    userIds.map((userId) =>
      db.supportNotificationState.upsert({
        where: { userId_ticketId_kind: { userId, ticketId, kind } },
        create: { workspaceId, websiteId, ticketId, userId, kind },
        update: { readAt: null, createdAt: new Date() },
      }),
    ),
  );
}

/** Everyone online is at their limit, so the conversation waits in the shared queue: the managers and admins are told. */
export async function notifyUnassigned(about: About) {
  const members = await workspaceDb(about.workspaceId).membership.findMany({
    where: { workspaceId: about.workspaceId, deactivatedAt: null, OR: [{ kind: "ADMIN" }, { supportLevel: "manager" }] },
    select: { userId: true },
  });
  await tell(
    about,
    members.map((member) => member.userId),
    "UNASSIGNED",
  );
}

/** A conversation about someone's property went to a colleague, or to the shared queue, because they were not available. */
export async function notifyPropertyAgent(input: About & { userId: string }) {
  await tell(input, [input.userId], "PROPERTY");
}

/** A snoozed conversation is back: tells its assignee, or whoever snoozed it when nobody holds it. Snoozing again re-opens the notice. */
export async function notifyUnsnoozed(input: {
  workspaceId: string;
  websiteId: number;
  ticketId: string;
  assigneeId: string | null;
  snoozedById: string | null;
}) {
  const db = workspaceDb(input.workspaceId);
  const userId = input.assigneeId ?? input.snoozedById;
  if (!userId) return;
  await db.supportNotificationState.upsert({
    where: { userId_ticketId_kind: { userId, ticketId: input.ticketId, kind: "UNSNOOZED" } },
    create: { workspaceId: input.workspaceId, websiteId: input.websiteId, ticketId: input.ticketId, userId, kind: "UNSNOOZED" },
    update: { readAt: null, createdAt: new Date() },
  });
}
