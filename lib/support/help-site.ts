import { permanentRedirect } from "next/navigation";
import { cache } from "react";
import { systemDb } from "@/lib/db";
import { requireTenant, type Tenant } from "@/lib/support/tenant";

export type HelpSite = {
  tenant: Tenant;
  workspaceSlug: string;
  websiteSlug: string;
  websiteName: string;
  logo: string | null;
  /** The website itself, where a visitor finds the chat. */
  url: string | null;
  /** What the agency's visitors can choose from, its own first. */
  languages: string[];
  base: string;
};

/** Public help center for one website. An archived website reads as not found. The address names the workspace, so the look-up is not limited to one. */
export const loadHelpSite = cache(async (workspaceSlug: string, websiteSlug: string): Promise<HelpSite | null> => {
  const website = await systemDb().website.findFirst({
    where: { slug: websiteSlug, archivedAt: null, workspace: { slug: workspaceSlug } },
    select: { id: true, workspaceId: true, name: true, logo: true, url: true, workspace: { select: { visitorLanguages: true } } },
  });
  if (!website) return null;
  return {
    tenant: requireTenant({ workspaceId: website.workspaceId, websiteId: website.id }),
    workspaceSlug,
    websiteSlug,
    websiteName: website.name,
    logo: website.logo,
    url: website.url,
    languages: website.workspace.visitorLanguages,
    base: `/help/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(websiteSlug)}`,
  };
});

/** The current slug when `websiteSlug` is an old slug of a live website in this workspace, else null. */
export const helpSiteAlias = cache(async (workspaceSlug: string, websiteSlug: string): Promise<string | null> => {
  const db = systemDb();
  const workspace = await db.workspace.findUnique({ where: { slug: workspaceSlug }, select: { id: true } });
  if (!workspace) return null;
  const alias = await db.websiteSlugAlias.findUnique({
    where: { workspaceId_slug: { workspaceId: workspace.id, slug: websiteSlug.toLowerCase() } },
    select: { websiteId: true },
  });
  const website = alias
    ? await db.website.findFirst({
        where: { id: alias.websiteId, workspaceId: workspace.id, archivedAt: null },
        select: { slug: true },
      })
    : null;
  return website?.slug ?? null;
});

/**
 * Loads the help center, or sends an old slug to the website's current slug with a 308.
 * `rest` is the path after the website slug, such as `/articles/refunds`, plus any query string.
 */
export async function loadHelpSiteOrRedirect(workspaceSlug: string, websiteSlug: string, rest = ""): Promise<HelpSite | null> {
  const site = await loadHelpSite(workspaceSlug, websiteSlug);
  if (site) return site;
  const current = await helpSiteAlias(workspaceSlug, websiteSlug);
  if (current && current !== websiteSlug)
    permanentRedirect(`/help/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(current)}${rest}`);
  return null;
}

/** Help site for an API call: an old slug reads as its website. */
export async function loadHelpSiteByAnySlug(workspaceSlug: string, websiteSlug: string): Promise<HelpSite | null> {
  const site = await loadHelpSite(workspaceSlug, websiteSlug);
  if (site) return site;
  const current = await helpSiteAlias(workspaceSlug, websiteSlug);
  return current ? loadHelpSite(workspaceSlug, current) : null;
}
