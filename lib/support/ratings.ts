import { workspaceDb } from "@/lib/db";
import { ChatError } from "@/lib/support/chat";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";

export const RATING_VALUES = ["happy", "neutral", "unhappy"] as const;
export type RatingValue = (typeof RATING_VALUES)[number];

const SELF_SERVED_TAG = "self-served";

/** True for a chat an agent closed that has no rating yet. Chats the visitor closed themselves are not asked. */
export async function ratingPending(tenant: Tenant, ticketId: string) {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await db.supportTicket.findFirst({
    where: { id: ticketId, ...tenantWhere(tenant), status: "SOLVED" },
    select: { tags: true },
  });
  if (!ticket || ticket.tags.includes(SELF_SERVED_TAG)) return false;
  return (await db.supportRating.count({ where: { ticketId } })) === 0;
}

/** One rating per ticket, only from the visitor who owns the conversation and only once it is closed. */
export async function rateChat(tenant: Tenant, owner: string, ticketId: string, value: RatingValue, comment?: string | null) {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await db.supportTicket.findFirst({
    where: { id: ticketId, ...tenantWhere(tenant), visitorKey: owner, status: "SOLVED" },
    select: { id: true },
  });
  if (!ticket) throw new ChatError("not_found", "Conversation not found");
  const text = comment?.trim().slice(0, 1000) || null;
  await db.supportRating.upsert({
    where: { ticketId },
    create: { ...tenantWhere(tenant), ticketId, value, comment: text },
    update: { value, comment: text },
  });
}

export type Satisfaction = {
  total: number;
  happy: number;
  neutral: number;
  unhappy: number;
  /** Share of happy ratings, 0 to 100; null with no ratings. */ score: number | null;
};

export function summarize(counts: Partial<Record<RatingValue, number>>): Satisfaction {
  const happy = counts.happy ?? 0;
  const neutral = counts.neutral ?? 0;
  const unhappy = counts.unhappy ?? 0;
  const total = happy + neutral + unhappy;
  return { total, happy, neutral, unhappy, score: total ? Math.round((happy / total) * 100) : null };
}

export async function satisfaction(tenant: Tenant, days = 30, now = new Date()): Promise<Satisfaction> {
  const db = workspaceDb(tenant.workspaceId);
  const rows = await db.supportRating.groupBy({
    by: ["value"],
    where: { ...tenantWhere(tenant), createdAt: { gte: new Date(now.getTime() - days * 86_400_000) } },
    _count: { _all: true },
  });
  return summarize(Object.fromEntries(rows.map((r) => [r.value, r._count._all])));
}
