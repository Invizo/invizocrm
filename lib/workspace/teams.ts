import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { diff, recordChange } from "@/lib/history/record";
import { conflict, notFound } from "@/lib/http/errors";
import { passOnDefault, readBranches, type Branch } from "@/lib/workspace/branches";
import { assertRoles } from "@/lib/workspace/people";

type By = Pick<CrmContext, "workspaceId" | "actor">;
export const teamInput = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(80),
  memberIds: z.array(z.string()).max(500),
  roleIds: z.array(z.string()).max(50),
});
export type TeamRow = { id: string; name: string; memberIds: string[]; roleIds: string[]; branch: Branch | null };

const shape = {
  members: { select: { userId: true, user: { select: { name: true } } } },
  roles: { select: { roleId: true, role: { select: { name: true } } } },
} as const;

export async function listTeams(workspaceId: string): Promise<TeamRow[]> {
  const db = workspaceDb(workspaceId);
  const teams = await db.team.findMany({ orderBy: { name: "asc" }, include: shape });
  const branches = await readBranches(db);
  return teams.map((team) => ({
    id: team.id,
    name: team.name,
    memberIds: team.members.map((member) => member.userId),
    roleIds: team.roles.map((entry) => entry.roleId),
    branch: branches.find((branch) => branch.id === team.id) ?? null,
  }));
}

export async function saveTeam(by: By, id: string | null, input: z.infer<typeof teamInput>): Promise<string> {
  return workspaceTx(by.workspaceId, async (tx) => {
    const same = await tx.team.findFirst({
      where: { name: { equals: input.name, mode: "insensitive" }, id: id ? { not: id } : undefined },
    });
    if (same) throw conflict("name_taken", "A team with this name exists.");
    const before = id ? await tx.team.findUnique({ where: { id }, include: shape }) : null;
    if (id && !before) throw notFound("This team");
    const memberIds = [...new Set(input.memberIds)];
    const roleIds = await assertRoles(tx, input.roleIds);
    if ((await tx.membership.count({ where: { userId: { in: memberIds } } })) !== memberIds.length)
      throw notFound("One of these people");
    const team = id
      ? await tx.team.update({ where: { id }, data: { name: input.name } })
      : await tx.team.create({ data: { workspaceId: by.workspaceId, name: input.name } });
    const teamId = team.id;
    await tx.teamMember.deleteMany({ where: { teamId } });
    await tx.teamMember.createMany({ data: memberIds.map((userId) => ({ workspaceId: by.workspaceId, teamId, userId })) });
    await tx.teamRole.deleteMany({ where: { teamId } });
    await tx.teamRole.createMany({ data: roleIds.map((roleId) => ({ workspaceId: by.workspaceId, teamId, roleId })) });
    // Someone who left the team no longer gives it to new records.
    await tx.membership.updateMany({
      where: { defaultTeamId: teamId, userId: { notIn: memberIds } },
      data: { defaultTeamId: null },
    });
    const after = await tx.team.findUniqueOrThrow({ where: { id: teamId }, include: shape });
    const named = (row: typeof after | null) => ({
      name: row?.name,
      people: row?.members.map((member) => member.user.name).sort(),
      roles: row?.roles.map((entry) => entry.role.name).sort(),
    });
    const changes = diff(named(before), named(after));
    if (Object.keys(changes).length)
      await recordChange(
        tx,
        by.workspaceId,
        by.actor,
        id ? "updated" : "created",
        { type: "team", id: teamId, label: team.name },
        changes,
      );
    return teamId;
  });
}

export async function deleteTeam(by: By, id: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (tx) => {
    const team = await tx.team.findUnique({ where: { id } });
    if (!team) throw notFound("This team");
    if (await tx.listingPortal.count({ where: { teamId: id } }))
      throw conflict("team_portal", "This team sends its homes to a portal. End that connection under Portals first.");
    await tx.team.delete({ where: { id } });
    await passOnDefault(tx);
    await recordChange(tx, by.workspaceId, by.actor, "deleted", { type: "team", id, label: team.name });
  });
}
