import { branchFilter } from "@/lib/workspace/branches";
import { signalContact } from "@/lib/automation/signals";
import { endRun } from "@/lib/support-flows/record";
import type { Prisma, SupportTicketChannel } from "@prisma/client";
import { workspaceDb, workspaceTx, systemDb } from "@/lib/db";
import { emitSupportEvent } from "@/lib/support/events";
import { workspaceChannel, publishChange, publishTicketChange } from "@/lib/support/live";
import { ESCALATED_TAG } from "@/lib/support/permissions";
import { parseReference } from "@/lib/support/reference";
import { requireTenant, scopeWhere, tenantWhere, type InboxScope, type Tenant } from "@/lib/support/tenant";
import {
  countsAsFirstResponse,
  normalizeTags,
  statusAfterMessage,
  type AuthorType,
  type TicketStatus,
} from "@/lib/support/ticket-rules";
import {
  INBOX_VIEWS,
  afterCursor,
  decodeCursor,
  encodeCursor,
  snoozeTimeError,
  viewWhere,
  type InboxView,
} from "@/lib/support/views";

export class TicketNotFoundError extends Error {
  constructor() {
    super("Ticket not found");
    this.name = "TicketNotFoundError";
  }
}

type Priority = "LOW" | "NORMAL" | "HIGH" | "URGENT";
type Channel = SupportTicketChannel;

export type NewTicket = {
  subject: string;
  channel?: Channel;
  visitorKey?: string | null;
  visitorId?: string | null;
  propertyId?: string | null;
  page?: string | null;
  requesterPhone?: string | null;
  requesterEmail?: string | null;
  requesterName?: string | null;
  priority?: Priority;
  tags?: string[];
  dueAt?: Date | null;
  /** The own number a WhatsApp or text conversation runs over. */
  channelNumberId?: string | null;
  contactId?: string | null;
  leadId?: string | null;
  /** When it was really written, for a message that arrives late. */
  at?: Date;
  firstMessage?: { authorType: AuthorType; body: string; attachments?: Prisma.InputJsonValue; outsideId?: string | null };
};

export async function createTicket(tenant: Tenant, input: NewTicket) {
  const ticket = await createTicketRow(tenant, input);
  publishChange(workspaceChannel(tenant.workspaceId));
  await emitSupportEvent(tenant, "conversation.created", { ticketId: ticket.id });
  return ticket;
}

function createTicketRow(tenant: Tenant, input: NewTicket) {
  return workspaceTx(tenant.workspaceId, async (tx) => {
    const counter = await tx.supportSettings.upsert({
      where: { websiteId: tenant.websiteId },
      create: { workspaceId: tenant.workspaceId, websiteId: tenant.websiteId, nextTicketNumber: 2 },
      update: { nextTicketNumber: { increment: 1 } },
      select: { nextTicketNumber: true },
    });
    const now = input.at ?? new Date();
    const visitor = input.visitorId
      ? await tx.supportVisitor.findFirst({ where: { id: input.visitorId }, select: { leadId: true } })
      : null;
    const lead = visitor?.leadId ? await tx.lead.findFirst({ where: { id: visitor.leadId, erasedAt: null } }) : null;
    const ticket = await tx.supportTicket.create({
      data: {
        ...tenantWhere(tenant),
        ...(lead && { leadId: lead.id, contactId: lead.contactId }),
        ...(input.contactId ? { contactId: input.contactId } : input.leadId ? { leadId: input.leadId } : {}),
        channelNumberId: input.channelNumberId ?? null,
        ...(input.at ? { createdAt: input.at } : {}),
        number: counter.nextTicketNumber - 1,
        subject: input.subject.trim().slice(0, 200) || "(no subject)",
        channel: input.channel ?? "CHAT",
        visitorKey: input.visitorKey ?? null,
        visitorId: input.visitorId ?? null,
        propertyId: input.propertyId ?? null,
        page: input.page ?? null,
        requesterPhone: input.requesterPhone ?? null,
        requesterEmail: input.requesterEmail ?? null,
        requesterName: input.requesterName ?? null,
        priority: input.priority ?? "NORMAL",
        tags: normalizeTags(input.tags ?? []),
        dueAt: input.dueAt ?? null,
        lastActivityAt: now,
        lastMessageAuthor: input.firstMessage?.authorType ?? null,
      },
    });
    if (input.firstMessage) {
      await tx.supportMessage.create({
        data: {
          ...tenantWhere(tenant),
          ticketId: ticket.id,
          authorType: input.firstMessage.authorType,
          body: input.firstMessage.body,
          attachments: input.firstMessage.attachments,
          outsideId: input.firstMessage.outsideId ?? null,
          createdAt: now,
        },
      });
    }
    return ticket;
  });
}

async function loadOwned(tx: Prisma.TransactionClient, tenant: Tenant, ticketId: string) {
  const ticket = await tx.supportTicket.findFirst({ where: { id: ticketId, ...tenantWhere(tenant) } });
  if (!ticket) throw new TicketNotFoundError();
  return ticket;
}

export type NewMessage = {
  authorType: AuthorType;
  authorUserId?: string | null;
  body: string;
  attachments?: Prisma.InputJsonValue;
  /** Set on a reply that was translated: see lib/support/languages.ts. */
  translation?: Prisma.InputJsonValue;
  /** Homes shown as cards under the text, checked by the caller. */
  propertyIds?: string[];
  /** A note replying in a thread: the id of the note that opened it. */
  threadId?: string | null;
  setPending?: boolean;
  /** The provider's id of a message that came in, so it is never stored twice. */
  outsideId?: string | null;
  /** When it was really written, for a message that arrives late. */
  at?: Date;
};

export async function appendMessage(tenant: Tenant, ticketId: string, input: NewMessage) {
  const { message, reopened } = await appendMessageRow(tenant, ticketId, input);
  publishTicketChange(tenant.workspaceId, ticketId);
  // Notes never leave the workspace; `emitSupportEvent` also drops system lines that are not bot answers.
  if (input.authorType !== "NOTE") await emitSupportEvent(tenant, "message.created", { ticketId, messageId: message.id });
  if (reopened) await emitSupportEvent(tenant, "conversation.reopened", { ticketId });
  return message;
}

function appendMessageRow(tenant: Tenant, ticketId: string, input: NewMessage) {
  return workspaceTx(tenant.workspaceId, async (tx) => {
    const ticket = await loadOwned(tx, tenant, ticketId);
    const now = input.at ?? new Date();
    // A message that arrives late never makes the conversation look older than it is.
    const latest = now < ticket.lastActivityAt ? ticket.lastActivityAt : now;
    if (input.threadId) {
      // A thread hangs off a note of this same ticket; anything else is ignored rather than trusted.
      const root = await tx.supportMessage.findFirst({
        where: { id: input.threadId, ticketId, authorType: "NOTE", ...tenantWhere(tenant) },
        select: { threadId: true },
      });
      if (!root || input.authorType !== "NOTE") throw new TicketNotFoundError();
      input = { ...input, threadId: root.threadId ?? input.threadId };
    }
    const message = await tx.supportMessage.create({
      data: {
        ...tenantWhere(tenant),
        ticketId,
        authorType: input.authorType,
        authorUserId: input.authorUserId ?? null,
        body: input.body,
        attachments: input.attachments,
        translation: input.translation,
        propertyIds: input.propertyIds,
        threadId: input.threadId ?? null,
        outsideId: input.outsideId ?? null,
        createdAt: now,
      },
    });
    // A sent message ends that side's typing dots at once instead of when they time out.
    if (input.authorType === "VISITOR" || input.authorType === "AGENT")
      await tx.supportTyping.deleteMany({ where: { ticketId, side: input.authorType === "VISITOR" ? "visitor" : "agent" } });
    // A person has taken the conversation, so a flow running in it is over.
    if (input.authorType === "AGENT") await endRun(tx, ticketId, "HANDED");
    const status = statusAfterMessage(ticket.status, input.authorType, { setPending: input.setPending });
    const firstResponse = !ticket.firstResponseAt && countsAsFirstResponse(input.authorType);
    await tx.supportTicket.update({
      where: { id: ticketId },
      data: {
        status,
        lastActivityAt: latest,
        // A note is the team talking to itself: whoever spoke last to the conversation still did.
        ...(input.authorType === "NOTE" ? {} : { lastMessageAuthor: input.authorType }),
        ...(firstResponse ? { firstResponseAt: now } : {}),
        ...(status === "OPEN" && ticket.status === "SOLVED" ? { solvedAt: null } : {}),
        // The visitor writing is what the snooze was waiting for.
        ...(input.authorType === "VISITOR" && ticket.snoozedUntil ? SNOOZE_CLEARED : {}),
      },
    });
    // Rules may wait for a client who writes. Several messages of one conversation count once a day.
    const writer = ticket.contactId ?? ticket.leadId;
    if (input.authorType === "VISITOR" && writer && !ticket.isSpam) {
      const label = ticket.requesterName ?? ticket.requesterPhone ?? ticket.requesterEmail ?? "";
      const who = { type: ticket.contactId ? "contact" : "lead", id: writer, label };
      const onceKey = `${ticketId}:${now.toISOString().slice(0, 10)}`;
      await signalContact(tx, tenant.workspaceId, "message", who, { by: label, onceKey });
    }
    // The note moves the conversation up, but whoever had read it has missed nothing from the visitor.
    if (input.authorType === "NOTE")
      await tx.supportReadState.updateMany({
        where: { ticketId, readAt: { gte: ticket.lastActivityAt } },
        data: { readAt: now },
      });
    return { message, reopened: status === "OPEN" && ticket.status === "SOLVED" };
  });
}

export async function changeStatus(tenant: Tenant, ticketId: string, status: TicketStatus) {
  const { updated, was } = await workspaceTx(tenant.workspaceId, async (tx) => {
    const before = await loadOwned(tx, tenant, ticketId);
    // Solving ends a snooze: a solved conversation has nothing left to come back for.
    return {
      was: before.status,
      updated: await tx.supportTicket.update({
        where: { id: ticketId },
        data: { status, solvedAt: status === "SOLVED" ? new Date() : null, ...(status === "SOLVED" ? SNOOZE_CLEARED : {}) },
      }),
    };
  });
  publishTicketChange(tenant.workspaceId, ticketId);
  if (status === "SOLVED" && was !== "SOLVED") await emitSupportEvent(tenant, "conversation.solved", { ticketId });
  if (status !== "SOLVED" && was === "SOLVED") await emitSupportEvent(tenant, "conversation.reopened", { ticketId });
  return updated;
}

const SNOOZE_CLEARED = { snoozedUntil: null, snoozedById: null } as const;

export class SnoozeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnoozeError";
  }
}

/** Parks a conversation until `until`; null brings it back now. Throws `SnoozeError` for a solved conversation or a time outside the allowed range. */
export async function snoozeTicket(tenant: Tenant, ticketId: string, until: Date | null, byUserId: string, now = new Date()) {
  const updated = await workspaceTx(tenant.workspaceId, async (tx) => {
    const ticket = await loadOwned(tx, tenant, ticketId);
    if (until === null) return tx.supportTicket.update({ where: { id: ticketId }, data: SNOOZE_CLEARED });
    if (ticket.status === "SOLVED") throw new SnoozeError("A solved conversation cannot be snoozed. Reopen it first.");
    const problem = snoozeTimeError(until, now);
    if (problem) throw new SnoozeError(problem);
    // An earlier "back from snooze" notice no longer holds.
    await tx.supportNotificationState.deleteMany({ where: { ticketId, kind: "UNSNOOZED" } });
    return tx.supportTicket.update({ where: { id: ticketId }, data: { snoozedUntil: until, snoozedById: byUserId } });
  });
  publishTicketChange(tenant.workspaceId, ticketId);
  return updated;
}

/**
 * Brings back every conversation whose snooze time has passed: clears the snooze and moves it to the top of the list.
 * Returns what came back so the caller can tell each assignee. Safe to run twice: the update only matches rows still due.
 */
export async function wakeSnoozed(now = new Date(), limit = 200) {
  const due = await systemDb().supportTicket.findMany({
    where: { snoozedUntil: { lte: now } },
    select: { id: true, workspaceId: true, websiteId: true, assigneeId: true, snoozedById: true },
    orderBy: { snoozedUntil: "asc" },
    take: limit,
  });
  const woken: typeof due = [];
  for (const ticket of due) {
    const { count } = await workspaceDb(ticket.workspaceId).supportTicket.updateMany({
      where: { id: ticket.id, snoozedUntil: { lte: now } },
      data: { ...SNOOZE_CLEARED, lastActivityAt: now },
    });
    if (count) {
      woken.push(ticket);
      publishTicketChange(ticket.workspaceId, ticket.id);
    }
  }
  return woken;
}

export async function assignTicket(tenant: Tenant, ticketId: string, assigneeId: string | null) {
  const { updated, was } = await workspaceTx(tenant.workspaceId, async (tx) => {
    const before = await loadOwned(tx, tenant, ticketId);
    return { was: before.assigneeId, updated: await tx.supportTicket.update({ where: { id: ticketId }, data: { assigneeId } }) };
  });
  publishTicketChange(tenant.workspaceId, ticketId);
  if (was !== assigneeId) await emitSupportEvent(tenant, "conversation.assigned", { ticketId });
  return updated;
}

export async function setPriority(tenant: Tenant, ticketId: string, priority: Priority) {
  const updated = await workspaceTx(tenant.workspaceId, async (tx) => {
    await loadOwned(tx, tenant, ticketId);
    return tx.supportTicket.update({ where: { id: ticketId }, data: { priority } });
  });
  publishTicketChange(tenant.workspaceId, ticketId);
  return updated;
}

export async function setTags(tenant: Tenant, ticketId: string, tags: string[]) {
  const updated = await workspaceTx(tenant.workspaceId, async (tx) => {
    await loadOwned(tx, tenant, ticketId);
    return tx.supportTicket.update({ where: { id: ticketId }, data: { tags: normalizeTags(tags) } });
  });
  publishTicketChange(tenant.workspaceId, ticketId);
  return updated;
}

export async function getTicket(tenant: Tenant, ticketId: string) {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await db.supportTicket.findFirst({ where: { id: ticketId, ...tenantWhere(tenant) } });
  if (!ticket) throw new TicketNotFoundError();
  const messages = await db.supportMessage.findMany({
    where: { ...tenantWhere(tenant), ticketId },
    orderBy: { createdAt: "asc" },
  });
  return { ticket, messages };
}

/** The tenant of a conversation, from the conversation itself: the unified inbox opens any website's ticket by id. */
export async function ticketTenant(workspaceId: string, ticketId: string): Promise<Tenant | null> {
  const db = workspaceDb(workspaceId);
  const ticket = await db.supportTicket.findFirst({ where: { id: ticketId, workspaceId }, select: { websiteId: true } });
  return ticket ? requireTenant({ workspaceId, websiteId: ticket.websiteId }) : null;
}

export type TicketFilters = {
  search?: string;
  assigneeId?: string;
  priority?: Priority;
  tag?: string;
  propertyId?: string;
  branchId?: string;
};

/** The list form of `canHandle`: someone who may not handle every conversation sees their own and the free ones that were not passed upward. */
export const juniorWhere = (junior: boolean | undefined, userId: string): Prisma.SupportTicketWhereInput =>
  junior ? { NOT: [{ assigneeId: null, tags: { has: ESCALATED_TAG } }, { assigneeId: { not: null, notIn: [userId] } }] } : {};

/** Tickets this member starred, was mentioned in, or has something unread in: the latest visitor message. */
async function memberSet(scope: InboxScope, userId: string, view: InboxView): Promise<string[]> {
  const db = workspaceDb(scope.workspaceId);
  if (view === "starred")
    return (
      await db.supportReadState.findMany({
        where: { ...scopeWhere(scope), userId, favorite: true },
        select: { ticketId: true },
        take: 1000,
      })
    ).map((r) => r.ticketId);
  if (view === "mentions")
    return (
      await db.supportMention.findMany({
        where: { ...scopeWhere(scope), userId },
        distinct: ["ticketId"],
        orderBy: { createdAt: "desc" },
        select: { ticketId: true },
        take: 1000,
      })
    ).map((r) => r.ticketId);
  if (view !== "unread") return [];
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT t."id" FROM "SupportTicket" t
    LEFT JOIN "SupportReadState" r ON r."ticketId" = t."id" AND r."userId" = ${userId}
    WHERE t."workspaceId" = ${scope.workspaceId} AND t."websiteId" = ANY(${scope.websiteIds})
      AND t."status" <> 'SOLVED' AND t."isSpam" = false
      AND t."lastMessageAuthor" = 'VISITOR' AND (r."readAt" IS NULL OR r."readAt" < t."lastActivityAt")
    LIMIT 1000`;
  return rows.map((r) => r.id);
}

/** Conversations whose latest visitor message this member has not read. */
export const unreadTicketIds = (scope: InboxScope, userId: string) => memberSet(scope, userId, "unread");

/** How many visitor messages arrived in each of these conversations since this member last opened it. */
export async function unreadMessageCounts(
  workspaceId: string,
  userId: string,
  ticketIds: string[],
): Promise<Map<string, number>> {
  const db = workspaceDb(workspaceId);
  if (!ticketIds.length) return new Map();
  const rows = await db.$queryRaw<{ ticketId: string; count: number }[]>`
    SELECT m."ticketId", COUNT(*)::int AS "count" FROM "SupportMessage" m
    LEFT JOIN "SupportReadState" r ON r."ticketId" = m."ticketId" AND r."userId" = ${userId}
    WHERE m."workspaceId" = ${workspaceId} AND m."ticketId" = ANY(${ticketIds})
      AND m."authorType" = 'VISITOR' AND (r."readAt" IS NULL OR m."createdAt" > r."readAt")
    GROUP BY m."ticketId"`;
  return new Map(rows.map((row) => [row.ticketId, row.count]));
}

export async function setStarred(tenant: Tenant, userId: string, ticketId: string, starred: boolean) {
  await workspaceTx(tenant.workspaceId, async (tx) => {
    await loadOwned(tx, tenant, ticketId);
    await tx.supportReadState.upsert({
      where: { userId_ticketId: { userId, ticketId } },
      // Starring is not reading: a conversation never opened stays unread.
      create: { ...tenantWhere(tenant), userId, ticketId, favorite: starred, readAt: new Date(0) },
      update: { favorite: starred },
    });
  });
}

export async function listTickets(
  scope: InboxScope,
  opts: { view: InboxView; userId: string; filters?: TicketFilters; cursor?: string | null; limit?: number; junior?: boolean },
) {
  const db = workspaceDb(scope.workspaceId);
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 400);
  const search = opts.filters?.search?.trim();
  // From the default view a search is for a conversation, not for the open ones: waiting and solved are included.
  const anyStatus = Boolean(search) && opts.view === "inbox";
  // A full reference names one conversation of one website, found whatever view and website filter are open.
  const full = parseReference(search ?? "");
  const named = full
    ? await db.website.findFirst({ where: { workspaceId: scope.workspaceId, supportCode: full.code }, select: { id: true } })
    : null;
  // A bare number restarts per website. Written with its #, every website's conversation of that number is listed whatever view is open.
  const reference = /^(#?)(\d{1,9})$/.exec(search ?? "");
  const byReference = Boolean(reference?.[1]) || Boolean(named);
  const { AND: viewAnd, ...view }: Prisma.SupportTicketWhereInput = byReference
    ? { isSpam: false }
    : anyStatus
      ? { isSpam: false }
      : viewWhere(opts.view, opts.userId, await memberSet(scope, opts.userId, opts.view));
  const branch = !named && opts.filters?.branchId ? await branchFilter(db, opts.filters.branchId, { shared: true }) : null;
  const where: Prisma.SupportTicketWhereInput = {
    ...(named ? { workspaceId: scope.workspaceId, websiteId: named.id } : scopeWhere(scope)),
    ...view,
    ...(!named && opts.filters?.assigneeId ? { assigneeId: opts.filters.assigneeId } : {}),
    ...(!named && opts.filters?.priority ? { priority: opts.filters.priority } : {}),
    ...(!named && opts.filters?.tag ? { tags: { has: opts.filters.tag.toLowerCase() } } : {}),
    ...(!named && opts.filters?.propertyId ? { propertyId: opts.filters.propertyId } : {}),
    ...(branch ? { AND: [branch.tickets] } : {}),
    ...juniorWhere(opts.junior, opts.userId),
    ...(byReference
      ? { number: named ? full!.number : Number(reference![2]) }
      : search
        ? {
            OR: [
              { subject: { contains: search, mode: "insensitive" } },
              { translatedSubject: { contains: search, mode: "insensitive" } },
              { requesterName: { contains: search, mode: "insensitive" } },
              { requesterEmail: { contains: search, mode: "insensitive" } },
              { requesterPhone: { contains: search } },
              { tags: { has: search.toLowerCase() } },
              ...(reference ? [{ number: Number(reference[2]) }] : []),
            ],
          }
        : {}),
    // The view's own AND (awake, not snoozed) is merged here so the cursor condition does not replace it.
    AND: [...(Array.isArray(viewAnd) ? viewAnd : viewAnd ? [viewAnd] : []), afterCursor(decodeCursor(opts.cursor))],
  };
  const rows = await db.supportTicket.findMany({ where, orderBy: [{ lastActivityAt: "desc" }, { id: "desc" }], take: limit + 1 });
  const page = rows.slice(0, limit);
  return { tickets: page, nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]) : null };
}

/** Counts for the view list, each from the same where clause the list uses. */
export async function countViews(scope: InboxScope, userId: string, junior = false) {
  const db = workspaceDb(scope.workspaceId);
  const entries = await Promise.all(
    INBOX_VIEWS.map(
      async (v) =>
        [
          v.id,
          await db.supportTicket.count({
            where: {
              ...scopeWhere(scope),
              ...viewWhere(v.id, userId, await memberSet(scope, userId, v.id)),
              ...juniorWhere(junior, userId),
            },
          }),
        ] as const,
    ),
  );
  return Object.fromEntries(entries) as Record<InboxView, number>;
}
