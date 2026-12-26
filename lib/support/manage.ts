import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { getCrmContext } from "@/lib/access/context";
import { supportMember } from "@/lib/support/access";
import { canOpenSupportPage, websiteSections, type WebsiteSection } from "@/lib/support/permissions";
import { requireTenant } from "@/lib/support/tenant";
import { getWebsite, getWebsites } from "@/lib/support/websites";

/** A support page outside a website: the signed-in member, sent to the inbox when their level does not open the page. */
export async function supportPage(href: string) {
  const found = await member();
  if (!canOpenSupportPage(found.permissions, href)) redirect("/support/inbox");
  return found;
}

async function member() {
  const context = await getCrmContext();
  const found = await supportMember(context);
  // The inbox page tells a person without a support level that they have no access.
  if (!found) redirect("/support/inbox");
  return { context, workspaceId: context.workspaceId, ...found };
}

/**
 * One website's pages for the signed-in member: the website, what they may do and the sections that open for them.
 * A website of another workspace is not found; a member with no section goes to the inbox. Kept for the render, so the
 * layout and the page share one read.
 */
export const loadManage = cache(async (idParam: string) => {
  const { context, workspaceId, permissions } = await member();
  const id = /^[1-9]\d{0,8}$/.test(idParam) ? Number(idParam) : null;
  const websites = await getWebsites(workspaceId);
  const website = websites.find((row) => row.id === id);
  if (!website) notFound();
  const sections = websiteSections(permissions, website);
  if (sections.length === 0) redirect("/support/inbox");
  return {
    context,
    workspaceId,
    permissions,
    website,
    websites,
    sections,
    tenant: requireTenant({ workspaceId, websiteId: website.id }),
  };
});

/** Every section page starts here. A layout does not run again when the member moves between sections, so the page is the guard. */
export async function openSection(idParam: string, section: WebsiteSection) {
  const manage = await loadManage(idParam);
  if (!manage.sections.some((entry) => entry.id === section)) redirect(manage.sections[0].href);
  return manage;
}

/** The same section of the website the member last picked, else of the oldest live one. */
export async function redirectToSection(section: WebsiteSection, rest = ""): Promise<never> {
  const { workspaceId, permissions } = await member();
  const { selected } = await getWebsite(workspaceId);
  if (!selected) redirect("/support/websites");
  const sections = websiteSections(permissions, selected);
  const target = sections.find((entry) => entry.id === section);
  // The section page checks again; this only avoids a second hop for a member who may not open it.
  redirect(target ? `${target.href}${rest}` : (sections[0]?.href ?? "/support/inbox"));
}
