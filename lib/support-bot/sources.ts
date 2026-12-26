import type { Prisma } from "@prisma/client";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { splitIntoPassages, type Passage } from "@/lib/support-bot/passages";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";

export class SourceError extends Error {
  constructor(
    readonly code: "empty" | "no_text" | "unsupported" | "too_large" | "not_found",
    message: string,
  ) {
    super(message);
    this.name = "SourceError";
  }
}

export const MAX_TEXT_CHARS = 200_000;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

type Stored = Passage & { articleId?: string | null };

/** Swaps a source's passages in one transaction, so a failed read never leaves it half-empty. */
export async function replacePassages(
  tenant: Tenant,
  sourceId: string,
  passages: Stored[],
  options: { articleId?: string } = {},
) {
  await workspaceTx(tenant.workspaceId, async (tx) => {
    await tx.botPassage.deleteMany({
      where: { ...tenantWhere(tenant), sourceId, ...(options.articleId ? { articleId: options.articleId } : {}) },
    });
    if (passages.length) {
      await tx.botPassage.createMany({
        data: passages.map((p, position) => ({
          ...tenantWhere(tenant),
          sourceId,
          articleId: p.articleId ?? options.articleId ?? null,
          heading: p.heading,
          body: p.body,
          link: p.link,
          position,
        })),
      });
    }
    const count = await tx.botPassage.count({ where: { ...tenantWhere(tenant), sourceId } });
    await tx.botSource.update({
      where: { id: sourceId },
      data: { passageCount: count, status: "READY", error: null, lastReadAt: new Date() },
    });
  });
  const kept = await workspaceDb(tenant.workspaceId).botCheck.count({ where: { ...tenantWhere(tenant), settledAt: null } });
  if (!kept) return;
  const { enqueueRecheck } = await import("@/lib/support-bot/queue");
  // The correction itself is stored; a question can also be asked again by hand.
  await enqueueRecheck({ workspaceId: tenant.workspaceId, websiteId: tenant.websiteId }).catch(() => undefined);
}

async function ownedSource(tenant: Tenant, id: string) {
  const db = workspaceDb(tenant.workspaceId);
  const source = await db.botSource.findFirst({ where: { id, ...tenantWhere(tenant) } });
  if (!source) throw new SourceError("not_found", "Source not found");
  return source;
}

export async function createTextSource(tenant: Tenant, input: { title: string; content: string }) {
  const db = workspaceDb(tenant.workspaceId);
  const title = input.title.trim();
  const content = input.content.trim();
  if (!title || !content) throw new SourceError("empty", "A source needs a title and some text");
  if (content.length > MAX_TEXT_CHARS) throw new SourceError("too_large", "That text is too long for one source");
  const source = await db.botSource.create({ data: { ...tenantWhere(tenant), kind: "TEXT", title, content } });
  await replacePassages(tenant, source.id, splitIntoPassages({ title, markdown: content }));
  return source;
}

export async function updateTextSource(tenant: Tenant, id: string, input: { title: string; content: string }) {
  const db = workspaceDb(tenant.workspaceId);
  const source = await ownedSource(tenant, id);
  if (source.kind !== "TEXT") throw new SourceError("unsupported", "Only pasted text can be edited");
  const title = input.title.trim();
  const content = input.content.trim();
  if (!title || !content) throw new SourceError("empty", "A source needs a title and some text");
  await db.botSource.update({ where: { id }, data: { title, content } });
  await replacePassages(tenant, id, splitIntoPassages({ title, markdown: content }));
}

export async function deleteSource(tenant: Tenant, id: string) {
  const db = workspaceDb(tenant.workspaceId);
  const { count } = await db.botSource.deleteMany({ where: { id, ...tenantWhere(tenant), kind: { not: "ARTICLES" } } });
  if (!count) throw new SourceError("not_found", "Source not found");
}

/** Own sources plus ones other websites of the workspace share, minus those this website turned off. */
export function answerableSources(tenant: Tenant): Prisma.BotSourceWhereInput {
  return {
    OR: [
      tenantWhere(tenant),
      { workspaceId: tenant.workspaceId, shared: true, offFor: { none: { websiteId: tenant.websiteId } } },
    ],
  };
}

export async function listSources(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  const rows = await db.botSource.findMany({
    where: { OR: [tenantWhere(tenant), { workspaceId: tenant.workspaceId, shared: true }] },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      websiteId: true,
      shared: true,
      kind: true,
      title: true,
      url: true,
      status: true,
      error: true,
      passageCount: true,
      lastReadAt: true,
      website: { select: { name: true } },
      offFor: { where: { websiteId: tenant.websiteId }, select: { websiteId: true } },
    },
  });
  return rows.map(({ websiteId, website, offFor, ...row }) => ({
    ...row,
    owned: websiteId === tenant.websiteId,
    ownerName: website.name,
    off: offFor.length > 0,
  }));
}

/** The owning website shares a source with the workspace's other websites, or stops. */
export async function setSourceShared(tenant: Tenant, id: string, shared: boolean) {
  const db = workspaceDb(tenant.workspaceId);
  const { count } = await db.botSource.updateMany({ where: { id, ...tenantWhere(tenant) }, data: { shared } });
  if (!count) throw new SourceError("not_found", "Source not found");
  if (!shared) await db.botSourceOff.deleteMany({ where: { sourceId: id } });
}

/** A website that does not own a shared source turns it off or back on for itself. */
export async function setSharedSourceOff(tenant: Tenant, id: string, off: boolean) {
  const db = workspaceDb(tenant.workspaceId);
  const source = await db.botSource.findFirst({
    where: { id, workspaceId: tenant.workspaceId, shared: true, websiteId: { not: tenant.websiteId } },
    select: { id: true },
  });
  if (!source) throw new SourceError("not_found", "Source not found");
  if (off)
    await db.botSourceOff.upsert({
      where: { sourceId_websiteId: { sourceId: id, websiteId: tenant.websiteId } },
      create: { ...tenantWhere(tenant), sourceId: id },
      update: {},
    });
  else await db.botSourceOff.deleteMany({ where: { sourceId: id, websiteId: tenant.websiteId } });
}

/** Text from an uploaded file. A scanned PDF has no text layer and is refused instead of stored empty. */
export async function extractFileText(file: { name: string; bytes: Uint8Array }): Promise<string> {
  if (file.bytes.byteLength > MAX_FILE_BYTES) throw new SourceError("too_large", "That file is larger than 5 MB");
  const name = file.name.toLowerCase();
  if (name.endsWith(".txt") || name.endsWith(".md") || name.endsWith(".markdown")) {
    const text = new TextDecoder("utf-8").decode(file.bytes).trim();
    if (!text) throw new SourceError("empty", "That file is empty");
    return text;
  }
  if (name.endsWith(".pdf")) {
    const { extractText, getDocumentProxy } = await import("unpdf");
    let text = "";
    try {
      const pdf = await getDocumentProxy(new Uint8Array(file.bytes));
      text = (await extractText(pdf, { mergePages: true })).text.trim();
    } catch {
      throw new SourceError("no_text", "That PDF could not be read");
    }
    if (!text)
      throw new SourceError("no_text", "That PDF has no text layer, so there is nothing to read. Paste the text instead.");
    return text;
  }
  throw new SourceError("unsupported", "Upload a .txt, .md or .pdf file");
}

export async function createFileSource(tenant: Tenant, file: { name: string; bytes: Uint8Array }) {
  const text = await extractFileText(file);
  return createTextSource(tenant, { title: file.name.replace(/\.[^.]+$/, ""), content: text.slice(0, MAX_TEXT_CHARS) });
}

async function articlesSource(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  const existing = await db.botSource.findFirst({ where: { ...tenantWhere(tenant), kind: "ARTICLES" } });
  return (
    existing ??
    db.botSource.create({ data: { ...tenantWhere(tenant), kind: "ARTICLES", title: "Help center articles", status: "READY" } })
  );
}

/** Brings one article's passages in line with its state; unpublished or bot-off articles lose them at once. */
export async function syncArticle(tenant: Tenant, articleId: string) {
  const db = workspaceDb(tenant.workspaceId);
  const article = await db.helpArticle.findFirst({
    where: { id: articleId, ...tenantWhere(tenant) },
    select: { title: true, body: true, slug: true, status: true, botEnabled: true },
  });
  const source = await articlesSource(tenant);
  if (!article || article.status !== "PUBLISHED" || !article.botEnabled) {
    await replacePassages(tenant, source.id, [], { articleId });
    return;
  }
  const website = await db.website.findUnique({
    where: { id: tenant.websiteId },
    select: { slug: true, workspace: { select: { slug: true } } },
  });
  const link = website?.workspace
    ? `/help/${encodeURIComponent(website.workspace.slug)}/${encodeURIComponent(website.slug)}/articles/${article.slug}`
    : null;
  await replacePassages(tenant, source.id, splitIntoPassages({ title: article.title, markdown: article.body, link }), {
    articleId,
  });
}

/** Help-center edits must not fail because the bot index did; the next save repairs it. */
export async function syncArticleSafely(tenant: Tenant, articleId: string) {
  await syncArticle(tenant, articleId).catch((error) => console.error("[support-bot] article sync failed", articleId, error));
}
