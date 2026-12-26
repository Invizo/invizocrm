import type { Prisma } from "@prisma/client";
import { cache } from "react";
import { workspaceDb, workspaceTx } from "@/lib/db";
import {
  SUPPORT_LEVELS,
  cleanOverrides,
  roleCapabilities,
  supportPermissions,
  type RoleOverrides,
  type SupportLevel,
} from "@/lib/support/permissions";
import { decideRoleEdit, type RoleEditor } from "@/lib/support/team-rules";

async function readOverrides(workspaceId: string): Promise<RoleOverrides> {
  const rows = await workspaceDb(workspaceId).supportRoleSetting.findMany({
    where: { workspaceId },
    select: { level: true, overrides: true },
  });
  // Stored values pass the same filter as new ones, so a capability removed from the code is ignored, not trusted.
  return cleanOverrides(Object.fromEntries(rows.map((row) => [row.level, row.overrides])));
}

/** The workspace's own capability table. Read once per server render. */
export const loadRoleOverrides = cache(readOverrides);

/** What a member may do in support in this workspace. Routes and pages call this; a failed read is an error, never a fallback to the built-in set. */
export async function supportPermissionsFor(workspaceId: string, level: SupportLevel | null, isAdmin = false) {
  return supportPermissions(level, isAdmin, await loadRoleOverrides(workspaceId));
}

/** Replaces the given levels' choices; a level with nothing left differing from the built-in set loses its row. */
export async function saveRoleOverrides(
  workspaceId: string,
  userId: string,
  next: RoleOverrides,
  levels: readonly SupportLevel[] = SUPPORT_LEVELS,
) {
  const clean = cleanOverrides(next);
  await workspaceTx(workspaceId, async (tx) => {
    for (const level of levels) {
      const overrides = clean[level] as Prisma.InputJsonValue | undefined;
      if (!overrides) await tx.supportRoleSetting.deleteMany({ where: { workspaceId, level } });
      else
        await tx.supportRoleSetting.upsert({
          where: { workspaceId_level: { workspaceId, level } },
          create: { workspaceId, level, overrides, updatedByUserId: userId },
          update: { overrides, updatedByUserId: userId },
        });
    }
  });
  return readOverrides(workspaceId);
}

/** A save of the capability table by a member: judged against the workspace's current table, then stored. A level sent empty goes back to its built-in set. */
export async function editRoleCapabilities(editor: RoleEditor & { workspaceId: string; userId: string }, next: unknown) {
  // Read fresh, not through the render cache: the decision depends on what is stored right now.
  const decision = decideRoleEdit(editor, await readOverrides(editor.workspaceId), next);
  if (!decision.ok) return decision;
  const saved = await saveRoleOverrides(editor.workspaceId, editor.userId, decision.overrides, decision.levels);
  return { ok: true as const, capabilities: roleCapabilities(saved) };
}
