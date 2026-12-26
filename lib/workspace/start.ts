import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { STARTING_ROLES } from "@/lib/access/permissions";
import type { Tx } from "@/lib/db";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { recordChange } from "@/lib/history/record";

export type NewWorkspace = {
  name: string;
  adminId: string;
  adminName: string;
  timeZone: string;
  country: string;
  currency: string;
  areaUnit: string;
  weekStart?: number;
  postalCodeFirst?: boolean;
  /** Always adds a mark to the address name, for many workspaces of one name that start at the same moment. */
  manyOfOneName?: boolean;
};

const slugOf = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "workspace";

/** Creates a workspace with its first admin and what every workspace starts with. Runs in the caller's transaction. */
export async function startWorkspace(tx: Tx, input: NewWorkspace): Promise<string> {
  const base = slugOf(input.name);
  const taken = input.manyOfOneName || (await tx.workspace.findUnique({ where: { slug: base } }));
  const slug = taken ? `${base}-${randomBytes(3).toString("hex")}` : base;
  const { name, timeZone, country, currency, areaUnit, weekStart, postalCodeFirst } = input;
  const workspace = await tx.workspace.create({
    data: { name: name.trim(), slug, timeZone, country, currency, areaUnit, weekStart, postalCodeFirst },
  });
  await tx.membership.create({ data: { workspaceId: workspace.id, userId: input.adminId, kind: "ADMIN" } });
  await tx.role.createMany({
    data: STARTING_ROLES.map(({ name: roleName, rules }) => ({
      workspaceId: workspace.id,
      name: roleName,
      records: rules.records as Prisma.InputJsonValue,
      permissions: rules.permissions as Prisma.InputJsonValue,
      fields: rules.fields as Prisma.InputJsonValue,
    })),
  });
  await addStartingPipelines(tx, workspace.id);
  await recordChange(tx, workspace.id, { kind: "PERSON", id: input.adminId, name: input.adminName }, "created", {
    type: "workspace",
    id: workspace.id,
    label: workspace.name,
  });
  return workspace.id;
}
