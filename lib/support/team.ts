import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { lockAssignments } from "@/lib/support/assignment";
import { levelOfMember, type SupportLevel } from "@/lib/support/permissions";
import { decideTeamAction, type TeamActor, type TeamTarget } from "@/lib/support/team-rules";

/** The signed-in member acting on the team page. */
export type TeamManager = TeamActor & { workspaceId: string; displayName: string | null };

export type TeamRefusal = { ok: false; status: 400 | 403 | 404 | 409; message: string; field?: string };

const NOT_FOUND: TeamRefusal = { ok: false, status: 404, message: "That person is not on your team." };

/** Someone from another workspace reads as not found. */
async function findTarget(workspaceId: string, userId: string): Promise<TeamTarget | null> {
  const member = await workspaceDb(workspaceId).membership.findFirst({
    where: { workspaceId, userId, deactivatedAt: null },
    select: { kind: true, supportLevel: true },
  });
  return member ? { userId, level: levelOfMember(member), isAdmin: member.kind === "ADMIN" } : null;
}

/**
 * Gives a person of the workspace a support level or another one. Whether they are still a regular member is checked
 * again in the update itself. Their conversations stay with them.
 */
export async function changeSupportLevel(
  manager: TeamManager,
  userId: string,
  nextLevel: unknown,
): Promise<{ ok: true } | TeamRefusal> {
  const target = await findTarget(manager.workspaceId, userId);
  if (!target) return NOT_FOUND;
  const decision = decideTeamAction(manager, { kind: "level", target, nextLevel });
  if (!decision.ok) return decision;
  const changed = await workspaceDb(manager.workspaceId).membership.updateMany({
    where: { workspaceId: manager.workspaceId, userId, deactivatedAt: null, kind: "REGULAR" },
    data: { supportLevel: nextLevel as SupportLevel },
  });
  return changed.count === 1 ? { ok: true } : NOT_FOUND;
}

/**
 * Ends a person's support work: their open conversations return to the shared queue and they are responsible for no
 * website any more. Solved conversations keep their assignee: that is history, not work.
 */
export async function endSupportWork(tx: Tx, workspaceId: string, userId: string): Promise<number> {
  await lockAssignments(tx, workspaceId);
  const open = await tx.supportTicket.updateMany({
    where: { workspaceId, assigneeId: userId, status: { not: "SOLVED" } },
    data: { assigneeId: null },
  });
  await tx.supportPresence.deleteMany({ where: { workspaceId, userId } });
  await tx.supportWebsiteMember.deleteMany({ where: { workspaceId, userId } });
  return open.count;
}

/**
 * Takes away a person's support level; the rest of their work in the CRM is untouched. Runs under the assignment lock,
 * so a hand-off either lands before it and is returned to the queue here, or starts after it and cannot pick this person.
 * `released` is how many conversations went back to the shared queue.
 */
export async function removeSupportMember(
  manager: TeamManager,
  userId: string,
): Promise<{ ok: true; released: number } | TeamRefusal> {
  const { workspaceId } = manager;
  const target = await findTarget(workspaceId, userId);
  if (!target?.level && !target?.isAdmin) return NOT_FOUND;
  const decision = decideTeamAction(manager, { kind: "remove", target });
  if (!decision.ok) return decision;
  return workspaceTx(workspaceId, async (tx) => {
    await lockAssignments(tx, workspaceId);
    const changed = await tx.membership.updateMany({
      where: { workspaceId, userId, kind: "REGULAR", supportLevel: { not: null } },
      data: { supportLevel: null },
    });
    if (changed.count !== 1) return NOT_FOUND;
    const released = await endSupportWork(tx, workspaceId, userId);
    await tx.supportAgentProfile.deleteMany({ where: { workspaceId, userId } });
    return { ok: true as const, released };
  });
}
