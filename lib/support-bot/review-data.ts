import { workspaceDb } from "@/lib/db";
import { ApiError, notFound } from "@/lib/http/errors";
import type { CrmContext } from "@/lib/access/context";
import { reportSerious } from "@/lib/support-bot/review";
import type { Serious } from "@/lib/support-bot/review-signs";
import { retrievePassages } from "@/lib/support-bot/retrieval";
import { botMeta } from "@/lib/support-bot/runtime";
import { createArticle } from "@/lib/support/help";
import { canHandle, type SupportPermissions } from "@/lib/support/permissions";
import { tenantWhere } from "@/lib/support/tenant";
import { visitorName } from "@/lib/support/format";

export type Asker = { context: CrmContext; permissions: SupportPermissions };
export type Verdict = "right" | "unclear" | "wrong";

export type ReviewSource = { heading: string; href: string | null };
export type ReviewTurn = { id: string; question: string; answer: string | null; reason: string | null; sources: ReviewSource[] };
export type ReviewCheck = {
  id: string;
  question: string;
  before: string | null;
  answer: string | null;
  reason: string | null;
  askedAt: string | null;
  settled: boolean;
};
export type ReviewItem = {
  id: string;
  ticketId: string;
  number: number;
  who: string;
  website: string;
  signs: string[];
  serious: string | null;
  verdict: Verdict | null;
  turnId: string | null;
  note: string | null;
  reviewedBy: string | null;
  at: string;
  turns: ReviewTurn[];
  check: ReviewCheck | null;
};
export type ReviewList = {
  waiting: ReviewItem[];
  judged: ReviewItem[];
  random: number;
  pickedAt: string | null;
  canWrite: boolean;
};

const SHOWN = 100;

const guard = ({ permissions }: Asker) => {
  if (!permissions.editBot) throw new ApiError(403, "forbidden", "Only support managers can review conversations.");
};

/** What waits, serious mistakes first, and what was judged last. Only conversations this person may open. */
export async function listReviews(asker: Asker): Promise<ReviewList> {
  guard(asker);
  const { context, permissions } = asker;
  const db = workspaceDb(context.workspaceId);
  const include = {
    ticket: true,
    website: { select: { name: true } },
    checks: { orderBy: { createdAt: "desc" }, take: 1 },
  } as const;
  const [settings, open, done] = await Promise.all([
    db.supportWorkspaceSettings.findFirst({ select: { reviewRandom: true, reviewPickedAt: true } }),
    db.botReview.findMany({
      where: { verdict: null },
      orderBy: [{ serious: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }],
      take: SHOWN,
      include,
    }),
    db.botReview.findMany({ where: { verdict: { not: null } }, orderBy: { reviewedAt: "desc" }, take: 30, include }),
  ]);
  const all = [...open, ...done].filter(({ ticket }) => canHandle(permissions, context.user.id, ticket));
  const ticketId = { in: all.map((review) => review.ticketId) };
  const [turns, messages] = await Promise.all([
    db.botTurn.findMany({ where: { ticketId }, orderBy: { createdAt: "asc" }, take: 2_000 }),
    db.supportMessage.findMany({
      where: { ticketId, authorType: "SYSTEM" },
      select: { attachments: true },
      orderBy: { createdAt: "desc" },
      take: 2_000,
    }),
  ]);
  const passages = await db.botPassage.findMany({
    where: { id: { in: [...new Set(turns.flatMap((turn) => turn.passageIds))] } },
    select: { id: true, heading: true, articleId: true, websiteId: true },
  });
  const passageOf = new Map(passages.map((passage) => [passage.id, passage]));
  const shown = new Map(
    messages.flatMap(({ attachments }) => botMeta(attachments) ?? []).map((meta) => [meta.turnId, meta.sources]),
  );
  const now = await currentPassages(
    asker,
    [...shown.values()].flat().map(({ heading }) => heading),
  );

  const sourcesOf = (turn: (typeof turns)[number]): ReviewSource[] => {
    const read = turn.passageIds.flatMap((id): ReviewSource[] => {
      const passage = passageOf.get(id);
      if (passage) return [{ heading: passage.heading, href: placeOf(permissions, passage) }];
      if (id.startsWith("home:")) return [{ heading: "", href: `/properties/${id.slice(5)}` }];
      return [];
    });
    // An edited source has new passages, so the old ones are found again by their heading.
    const named = (shown.get(turn.id) ?? []).filter(({ heading }) => !read.some((source) => source.heading === heading));
    return [...read, ...named.map(({ heading }) => ({ heading, href: now.get(`${turn.websiteId}:${heading}`) ?? null }))];
  };
  const item = (review: (typeof all)[number]): ReviewItem => {
    const check = review.checks[0];
    return {
      ...{ id: review.id, ticketId: review.ticketId, number: review.ticket.number, who: visitorName(review.ticket) },
      ...{ website: review.website.name, signs: review.signs, serious: review.serious, turnId: review.turnId, note: review.note },
      ...{ verdict: review.verdict as Verdict | null, reviewedBy: review.reviewedBy, at: review.createdAt.toISOString() },
      turns: turns
        .filter((turn) => turn.ticketId === review.ticketId)
        .slice(-20)
        .map((turn) => ({
          ...{ id: turn.id, question: turn.question, answer: turn.answer, reason: turn.reason, sources: sourcesOf(turn) },
        })),
      check: check
        ? {
            ...{ id: check.id, question: check.question, before: check.before, answer: check.answer, reason: check.reason },
            ...{ askedAt: check.askedAt?.toISOString() ?? null, settled: check.settledAt !== null },
          }
        : null,
    };
  };
  return {
    waiting: all.filter(({ verdict }) => !verdict).map(item),
    judged: all.filter(({ verdict }) => verdict).map(item),
    random: settings?.reviewRandom ?? 5,
    pickedAt: settings?.reviewPickedAt?.toISOString() ?? null,
    canWrite: permissions.editHelp,
  };
}

function placeOf(permissions: SupportPermissions, at: { articleId: string | null; websiteId: number }): string | null {
  if (at.articleId) return permissions.editHelp ? `/support/websites/${at.websiteId}/help/${at.articleId}` : null;
  return permissions.editBotSources ? `/support/websites/${at.websiteId}/bot?tab=sources` : null;
}

async function currentPassages({ context, permissions }: Asker, headings: string[]): Promise<Map<string, string>> {
  if (!headings.length) return new Map();
  const rows = await workspaceDb(context.workspaceId).botPassage.findMany({
    where: { heading: { in: [...new Set(headings)] } },
    select: { heading: true, articleId: true, websiteId: true },
  });
  return new Map(
    rows.flatMap((row) => {
      const href = placeOf(permissions, row);
      return href ? [[`${row.websiteId}:${row.heading}`, href] as const] : [];
    }),
  );
}

async function openReview(asker: Asker, id: string) {
  guard(asker);
  const review = await workspaceDb(asker.context.workspaceId).botReview.findFirst({ where: { id }, include: { ticket: true } });
  if (!review || !canHandle(asker.permissions, asker.context.user.id, review.ticket)) throw notFound("This conversation");
  return { review, tenant: { workspaceId: review.workspaceId, websiteId: review.websiteId } };
}

/** Stores what a person thinks of a conversation. The question of a wrong answer is kept, to be asked again. */
export async function judge(
  asker: Asker,
  id: string,
  { verdict, turnId, note, serious }: { verdict: Verdict; turnId?: string | null; note?: string; serious?: Serious | null },
): Promise<void> {
  const { review, tenant } = await openReview(asker, id);
  const { context } = asker;
  const db = workspaceDb(context.workspaceId);
  const turn = turnId ? await db.botTurn.findFirst({ where: { id: turnId, ticketId: review.ticketId } }) : null;
  if (turnId && !turn) throw notFound("This answer");
  await db.botReview.update({
    where: { id },
    data: {
      ...{ verdict, turnId: turn?.id ?? null, note: note?.trim() || null, reviewedAt: new Date() },
      ...{ reviewedById: context.user.id, reviewedBy: context.user.name },
    },
  });
  // Only an open question is replaced: one that was settled stays as the proof of its correction.
  await db.botCheck.deleteMany({ where: { reviewId: id, settledAt: null, NOT: { question: turn?.question ?? "" } } });
  if (verdict !== "wrong") await db.botCheck.deleteMany({ where: { reviewId: id, settledAt: null } });
  else if (turn && !(await db.botCheck.findFirst({ where: { reviewId: id, question: turn.question } })))
    await db.botCheck.create({
      data: { ...tenantWhere(tenant), reviewId: id, ticketId: review.ticketId, question: turn.question, before: turn.answer },
    });
  if (verdict === "wrong" && serious && !review.serious && turn) {
    await db.botReview.update({ where: { id }, data: { serious } });
    await reportSerious(tenant, { ticketId: review.ticketId, turnId: turn.id, serious }, id);
  }
}

/** A draft for an answer that is missing in the help center, with the closest text of the sources beside it. */
export async function draftFromReview(asker: Asker, id: string): Promise<{ href: string }> {
  const { review, tenant } = await openReview(asker, id);
  if (!asker.permissions.editHelp) throw new ApiError(403, "forbidden", "You need the right to write help articles.");
  const check = await workspaceDb(tenant.workspaceId).botCheck.findFirst({
    where: { reviewId: review.id },
    orderBy: { createdAt: "desc" },
  });
  if (!check) throw notFound("This question");
  const near = await retrievePassages(tenant, check.question, { limit: 3, minRank: 0 });
  const related = near.map(({ heading, body }) => `> **${heading}**\n> ${body.replace(/\n+/g, "\n> ")}`).join("\n\n");
  const article = await createArticle(tenant, {
    title: check.question.replace(/\s+/g, " ").replace(/\?*$/, "").slice(0, 100),
    body: `Write the answer to: "${check.question}"${related ? `\n\n## Related text in your sources\n\n${related}` : ""}`,
  });
  return { href: `/support/websites/${tenant.websiteId}/help/${article.id}` };
}

export async function openCheck(asker: Asker, id: string) {
  guard(asker);
  const check = await workspaceDb(asker.context.workspaceId).botCheck.findFirst({ where: { id } });
  if (!check) throw notFound("This question");
  if (check.reviewId) await openReview(asker, check.reviewId);
  return { check, tenant: { workspaceId: check.workspaceId, websiteId: check.websiteId } };
}
