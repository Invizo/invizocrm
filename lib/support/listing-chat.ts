import { workspaceDb, type WorkspaceDb } from "@/lib/db";
import { appAddress } from "@/lib/settings/address";
import type { Tenant } from "@/lib/support/tenant";
import { ensureWidget } from "@/lib/support/widget";
import { WebsiteError } from "@/lib/support/websites";

/** The website whose chat the public listing pages show. None chosen, or an archived one, means they have no chat. */
export async function listingWebsite(db: WorkspaceDb, workspaceId: string): Promise<number | null> {
  const chosen = await db.supportWorkspaceSettings.findUnique({
    where: { workspaceId },
    select: { listingWebsite: { select: { id: true, archivedAt: true } } },
  });
  return chosen?.listingWebsite && !chosen.listingWebsite.archivedAt ? chosen.listingWebsite.id : null;
}

/** The public key of the chat for this workspace's listing pages. */
export async function listingChatKey(workspaceId: string): Promise<string | null> {
  const websiteId = await listingWebsite(workspaceDb(workspaceId), workspaceId);
  return websiteId ? (await ensureWidget({ workspaceId, websiteId })).key : null;
}

/** Listing pages live on our own address, which no website has to list as allowed. */
export async function isListingOrigin(tenant: Tenant, origin: string | null) {
  if (origin !== new URL(appAddress()).origin) return false;
  return (await listingWebsite(workspaceDb(tenant.workspaceId), tenant.workspaceId)) === tenant.websiteId;
}

export async function chooseListingWebsite(workspaceId: string, websiteId: number | null) {
  const db = workspaceDb(workspaceId);
  if (websiteId) {
    const website = await db.website.findFirst({
      where: { id: websiteId, archivedAt: null, workspaceId },
      select: { id: true },
    });
    if (!website) throw new WebsiteError("not_found", "Choose a website that is in use.");
    await ensureWidget({ workspaceId, websiteId });
  }
  const data = { listingWebsiteId: websiteId };
  await db.supportWorkspaceSettings.upsert({ where: { workspaceId }, update: data, create: { workspaceId, ...data } });
}
