import { workspaceDb } from "@/lib/db";
import { createArticle } from "@/lib/support/help";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { retrievePassages } from "@/lib/support-bot/retrieval";
import { BOT_TAG, HANDED_OFF_TAG } from "@/lib/support-bot/runtime";

export type BotInsights = {
  days: number;
  started: number;
  deflected: number;
  /** Share of bot conversations the visitor marked solved without a person; null with no conversations. */
  deflectionRate: number | null;
  handedOff: number;
  helpful: number;
  notHelpful: number;
  unanswered: { id: string; sample: string; count: number; lastAt: Date }[];
};

export async function getInsights(tenant: Tenant, days = 30, now = new Date()): Promise<BotInsights> {
  const db = workspaceDb(tenant.workspaceId);
  const since = new Date(now.getTime() - days * 86_400_000);
  const base = { ...tenantWhere(tenant), createdAt: { gte: since }, tags: { has: BOT_TAG } };
  const [started, deflected, handedOff, helpful, notHelpful, unanswered] = await Promise.all([
    db.supportTicket.count({ where: base }),
    db.supportTicket.count({
      where: { ...base, tags: { hasEvery: [BOT_TAG, "self-served"] }, NOT: { tags: { has: HANDED_OFF_TAG } } },
    }),
    db.supportTicket.count({ where: { ...base, tags: { hasEvery: [BOT_TAG, HANDED_OFF_TAG] } } }),
    db.botTurn.count({ where: { ...tenantWhere(tenant), createdAt: { gte: since }, feedback: true } }),
    db.botTurn.count({ where: { ...tenantWhere(tenant), createdAt: { gte: since }, feedback: false } }),
    db.botUnanswered.findMany({
      where: { ...tenantWhere(tenant), lastAt: { gte: since } },
      orderBy: [{ count: "desc" }, { lastAt: "desc" }],
      take: 50,
      select: { id: true, sample: true, count: true, lastAt: true },
    }),
  ]);
  return {
    days,
    started,
    deflected,
    deflectionRate: started ? deflected / started : null,
    handedOff,
    helpful,
    notHelpful,
    unanswered,
  };
}

/** A draft that quotes the question and the closest passages for the writer to turn into an answer; never published here. */
export async function draftArticleFromGap(tenant: Tenant, gapId: string) {
  const db = workspaceDb(tenant.workspaceId);
  const gap = await db.botUnanswered.findFirst({ where: { id: gapId, ...tenantWhere(tenant) } });
  if (!gap) return null;
  const passages = await retrievePassages(tenant, gap.sample, { limit: 3, minRank: 0 });
  const related = passages.length
    ? `\n\n## Related text in your sources\n\n${passages.map((p) => `> **${p.heading}**\n> ${p.body.replace(/\n+/g, "\n> ")}`).join("\n\n")}`
    : "";
  const article = await createArticle(tenant, {
    title: gap.sample.replace(/\s+/g, " ").replace(/\?*$/, "").slice(0, 100),
    body: `Write the answer to: "${gap.sample}"${related}`,
  });
  return { id: article.id, status: article.status };
}
