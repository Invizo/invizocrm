import { TeamView } from "@/components/invizo/support/team-view";
import { getT } from "@/lib/i18n/server";
import { loadWorkload } from "@/lib/support/assignment";
import { supportPage } from "@/lib/support/manage";
import { CAPABILITY_ROWS, roleCapabilities } from "@/lib/support/permissions";
import { loadRoleOverrides } from "@/lib/support/role-settings";
import { canGrant, decideTeamAction, editableLevels } from "@/lib/support/team-rules";
import { getWebsites } from "@/lib/support/websites";

export async function generateMetadata() {
  return { title: (await getT("supportAdmin"))("teamMetaTitle") };
}

export default async function Page() {
  const { context, workspaceId, permissions, isAdmin } = await supportPage("/support/team");
  const [rows, websites, overrides, others] = await Promise.all([
    loadWorkload(workspaceId),
    getWebsites(workspaceId),
    loadRoleOverrides(workspaceId),
    permissions.manageTeam
      ? context.db.membership.findMany({
          where: { workspaceId, deactivatedAt: null, kind: "REGULAR", supportLevel: null },
          select: { user: { select: { id: true, name: true } } },
          orderBy: { user: { name: "asc" } },
        })
      : [],
  ]);
  const nameOf = new Map(websites.map((website) => [website.id, website.name]));
  const actor = { userId: context.user.id, permissions };
  const editor = { isAdmin, permissions };
  return (
    <TeamView
      canManage={permissions.manageTeam}
      several={websites.length > 1}
      others={others.map(({ user }) => user)}
      capabilities={roleCapabilities(overrides)}
      editableLevels={editableLevels(editor)}
      // A right the viewer lacks themself cannot be given by them.
      grantable={CAPABILITY_ROWS.flatMap((row) => (row.key !== "replyOwn" && canGrant(editor, row.key) ? [row.key] : []))}
      rows={rows.map(({ oldestUnansweredAt, byWebsite, responsibleFor, ...row }) => ({
        ...row,
        oldestUnanswered: oldestUnansweredAt?.toISOString() ?? null,
        byWebsite: byWebsite.map((entry) => ({ name: nameOf.get(entry.websiteId) ?? "", open: entry.open })),
        responsibleFor: responsibleFor.flatMap((id) => nameOf.get(id) ?? []),
        // The rule the routes apply decides which rows offer a level and the end of access.
        mayChange: decideTeamAction(actor, { kind: "remove", target: row }).ok,
      }))}
    />
  );
}
