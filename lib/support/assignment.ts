import { emitSupportEvent } from "@/lib/support/events";
import type { Prisma } from "@prisma/client";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { workspaceSupportSettings } from "@/lib/support/effective-settings";
import { notifyPropertyAgent, notifyUnassigned } from "@/lib/support/notifications";
import { capacityFor, HANDED_OFF_TAG, levelOfMember, type SupportLevel } from "@/lib/support/permissions";
import { ONLINE_WINDOW_MS } from "@/lib/support/presence";
import { pickForWebsite, isEligible, type RoutedAgent, type TopicRouting } from "@/lib/support/routing";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { TicketNotFoundError } from "@/lib/support/tickets";

type Tx = Prisma.TransactionClient;

/** A person's open conversations count across every website and channel. */
const openChats = (workspaceId: string) => ({
  workspaceId,
  status: { not: "SOLVED" as const },
  isSpam: false,
});

async function loads(tx: Tx, workspaceId: string, userIds: string[]) {
  if (!userIds.length) return new Map<string, { open: number; lastActiveAt: number }>();
  const rows = await tx.supportTicket.groupBy({
    by: ["assigneeId"],
    where: { ...openChats(workspaceId), assigneeId: { in: userIds } },
    _count: { _all: true },
    _max: { lastActivityAt: true },
  });
  return new Map(
    rows.map((row) => [
      row.assigneeId as string,
      { open: row._count._all, lastActiveAt: row._max.lastActivityAt?.getTime() ?? 0 },
    ]),
  );
}

async function agentsFor(tx: Tx, workspaceId: string, userIds: string[]): Promise<RoutedAgent[]> {
  if (!userIds.length) return [];
  const [members, profiles, load] = await Promise.all([
    tx.membership.findMany({
      where: { workspaceId, deactivatedAt: null, userId: { in: userIds } },
      select: { userId: true, kind: true, supportLevel: true },
    }),
    tx.supportAgentProfile.findMany({
      where: { workspaceId, userId: { in: userIds } },
      select: { userId: true, maxOpenChats: true },
    }),
    loads(tx, workspaceId, userIds),
  ]);
  const custom = new Map(profiles.map((profile) => [profile.userId, profile.maxOpenChats]));
  return members.flatMap((member) => {
    const level = levelOfMember(member);
    if (!level) return [];
    return {
      id: member.userId,
      level,
      capacity: capacityFor(level, custom.get(member.userId)),
      open: load.get(member.userId)?.open ?? 0,
      lastActiveAt: load.get(member.userId)?.lastActiveAt ?? 0,
    };
  });
}

/** Members signed in with status Online; Busy and Away count as unavailable. */
async function onlineAgents(tx: Tx, workspaceId: string, now: Date) {
  const presence = await tx.supportPresence.findMany({
    where: { workspaceId, status: "ONLINE", lastSeenAt: { gte: new Date(now.getTime() - ONLINE_WINDOW_MS) } },
    select: { userId: true },
  });
  return agentsFor(
    tx,
    workspaceId,
    presence.map((row) => row.userId),
  );
}

/** One assignment per workspace at a time: capacity is shared by all websites, so two hand-offs must not both pick the last free slot. */
export async function lockAssignments(tx: Tx, workspaceId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`support-assign:${workspaceId}`}))`;
}

type Rules = { routing: TopicRouting; agentOnlyTags: string[] };

/** Tag routing and agent-only tags are set once for the workspace (Support › Settings) and apply in every website. */
async function rulesFor(tx: Tx, workspaceId: string) {
  const { topicRouting, agentOnlyTags } = await workspaceSupportSettings(workspaceId, tx);
  return (): Rules => ({ routing: topicRouting, agentOnlyTags });
}

/**
 * Gives the conversation to an online person with room, or leaves it in the shared queue (null). The agent of the
 * property it is about comes first, then the people responsible for the website. `levels` narrows the pool when it is
 * passed upward; `exclude` keeps it away from the person passing it on. Managers hear when everyone online is full, and
 * the property's agent when somebody else took it.
 */
export async function autoAssign(
  tenant: Tenant,
  ticketId: string,
  options: { levels?: readonly SupportLevel[]; exclude?: string; now?: Date } = {},
): Promise<string | null> {
  const { assigneeId, propertyAgentId, allFull } = await pickAndAssign(tenant, ticketId, options);
  if (assigneeId) await emitSupportEvent(tenant, "conversation.assigned", { ticketId });
  if (allFull) await notifyUnassigned({ ...tenant, ticketId });
  if (propertyAgentId && propertyAgentId !== assigneeId && propertyAgentId !== options.exclude)
    await notifyPropertyAgent({ ...tenant, ticketId, userId: propertyAgentId });
  return assigneeId;
}

/** Nobody is here to take a conversation about a home: its agent learns of it, so they can answer first. */
export async function tellPropertyAgent(tenant: Tenant, ticketId: string): Promise<void> {
  const userId = await workspaceTx(tenant.workspaceId, async (tx) => {
    const ticket = await tx.supportTicket.findFirst({
      where: { id: ticketId, ...tenantWhere(tenant), assigneeId: null },
      select: { property: { select: { assignedToId: true } } },
    });
    return supportPerson(tx, tenant.workspaceId, ticket?.property?.assignedToId);
  });
  if (userId) await notifyPropertyAgent({ ...tenant, ticketId, userId });
}

/** The property's agent when that person works in support, otherwise null. */
async function supportPerson(tx: Tx, workspaceId: string, userId: string | null | undefined) {
  if (!userId) return null;
  const member = await tx.membership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { kind: true, supportLevel: true, deactivatedAt: true },
  });
  return member && !member.deactivatedAt && levelOfMember(member) ? userId : null;
}

function pickAndAssign(
  tenant: Tenant,
  ticketId: string,
  options: { levels?: readonly SupportLevel[]; exclude?: string; now?: Date },
) {
  return workspaceTx(tenant.workspaceId, async (tx) => {
    await lockAssignments(tx, tenant.workspaceId);
    const ticket = await tx.supportTicket.findFirst({
      where: { id: ticketId, ...tenantWhere(tenant) },
      select: { tags: true, priority: true, propertyId: true },
    });
    if (!ticket) throw new TicketNotFoundError();
    const [rules, online, responsible, property] = await Promise.all([
      rulesFor(tx, tenant.workspaceId),
      onlineAgents(tx, tenant.workspaceId, options.now ?? new Date()),
      tx.supportWebsiteMember.findMany({ where: { websiteId: tenant.websiteId }, select: { userId: true } }),
      ticket.propertyId ? tx.property.findUnique({ where: { id: ticket.propertyId }, select: { assignedToId: true } }) : null,
    ]);
    const agents = online.filter((agent) => agent.id !== options.exclude);
    const propertyAgentId = await supportPerson(tx, tenant.workspaceId, property?.assignedToId);
    const assigneeId = pickForWebsite(
      { ...rules(), levels: options.levels },
      ticket,
      agents,
      responsible.map((row) => row.userId),
      propertyAgentId,
    );
    await tx.supportTicket.update({ where: { id: ticketId }, data: { assigneeId } });
    return {
      assigneeId,
      propertyAgentId,
      allFull: !assigneeId && agents.length > 0 && agents.every((agent) => agent.open >= agent.capacity),
    };
  });
}

/** After an agent finishes a chat they are first in line for the oldest waiting hand-off they may take, in any website. */
export async function offerNext(
  workspaceId: string,
  userId: string,
  now = new Date(),
): Promise<{ id: string; websiteId: number } | null> {
  const next = await takeNext(workspaceId, userId, now);
  if (next) await emitSupportEvent({ workspaceId, websiteId: next.websiteId }, "conversation.assigned", { ticketId: next.id });
  return next;
}

function takeNext(workspaceId: string, userId: string, now: Date): Promise<{ id: string; websiteId: number } | null> {
  return workspaceTx(workspaceId, async (tx) => {
    await lockAssignments(tx, workspaceId);
    const agents = await onlineAgents(tx, workspaceId, now);
    const agent = agents.find((candidate) => candidate.id === userId);
    if (!agent || agent.open >= agent.capacity) return null;
    const waiting = await tx.supportTicket.findMany({
      where: { ...openChats(workspaceId), status: "OPEN", assigneeId: null, tags: { has: HANDED_OFF_TAG } },
      orderBy: { lastActivityAt: "asc" },
      take: 20,
      select: { id: true, websiteId: true, tags: true, priority: true },
    });
    const rules = await rulesFor(tx, workspaceId);
    const next = waiting.find((ticket) => isEligible(agent, ticket, rules()));
    if (!next) return null;
    await tx.supportTicket.update({ where: { id: next.id }, data: { assigneeId: userId } });
    return { id: next.id, websiteId: next.websiteId };
  });
}

/** Open chats against capacity for one member, for the over-capacity warning on manual assignment. */
export async function agentLoad(workspaceId: string, userId: string) {
  const db = workspaceDb(workspaceId);
  const [agent] = await agentsFor(db, workspaceId, [userId]);
  return agent ? { open: agent.open, capacity: agent.capacity, level: agent.level } : null;
}

export type WorkloadRow = {
  userId: string;
  name: string;
  email: string | null;
  /** Admins have full access and no level of their own to change. */
  isAdmin: boolean;
  /** Null when somebody without support access still holds conversations. */
  level: SupportLevel | null;
  status: "ONLINE" | "BUSY" | "AWAY" | "OFFLINE";
  open: number;
  capacity: number;
  customCapacity: number | null;
  /** Oldest visitor message still waiting for a reply in this member's conversations. */
  oldestUnansweredAt: Date | null;
  /** Conversations that are not solved: what returns to the shared queue if the member is removed. */
  unsolved: number;
  /** Open chats per website, for the breakdown under the total. */
  byWebsite: { websiteId: number; open: number }[];
  /** Websites this member is responsible for. */
  responsibleFor: number[];
};

/** People with a support level and admins who have worked in the inbox, plus anyone who holds an open conversation, across every website. Most loaded first. */
export async function loadWorkload(workspaceId: string, now = new Date()): Promise<WorkloadRow[]> {
  const db = workspaceDb(workspaceId);
  const [members, presence, waiting, profiles, perWebsite, responsible, held] = await Promise.all([
    db.membership.findMany({
      where: { workspaceId, deactivatedAt: null },
      select: { userId: true, kind: true, supportLevel: true, user: { select: { name: true, email: true } } },
    }),
    db.supportPresence.findMany({ where: { workspaceId }, select: { userId: true, status: true, lastSeenAt: true } }),
    db.supportTicket.groupBy({
      by: ["assigneeId"],
      where: { workspaceId, assigneeId: { not: null }, status: "OPEN", isSpam: false, lastMessageAuthor: "VISITOR" },
      _min: { lastActivityAt: true },
    }),
    db.supportAgentProfile.findMany({ where: { workspaceId }, select: { userId: true, maxOpenChats: true } }),
    db.supportTicket.groupBy({
      by: ["assigneeId", "websiteId"],
      where: { ...openChats(workspaceId), assigneeId: { not: null } },
      _count: { _all: true },
    }),
    db.supportWebsiteMember.findMany({ where: { workspaceId }, select: { userId: true, websiteId: true } }),
    db.supportTicket.groupBy({
      by: ["assigneeId"],
      where: { workspaceId, assigneeId: { not: null }, status: { not: "SOLVED" } },
      _count: { _all: true },
    }),
  ]);
  const unsolved = new Map(held.map((row) => [row.assigneeId as string, row._count._all]));
  const load = await loads(
    db,
    workspaceId,
    members.map((member) => member.userId),
  );
  const seen = new Map(presence.map((row) => [row.userId, row]));
  const oldest = new Map(waiting.map((row) => [row.assigneeId as string, row._min.lastActivityAt]));
  const custom = new Map(profiles.map((profile) => [profile.userId, profile.maxOpenChats]));
  return members
    .filter((member) => member.supportLevel !== null || seen.has(member.userId) || load.has(member.userId))
    .map((member): WorkloadRow => {
      const level = levelOfMember(member);
      const beat = seen.get(member.userId);
      const fresh = beat && beat.lastSeenAt.getTime() >= now.getTime() - ONLINE_WINDOW_MS;
      return {
        userId: member.userId,
        name: member.user.name ?? member.user.email ?? "Teammate",
        email: member.user.email,
        isAdmin: member.kind === "ADMIN",
        level,
        status: fresh ? (beat.status as "ONLINE" | "BUSY" | "AWAY") : "OFFLINE",
        open: load.get(member.userId)?.open ?? 0,
        capacity: level ? capacityFor(level, custom.get(member.userId)) : 0,
        customCapacity: custom.get(member.userId) ?? null,
        oldestUnansweredAt: oldest.get(member.userId) ?? null,
        unsolved: unsolved.get(member.userId) ?? 0,
        byWebsite: perWebsite
          .filter((row) => row.assigneeId === member.userId)
          .map((row) => ({ websiteId: row.websiteId, open: row._count._all })),
        responsibleFor: responsible.filter((row) => row.userId === member.userId).map((row) => row.websiteId),
      };
    })
    .sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
}

/** Null clears the override so the role default applies again. */
export async function setCapacity(workspaceId: string, userId: string, maxOpenChats: number | null) {
  const db = workspaceDb(workspaceId);
  const member = await db.membership.findFirst({ where: { workspaceId, userId, deactivatedAt: null }, select: { id: true } });
  if (!member) return false;
  await db.supportAgentProfile.upsert({
    where: { workspaceId_userId: { workspaceId, userId } },
    create: { workspaceId, userId, maxOpenChats },
    update: { maxOpenChats },
  });
  return true;
}
