import type { Prisma } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { readRules } from "@/lib/access/context";
import type { RoleRules } from "@/lib/access/permissions";
import { roleRules } from "@/lib/access/role-rules";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { diff, recordChange } from "@/lib/history/record";
import { conflict, notFound } from "@/lib/http/errors";

type By = Pick<CrmContext, "workspaceId" | "actor">;
export const roleInput = z.object({ name: z.string().trim().min(1, "Enter a name.").max(80), rules: roleRules });
export type RoleRow = { id: string; name: string; rules: RoleRules; people: number; teams: number; baseline: boolean };

export async function listRoles(context: Pick<CrmContext, "workspaceId" | "workspace">): Promise<RoleRow[]> {
  const roles = await workspaceDb(context.workspaceId).role.findMany({
    orderBy: { name: "asc" },
    include: { _count: { select: { members: true, teams: true } } },
  });
  return roles.map((role) => ({
    id: role.id,
    name: role.name,
    rules: readRules(role),
    people: role._count.members,
    teams: role._count.teams,
    baseline: context.workspace.baselineRoleId === role.id,
  }));
}

const json = (rules: RoleRules) => ({
  records: rules.records as Prisma.InputJsonValue,
  permissions: rules.permissions as Prisma.InputJsonValue,
  fields: rules.fields as Prisma.InputJsonValue,
});

/** { "lead.read": "own", "permissions.export": true }, so the history names each changed right. */
function flat(rules: RoleRules): Record<string, unknown> {
  const found: Record<string, unknown> = {};
  for (const [type, rights] of Object.entries(rules.records)) {
    if (rights === "off") found[type] = "off";
    else for (const [action, value] of Object.entries(rights ?? {})) found[`${type} ${action}`] = value;
  }
  for (const [name, value] of Object.entries(rules.permissions)) found[name] = value;
  for (const [type, fields] of Object.entries(rules.fields))
    for (const [field, right] of Object.entries(fields ?? {}))
      for (const [action, value] of Object.entries(right)) found[`${type} ${field} ${action}`] = value;
  return found;
}

export async function saveRole(by: By, id: string | null, input: z.infer<typeof roleInput>): Promise<string> {
  return workspaceTx(by.workspaceId, async (tx) => {
    const same = await tx.role.findFirst({
      where: { name: { equals: input.name, mode: "insensitive" }, id: id ? { not: id } : undefined },
    });
    if (same) throw conflict("name_taken", "A role with this name exists.");
    const before = id ? await tx.role.findUnique({ where: { id } }) : null;
    if (id && !before) throw notFound("This role");
    const data = { name: input.name, ...json(input.rules) };
    const role = id
      ? await tx.role.update({ where: { id }, data })
      : await tx.role.create({ data: { workspaceId: by.workspaceId, ...data } });
    const was: Record<string, unknown> = before ? { name: before.name, ...flat(readRules(before)) } : {};
    const is: Record<string, unknown> = { name: role.name, ...flat(input.rules) };
    const changes = diff(was, is, [...new Set([...Object.keys(was), ...Object.keys(is)])]);
    if (Object.keys(changes).length)
      await recordChange(
        tx,
        by.workspaceId,
        by.actor,
        id ? "updated" : "created",
        { type: "role", id: role.id, label: role.name },
        changes,
      );
    return role.id;
  });
}

export async function deleteRole(by: By, id: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (tx) => {
    const role = await tx.role.findUnique({ where: { id } });
    if (!role) throw notFound("This role");
    await tx.workspace.updateMany({ where: { id: by.workspaceId, baselineRoleId: id }, data: { baselineRoleId: null } });
    await tx.role.delete({ where: { id } });
    await recordChange(tx, by.workspaceId, by.actor, "deleted", { type: "role", id, label: role.name });
  });
}

export const accessInput = z.object({ baselineRoleId: z.string().nullable(), removeCreated: z.boolean() });

/** Baseline role for everyone, and whether people may delete what they just created. */
export async function saveAccessSettings(by: By, input: z.infer<typeof accessInput>): Promise<void> {
  await workspaceTx(by.workspaceId, async (tx) => {
    const names = new Map((await tx.role.findMany({ select: { id: true, name: true } })).map((role) => [role.id, role.name]));
    if (input.baselineRoleId && !names.has(input.baselineRoleId)) throw notFound("This role");
    const before = await tx.workspace.findUniqueOrThrow({ where: { id: by.workspaceId } });
    const named = (row: z.infer<typeof accessInput>) => ({
      baselineRole: row.baselineRoleId ? names.get(row.baselineRoleId) : null,
      removeCreated: row.removeCreated,
    });
    const changes = diff(named(before), named(input));
    if (Object.keys(changes).length === 0) return;
    await tx.workspace.update({ where: { id: by.workspaceId }, data: input });
    await recordChange(
      tx,
      by.workspaceId,
      by.actor,
      "settings",
      { type: "workspace", id: by.workspaceId, label: before.name },
      changes,
    );
  });
}
