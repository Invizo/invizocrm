import { Prisma } from "@prisma/client";
import { workspaceDb } from "@/lib/db";
import { PLACEHOLDER_SQL } from "@/lib/support/placeholders";
import type { Tenant } from "@/lib/support/tenant";

export type Retrieved = { id: string; sourceId: string; heading: string; body: string; link: string | null; rank: number };

/** ts_rank with normalisation 32 lands in 0..1; a floor under the coverage rule below. */
export const MIN_RANK = 0.05;

// Words every visitor question contains; counting them would dilute coverage of the real topic.
const GENERIC = new Set(["websit", "plea", "help", "need", "want", "use"]);

/**
 * Passages for a question, closest first. As it stands a passage must share more than half of the question's
 * words, so it can be offered to a visitor unread. `broad` takes any shared word, for a model that reads the
 * candidates and has to say which ones its answer rests on.
 */
export async function retrievePassages(
  tenant: Tenant,
  question: string,
  options: { limit?: number; minRank?: number; broad?: boolean } = {},
): Promise<Retrieved[]> {
  const text = question.trim().slice(0, 300);
  if (!text) return [];
  const db = workspaceDb(tenant.workspaceId);
  const limit = Math.min(Math.max(options.limit ?? 5, 1), 10);
  const minRank = options.minRank ?? (options.broad ? 0 : MIN_RANK);
  const terms = (await db.$queryRaw<{ lexeme: string }[]>`SELECT lexeme FROM unnest(to_tsvector('english', ${text}))`)
    .map((t) => t.lexeme)
    .filter((t) => !GENERIC.has(t));
  if (!terms.length) return [];
  // Match any term so a long question still finds candidates; coverage below drops the ones sharing a single word.
  const query = Prisma.sql`replace(plainto_tsquery('english', ${text})::text, '&', '|')::tsquery`;
  const covered = Prisma.sql`(SELECT count(*) FROM unnest(${terms}::text[]) AS t(lexeme) WHERE p."searchVector" @@ to_tsquery('simple', quote_literal(t.lexeme)))::float / ${terms.length}`;
  const enough = options.broad || terms.length === 1 ? Prisma.sql`"coverage" > 0` : Prisma.sql`"coverage" > 0.5`;
  const order = options.broad ? Prisma.sql`"coverage" DESC, "rank" DESC` : Prisma.sql`"rank" DESC`;
  const rows = await db.$queryRaw<Retrieved[]>`
    SELECT "id", "sourceId", "heading", "body", "link", "rank" FROM (
      SELECT p."id", p."sourceId", p."heading", p."body", p."link",
             ts_rank(p."searchVector", ${query}, 32)::float AS "rank",
             ${covered} AS "coverage"
      FROM "BotPassage" p
      JOIN "BotSource" s ON s."id" = p."sourceId"
      WHERE s."workspaceId" = ${tenant.workspaceId}
        AND (s."websiteId" = ${tenant.websiteId} OR (s."shared" AND NOT EXISTS (SELECT 1 FROM "BotSourceOff" o WHERE o."sourceId" = s."id" AND o."websiteId" = ${tenant.websiteId})))
        AND s."status" = 'READY'
        -- Text with an unfinished [add: …] gap is not something to tell a visitor. An article that has one is
        -- skipped whole: visitors cannot open it, so an answer must not rest on it or link to it.
        AND p."body" !~* ${PLACEHOLDER_SQL} AND p."heading" !~* ${PLACEHOLDER_SQL}
        AND NOT EXISTS (SELECT 1 FROM "HelpArticle" a WHERE a."id" = p."articleId" AND (a."title" ~* ${PLACEHOLDER_SQL} OR a."body" ~* ${PLACEHOLDER_SQL}))
        AND p."searchVector" @@ ${query}
    ) ranked
    WHERE "rank" >= ${minRank} AND ${enough}
    ORDER BY ${order}
    LIMIT ${limit}`;
  return rows;
}
