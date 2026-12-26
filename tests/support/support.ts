import type { SupportLevel } from "@prisma/client";
import { systemDb } from "@/lib/db";
import { beat } from "@/lib/support/presence";
import { requireTenant, type Tenant } from "@/lib/support/tenant";
import { createTicket } from "@/lib/support/tickets";
import { makePerson, makeWorkspace, removeWorkspaces, stamp } from "./people";

export async function makeWebsite(workspaceId: string, name = "Homes", over: { url?: string } = {}): Promise<Tenant> {
  const website = await systemDb().website.create({ data: { workspaceId, name, slug: `site-${stamp()}`, ...over } });
  return requireTenant({ workspaceId, websiteId: website.id });
}

/** A workspace with one website, and short ways to add support people and conversations to it. */
export async function supportWorld(name = "Support test") {
  const workspaceId = await makeWorkspace(name);
  const tenant = await makeWebsite(workspaceId, "Harbour Homes");
  const member = (person: string, level: SupportLevel | "admin" | null) =>
    makePerson(workspaceId, level === "admin" ? "ADMIN" : "REGULAR", {
      name: person,
      supportLevel: level === "admin" ? null : level,
    });
  return {
    workspaceId,
    tenant,
    member,
    emailOf: async (userId: string) => (await systemDb().user.findUniqueOrThrow({ where: { id: userId } })).email,
    online: (userId: string, status: "ONLINE" | "BUSY" | "AWAY" = "ONLINE") => beat(workspaceId, userId, new Date(), status),
    responsible: (userIds: string[], websiteId = tenant.websiteId) =>
      systemDb().supportWebsiteMember.createMany({ data: userIds.map((userId) => ({ workspaceId, websiteId, userId })) }),
    ticket: async (assigneeId: string | null = null, over: { status?: "OPEN" | "PENDING" | "SOLVED"; tags?: string[] } = {}) => {
      const row = await createTicket(tenant, { subject: "A question", channel: "CHAT", requesterName: "Visitor" });
      await systemDb().supportTicket.update({ where: { id: row.id }, data: { assigneeId, ...over } });
      return row.id;
    },
    assigneeOf: async (ticketId: string) =>
      (await systemDb().supportTicket.findUniqueOrThrow({ where: { id: ticketId } })).assigneeId,
    cleanup: () => removeWorkspaces(workspaceId),
  };
}
