import { reaches } from "@/lib/access/permissions";
import type { CrmContext } from "@/lib/access/context";
import { workspaceDb } from "@/lib/db";
import { supportMember } from "@/lib/support/access";
import type { BranchFilter } from "@/lib/workspace/branches";

export type Colleague = { id: string; name: string };

/** Whose work a person may see figures about. */
export type Scope = {
  /** Everything, with what belongs to nobody. */
  all: boolean;
  /** Everyone they may compare, themselves included, in the order of the team list. */
  people: Colleague[];
  ids: string[];
  /** Also what belongs to nobody yet. */
  nobody: boolean;
  /** The figures of every conversation, as the support pages gave them. */
  chats: boolean;
  /** One branch only. */
  branch?: BranchFilter;
};

export type Viewer = Pick<CrmContext, "workspaceId" | "access" | "workspace"> & { chats: boolean };

/** Colleagues who are compared by name are limited to the people the role reaches, so an agent sees only their own line. */
export async function scopeOf(viewer: Pick<Viewer, "workspaceId" | "access" | "chats">): Promise<Scope> {
  const { access } = viewer;
  const members = await workspaceDb(viewer.workspaceId).membership.findMany({
    where: { deactivatedAt: null },
    orderBy: { createdAt: "asc" },
    select: { userId: true, supportLevel: true, user: { select: { name: true, email: true } } },
  });
  const people = members
    .filter((member) => access.admin || reaches(access, "users", member.userId) || (viewer.chats && member.supportLevel !== null))
    .map((member) => ({ id: member.userId, name: member.user.name || member.user.email }));
  const reached = people.filter((person) => access.admin || reaches(access, "users", person.id)).map((person) => person.id);
  const all = access.admin || members.every((member) => reached.includes(member.userId));
  return {
    all: all && (access.admin || reached.length > 1),
    ...{ people, ids: reached, nobody: access.admin || reached.length > 1, chats: viewer.chats },
  };
}

/** Limits a list to the people in view, on top of the rights that apply anyway. */
export const assignedWithin = (scope: Pick<Scope, "all" | "ids" | "nobody" | "branch">): { AND: object[] } => ({
  AND: [
    ...(scope.all ? [] : [{ OR: [{ assignedToId: { in: scope.ids } }, ...(scope.nobody ? [{ assignedToId: null }] : [])] }]),
    ...(scope.branch ? [scope.branch.records] : []),
  ],
});

export async function viewerOf(context: CrmContext): Promise<Viewer> {
  const member = await supportMember(context);
  const { workspaceId, access, workspace } = context;
  return { workspaceId, access, workspace, chats: member?.permissions.viewWorkload ?? false };
}
