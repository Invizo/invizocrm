import { readableWhere } from "@/lib/access/permissions";
import type { CrmContext } from "@/lib/access/context";
import { workspaceDb } from "@/lib/db";
import type { SupportPermissions } from "@/lib/support/permissions";
import { scopeWhere, type InboxScope } from "@/lib/support/tenant";
import { supportPeople } from "@/lib/support/websites";

export type InboxFilterChoices = {
  /** Empty for members who may not see how much others have to do. */
  people: { id: string; name: string }[];
  tags: string[];
  /** Properties conversations are about, without the ones this member may not open. */
  properties: { id: string; name: string }[];
};

/** What the filters of the inbox offer: only values that conversations of the websites in view really have. */
export async function inboxFilterChoices(
  context: Pick<CrmContext, "access">,
  scope: InboxScope,
  permissions: SupportPermissions,
): Promise<InboxFilterChoices> {
  const db = workspaceDb(scope.workspaceId);
  const [people, tags, about] = await Promise.all([
    permissions.viewWorkload
      ? db.membership.findMany({
          where: supportPeople(scope.workspaceId),
          select: { user: { select: { id: true, name: true } } },
          orderBy: { user: { name: "asc" } },
          take: 200,
        })
      : [],
    db.$queryRaw<{ tag: string }[]>`
      SELECT DISTINCT unnest("tags") AS tag FROM "SupportTicket"
      WHERE "workspaceId" = ${scope.workspaceId} AND "websiteId" = ANY(${scope.websiteIds}) ORDER BY tag LIMIT 200`,
    db.supportTicket.findMany({
      where: { ...scopeWhere(scope), propertyId: { not: null } },
      distinct: ["propertyId"],
      select: { propertyId: true },
      orderBy: { lastActivityAt: "desc" },
      take: 200,
    }),
  ]);
  const ids = about.flatMap((ticket) => ticket.propertyId ?? []);
  const properties = ids.length
    ? await db.property.findMany({
        where: { AND: [{ id: { in: ids } }, readableWhere(context.access, "property")] },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      })
    : [];
  return { people: people.map(({ user }) => ({ id: user.id, name: user.name })), tags: tags.map(({ tag }) => tag), properties };
}
