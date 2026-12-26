import { Prisma } from "@prisma/client";
import { syncArticleSafely } from "@/lib/support-bot/sources";
import { workspaceDb } from "@/lib/db";
import { plainText, renderMarkdown, slugify } from "@/lib/support/markdown";
import { PLACEHOLDER_SQL, findPlaceholder, placeholderMessage } from "@/lib/support/placeholders";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";

export class HelpNotFoundError extends Error {
  constructor() {
    super("Not found");
    this.name = "HelpNotFoundError";
  }
}

export class HelpConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HelpConflictError";
  }
}

function refuseUnfinished(...texts: string[]) {
  const found = findPlaceholder(...texts);
  if (found) throw new HelpConflictError(placeholderMessage(found));
}

/** Visitors never see an article that still has a gap, even one published before publishing refused it. */
const isFinished = (article: { title: string; body: string }) => !findPlaceholder(article.title, article.body);

export type ArticleHit = { id: string; title: string; slug: string; snippet: string; collectionTitle: string | null };

async function uniqueSlug(tenant: Tenant, table: "article" | "collection", base: string, exceptId?: string) {
  const db = workspaceDb(tenant.workspaceId);
  const root = slugify(base) || "untitled";
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const slug = attempt === 0 ? root : `${root}-${attempt + 1}`;
    const where = { websiteId: tenant.websiteId, slug, ...(exceptId ? { NOT: { id: exceptId } } : {}) };
    const taken =
      table === "article"
        ? await db.helpArticle.findFirst({ where, select: { id: true } })
        : await db.helpCollection.findFirst({ where, select: { id: true } });
    if (!taken) return slug;
  }
  return `${root}-${Date.now()}`;
}

/** The trimmed title, refused when it is empty or another collection of the website already has it. */
async function collectionTitle(tenant: Tenant, raw: string, exceptId?: string) {
  const db = workspaceDb(tenant.workspaceId);
  const title = raw.trim();
  if (!title) throw new Error("A collection needs a title");
  const where = {
    ...tenantWhere(tenant),
    title: { equals: title, mode: "insensitive" as const },
    ...(exceptId ? { NOT: { id: exceptId } } : {}),
  };
  if (await db.helpCollection.findFirst({ where, select: { id: true } }))
    throw new HelpConflictError(`A collection called ${title} already exists.`);
  return title;
}

export async function createCollection(tenant: Tenant, input: { title: string }) {
  const db = workspaceDb(tenant.workspaceId);
  const title = await collectionTitle(tenant, input.title);
  const last = await db.helpCollection.aggregate({ where: tenantWhere(tenant), _max: { sortOrder: true } });
  return db.helpCollection.create({
    data: {
      ...tenantWhere(tenant),
      title,
      slug: await uniqueSlug(tenant, "collection", title),
      sortOrder: (last._max.sortOrder ?? 0) + 1,
    },
  });
}

export async function updateCollection(tenant: Tenant, id: string, input: { title: string }) {
  const db = workspaceDb(tenant.workspaceId);
  const found = await db.helpCollection.findFirst({ where: { id, ...tenantWhere(tenant) }, select: { id: true } });
  if (!found) throw new HelpNotFoundError();
  // The slug stays, so published links to the collection keep working.
  return db.helpCollection.update({ where: { id }, data: { title: await collectionTitle(tenant, input.title, id) } });
}

export async function deleteCollection(tenant: Tenant, id: string) {
  const db = workspaceDb(tenant.workspaceId);
  const { count } = await db.helpCollection.deleteMany({ where: { id, ...tenantWhere(tenant) } });
  if (!count) throw new HelpNotFoundError();
}

export type ArticleInput = { title: string; body: string; collectionId?: string | null; botEnabled?: boolean };

async function checkCollection(tenant: Tenant, collectionId: string | null | undefined) {
  const db = workspaceDb(tenant.workspaceId);
  if (!collectionId) return null;
  const found = await db.helpCollection.findFirst({ where: { id: collectionId, ...tenantWhere(tenant) }, select: { id: true } });
  if (!found) throw new HelpNotFoundError();
  return found.id;
}

export async function countArticles(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  return db.helpArticle.count({ where: tenantWhere(tenant) });
}

export async function createArticle(tenant: Tenant, input: ArticleInput) {
  const db = workspaceDb(tenant.workspaceId);
  const title = input.title.trim();
  if (!title) throw new Error("An article needs a title");
  return db.helpArticle.create({
    data: {
      ...tenantWhere(tenant),
      title,
      body: input.body,
      slug: await uniqueSlug(tenant, "article", title),
      collectionId: await checkCollection(tenant, input.collectionId),
      botEnabled: input.botEnabled ?? true,
    },
  });
}

export async function updateArticle(tenant: Tenant, id: string, input: Partial<ArticleInput>) {
  const db = workspaceDb(tenant.workspaceId);
  const found = await db.helpArticle.findFirst({
    where: { id, ...tenantWhere(tenant) },
    select: { id: true, status: true, title: true, body: true },
  });
  if (!found) throw new HelpNotFoundError();
  // Saving a published article changes the public page at once.
  if (found.status === "PUBLISHED" && (input.title !== undefined || input.body !== undefined))
    refuseUnfinished(input.title ?? found.title, input.body ?? found.body);
  const data: Prisma.HelpArticleUncheckedUpdateInput = {};
  if (input.title !== undefined) data.title = input.title.trim();
  if (input.body !== undefined) data.body = input.body;
  if (input.botEnabled !== undefined) data.botEnabled = input.botEnabled;
  if (input.collectionId !== undefined) data.collectionId = await checkCollection(tenant, input.collectionId);
  const updated = await db.helpArticle.update({ where: { id }, data });
  await syncArticleSafely(tenant, id);
  return updated;
}

export async function setArticleStatus(tenant: Tenant, id: string, status: "DRAFT" | "PUBLISHED") {
  const db = workspaceDb(tenant.workspaceId);
  if (status === "PUBLISHED") {
    const article = await db.helpArticle.findFirst({
      where: { id, ...tenantWhere(tenant) },
      select: { title: true, body: true },
    });
    if (article) refuseUnfinished(article.title, article.body);
  }
  const { count } = await db.helpArticle.updateMany({ where: { id, ...tenantWhere(tenant) }, data: { status } });
  if (!count) throw new HelpNotFoundError();
  await syncArticleSafely(tenant, id);
}

export async function deleteArticle(tenant: Tenant, id: string) {
  const db = workspaceDb(tenant.workspaceId);
  const { count } = await db.helpArticle.deleteMany({ where: { id, ...tenantWhere(tenant) } });
  if (!count) throw new HelpNotFoundError();
  await syncArticleSafely(tenant, id);
}

export async function listCollections(tenant: Tenant, options: { publishedOnly?: boolean } = {}) {
  const db = workspaceDb(tenant.workspaceId);
  const articleWhere = options.publishedOnly ? { status: "PUBLISHED" as const } : {};
  const collections = await db.helpCollection.findMany({
    where: tenantWhere(tenant),
    orderBy: { sortOrder: "asc" },
    include: {
      articles: {
        where: articleWhere,
        orderBy: { title: "asc" },
        select: { id: true, title: true, slug: true, status: true, updatedAt: true, body: true },
      },
    },
  });
  return collections.map((collection) => ({
    ...collection,
    articles: collection.articles
      .filter((a) => !options.publishedOnly || isFinished(a))
      .map(({ id, title, slug, status, updatedAt }) => ({ id, title, slug, status, updatedAt })),
  }));
}

/** Published articles that are in no collection, which the help center home lists on their own. */
export async function listLooseArticles(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  const found = await db.helpArticle.findMany({
    where: { ...tenantWhere(tenant), status: "PUBLISHED", collectionId: null },
    orderBy: { title: "asc" },
    select: { id: true, title: true, slug: true, body: true },
  });
  return found.filter(isFinished).map(({ id, title, slug }) => ({ id, title, slug }));
}

export async function listArticles(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  return db.helpArticle.findMany({
    where: tenantWhere(tenant),
    orderBy: { updatedAt: "desc" },
    include: { collection: { select: { title: true } }, _count: { select: { feedback: true } } },
  });
}

export async function getArticleForEdit(tenant: Tenant, id: string) {
  const db = workspaceDb(tenant.workspaceId);
  const article = await db.helpArticle.findFirst({ where: { id, ...tenantWhere(tenant) } });
  if (!article) throw new HelpNotFoundError();
  return article;
}

/** Published and finished articles only; anything else reads as not found. */
export async function getPublishedArticle(tenant: Tenant, slug: string) {
  const db = workspaceDb(tenant.workspaceId);
  const article = await db.helpArticle.findFirst({
    where: { ...tenantWhere(tenant), slug, status: "PUBLISHED" },
    include: { collection: { select: { title: true, slug: true } } },
  });
  if (!article || !isFinished(article)) throw new HelpNotFoundError();
  return { ...article, html: renderMarkdown(article.body) };
}

type SearchOptions = { limit?: number; botOnly?: boolean; match?: "all" | "any" };

async function runSearch(tenant: Tenant, query: string, options: SearchOptions) {
  const db = workspaceDb(tenant.workspaceId);
  const text = query.trim().slice(0, 200);
  if (!text) return [];
  const limit = Math.min(Math.max(options.limit ?? 8, 1), 20);
  // "any" turns the AND of plainto_tsquery into OR, so a long message still finds the closest articles.
  const tsQuery =
    options.match === "any"
      ? Prisma.sql`replace(plainto_tsquery('english', ${text})::text, '&', '|')::tsquery`
      : Prisma.sql`websearch_to_tsquery('english', ${text})`;
  const botFilter = options.botOnly ? Prisma.sql`AND a."botEnabled" = true` : Prisma.empty;
  const rows = await db.$queryRaw<{ id: string; title: string; slug: string; body: string; collectionTitle: string | null }[]>`
    SELECT a."id", a."title", a."slug", a."body", c."title" AS "collectionTitle"
    FROM "HelpArticle" a
    LEFT JOIN "HelpCollection" c ON c."id" = a."collectionId"
    WHERE a."workspaceId" = ${tenant.workspaceId}
      AND a."websiteId" = ${tenant.websiteId}
      AND a."status" = 'PUBLISHED'
      AND a."title" !~* ${PLACEHOLDER_SQL}
      AND a."body" !~* ${PLACEHOLDER_SQL}
      ${botFilter}
      AND a."searchVector" @@ ${tsQuery}
    ORDER BY ts_rank(a."searchVector", ${tsQuery}) DESC, a."updatedAt" DESC
    LIMIT ${limit}`;
  return rows.map((row): ArticleHit => ({
    id: row.id,
    title: row.title,
    slug: row.slug,
    snippet: plainText(row.body),
    collectionTitle: row.collectionTitle,
  }));
}

/** Search the help center and log the query, so searches with no result can feed the gaps list. */
export async function searchArticles(tenant: Tenant, query: string, options: SearchOptions = {}) {
  const db = workspaceDb(tenant.workspaceId);
  const hits = await runSearch(tenant, query, options);
  const text = query.trim().slice(0, 200);
  if (text) await db.helpSearchLog.create({ data: { ...tenantWhere(tenant), query: text, resultCount: hits.length } });
  return hits;
}

/** Same ranking without logging, for ticket suggestions and the bot. */
export async function suggestArticles(tenant: Tenant, text: string, options: SearchOptions = {}) {
  return runSearch(tenant, text, { limit: 3, match: "any", ...options });
}

export async function recordFeedback(tenant: Tenant, articleId: string, helpful: boolean) {
  const db = workspaceDb(tenant.workspaceId);
  const found = await db.helpArticle.findFirst({
    where: { id: articleId, ...tenantWhere(tenant), status: "PUBLISHED" },
    select: { id: true },
  });
  if (!found) throw new HelpNotFoundError();
  await db.helpArticleFeedback.create({ data: { ...tenantWhere(tenant), articleId, helpful } });
}

export async function feedbackSummary(tenant: Tenant, articleId: string) {
  const db = workspaceDb(tenant.workspaceId);
  const [yes, total] = await Promise.all([
    db.helpArticleFeedback.count({ where: { ...tenantWhere(tenant), articleId, helpful: true } }),
    db.helpArticleFeedback.count({ where: { ...tenantWhere(tenant), articleId } }),
  ]);
  return { total, helpful: yes, percent: total === 0 ? null : Math.round((yes / total) * 100) };
}

export type Gap = { query: string; searches: number; lastAt: Date };

/** Searches that returned nothing, most repeated first. Case and spacing are folded so variants count together. */
export async function listGaps(tenant: Tenant, options: { days?: number; limit?: number } = {}): Promise<Gap[]> {
  const db = workspaceDb(tenant.workspaceId);
  const since = new Date(Date.now() - (options.days ?? 30) * 86_400_000);
  const rows = await db.$queryRaw<{ query: string; searches: bigint; lastAt: Date }[]>`
    SELECT lower(btrim(regexp_replace("query", '[[:space:]]+', ' ', 'g'))) AS "query", count(*) AS "searches", max("createdAt") AS "lastAt"
    FROM "HelpSearchLog"
    WHERE "workspaceId" = ${tenant.workspaceId} AND "websiteId" = ${tenant.websiteId}
      AND "resultCount" = 0 AND "createdAt" >= ${since}
    GROUP BY 1
    ORDER BY count(*) DESC, max("createdAt") DESC
    LIMIT ${options.limit ?? 20}`;
  return rows.map((row) => ({ query: row.query, searches: Number(row.searches), lastAt: row.lastAt }));
}
