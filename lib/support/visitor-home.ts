import { workspaceDb } from "@/lib/db";
import { ChatError } from "@/lib/support/chat";
import { searchArticles } from "@/lib/support/help";
import { plainText } from "@/lib/support/markdown";
import { websiteCode } from "@/lib/support/website-codes";
import { createLimiter, type Limiter } from "@/lib/support/rate-limit";
import { formatReference } from "@/lib/support/reference";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { HISTORY_MS } from "@/lib/support/widget-token";

export const MAX_CONVERSATIONS = 10;

const searchLimiter = createLimiter({ limit: 20, windowMs: 60_000 });

/** Published articles of this website. Each search is logged, so one with no result shows up as a gap. */
export async function visitorSearch(tenant: Tenant, visitor: string, query: string, limiter: Limiter = searchLimiter) {
  if (!limiter.take(`${tenant.websiteId}:${visitor}`))
    throw new ChatError("rate_limited", "Too many searches. Try again in a minute.", 60);
  const hits = await searchArticles(tenant, query, { limit: 6 });
  return { articles: hits.map((hit) => ({ id: hit.id, title: hit.title, slug: hit.slug, snippet: hit.snippet })) };
}

export type VisitorConversation = {
  id: string;
  reference: string;
  subject: string;
  solved: boolean;
  at: string;
  preview: { from: "visitor" | "agent" | "system"; body: string } | null;
};

/**
 * The recent conversations filed under one owner, newest first. `only` narrows it to a single one, for someone who
 * came by an emailed link. Internal notes are never read.
 */
export async function visitorConversations(
  tenant: Tenant,
  visitorKey: string,
  only: string | null = null,
): Promise<VisitorConversation[]> {
  const db = workspaceDb(tenant.workspaceId);
  const tickets = await db.supportTicket.findMany({
    where: {
      ...tenantWhere(tenant),
      visitorKey,
      isSpam: false,
      ...(only ? { id: only } : { lastActivityAt: { gte: new Date(Date.now() - HISTORY_MS) } }),
    },
    orderBy: { lastActivityAt: "desc" },
    take: MAX_CONVERSATIONS,
    select: { id: true, number: true, subject: true, status: true, lastActivityAt: true },
  });
  if (!tickets.length) return [];
  const code = await websiteCode(tenant);
  return Promise.all(
    tickets.map(async (ticket) => {
      const last = await db.supportMessage.findFirst({
        where: { ticketId: ticket.id, ...tenantWhere(tenant), authorType: { not: "NOTE" } },
        orderBy: { createdAt: "desc" },
        select: { authorType: true, body: true },
      });
      const from = last?.authorType === "VISITOR" ? "visitor" : last?.authorType === "AGENT" ? "agent" : "system";
      return {
        id: ticket.id,
        reference: formatReference(code, ticket.number),
        subject: ticket.subject,
        solved: ticket.status === "SOLVED",
        at: ticket.lastActivityAt.toISOString(),
        preview: last ? { from, body: plainText(last.body, 90) } : null,
      };
    }),
  );
}
