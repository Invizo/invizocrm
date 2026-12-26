import { workspaceDb } from "@/lib/db";
import type { HelpEditorData, HelpListData } from "@/lib/support/help-admin-types";
import { feedbackSummary, getArticleForEdit, listArticles, listCollections, listGaps } from "@/lib/support/help";
import type { Tenant } from "@/lib/support/tenant";
import { findPlaceholder } from "@/lib/support/placeholders";

async function siteInfo(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  const website = await db.website.findUniqueOrThrow({
    where: { id: tenant.websiteId },
    select: { name: true, slug: true, workspace: { select: { slug: true } } },
  });
  return {
    name: website.name,
    publicBase: `/help/${encodeURIComponent(website.workspace.slug)}/${encodeURIComponent(website.slug)}`,
  };
}

export async function loadHelpList(tenant: Tenant): Promise<HelpListData> {
  const [site, collections, articles, gaps] = await Promise.all([
    siteInfo(tenant),
    listCollections(tenant),
    listArticles(tenant),
    listGaps(tenant),
  ]);
  return {
    websiteId: tenant.websiteId,
    websiteName: site.name,
    publicUrl: site.publicBase,
    collections: collections.map((c) => ({ id: c.id, title: c.title })),
    articles: articles.map((a) => ({
      id: a.id,
      title: a.title,
      collection: a.collection?.title ?? null,
      status: a.status,
      botEnabled: a.botEnabled,
      updatedAt: a.updatedAt.toISOString(),
      feedback: a._count.feedback,
      unfinished: findPlaceholder(a.title, a.body) !== null,
    })),
    gaps: gaps.map((g) => ({ query: g.query, searches: g.searches })),
  };
}

export async function loadHelpEditor(tenant: Tenant, articleId: string | null, initialTitle = ""): Promise<HelpEditorData> {
  const [site, collections] = await Promise.all([siteInfo(tenant), listCollections(tenant)]);
  let article: HelpEditorData["article"] = null;
  let slug: string | null = null;
  if (articleId) {
    const found = await getArticleForEdit(tenant, articleId);
    const summary = await feedbackSummary(tenant, articleId);
    slug = found.slug;
    article = {
      id: found.id,
      title: found.title,
      body: found.body,
      collectionId: found.collectionId,
      status: found.status,
      botEnabled: found.botEnabled,
      helpful: summary.percent,
      votes: summary.total,
    };
  }
  return {
    websiteId: tenant.websiteId,
    collections: collections.map((c) => ({ id: c.id, title: c.title })),
    article,
    publicUrl: slug ? `${site.publicBase}/articles/${slug}` : null,
    initialTitle,
  };
}
