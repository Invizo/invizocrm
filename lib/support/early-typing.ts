import { createHash } from "node:crypto";
import { workspaceDb } from "@/lib/db";
import { workspaceChannel, publishChange } from "@/lib/support/live";
import { scopeWhere, type InboxScope, type Tenant } from "@/lib/support/tenant";
import { TYPING_TTL_MS } from "@/lib/support/typing";

const visitorHash = (visitor: string) => createHash("sha256").update(visitor).digest("hex").slice(0, 32);

/** A visitor with no conversation yet is writing, or stopped. Only the fact is kept: never what they wrote. */
export async function setEarlyTyping(tenant: Tenant, visitor: string, on: boolean, now = new Date()) {
  const db = workspaceDb(tenant.workspaceId);
  const key = { websiteId: tenant.websiteId, visitorHash: visitorHash(visitor) };
  if (!on) {
    await db.supportEarlyTyping.deleteMany({ where: key });
  } else {
    // Visitors who left without sending are swept up by the next one.
    await db.supportEarlyTyping.deleteMany({
      where: { workspaceId: tenant.workspaceId, at: { lte: new Date(now.getTime() - TYPING_TTL_MS) } },
    });
    await db.supportEarlyTyping.upsert({
      where: { websiteId_visitorHash: key },
      create: { ...key, workspaceId: tenant.workspaceId, at: now },
      update: { at: now },
    });
  }
  publishChange(workspaceChannel(tenant.workspaceId));
}

/** Names of the websites in scope where someone is writing a first message. */
export async function websitesBeingWritten(scope: InboxScope, now = new Date()) {
  const db = workspaceDb(scope.workspaceId);
  const rows = await db.supportEarlyTyping.findMany({
    where: { ...scopeWhere(scope), at: { gt: new Date(now.getTime() - TYPING_TTL_MS) } },
    distinct: ["websiteId"],
    select: { website: { select: { name: true } } },
  });
  return rows.map((row) => row.website.name).sort((a, b) => a.localeCompare(b));
}
