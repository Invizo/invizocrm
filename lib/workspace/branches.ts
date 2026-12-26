import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { levelOf, type Access } from "@/lib/access/permissions";
import type { CrmContext } from "@/lib/access/context";
import { workspaceTx, type Tx, type WorkspaceDb } from "@/lib/db";
import { diff, recordChange } from "@/lib/history/record";
import { invalid, notFound } from "@/lib/http/errors";
import { toInternational } from "@/lib/records/values";
import { hoursSchema } from "@/lib/support/settings-schema";
import type { BusinessHours } from "@/lib/support/targets";

type Db = Tx | WorkspaceDb;
type By = Pick<CrmContext, "workspaceId" | "actor" | "workspace">;

export const branchInput = z.object({
  address: z.string().trim().max(300).nullable(),
  phone: z.string().trim().max(40).nullable(),
  /** Null: the hours of the workspace. */
  hours: hoursSchema.nullable(),
  websiteIds: z.array(z.number().int()).max(200),
  areas: z.array(z.string().trim().min(1).max(60)).max(200),
  isDefault: z.boolean(),
});

export type Branch = {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  hours: BusinessHours | null;
  websiteIds: number[];
  areas: string[];
  isDefault: boolean;
};

/** Every branch by name. Empty for an agency with one office. */
export async function readBranches(db: Db): Promise<Branch[]> {
  const found = await (db as Tx).branch.findMany({
    include: { team: { select: { name: true } } },
    orderBy: { team: { name: "asc" } },
  });
  return found.map((row) => ({
    ...{ id: row.teamId, name: row.team.name, address: row.address, phone: row.phone },
    ...{ hours: row.hours as BusinessHours | null, websiteIds: row.websiteIds, areas: row.areas, isDefault: row.isDefault },
  }));
}

export async function saveBranch(by: By, teamId: string, input: z.infer<typeof branchInput>): Promise<void> {
  const phone = input.phone ? toInternational(input.phone, by.workspace.country) : null;
  if (input.phone && !phone) throw invalid("Check the marked fields.", { phone: "Enter a phone number, with the country code." });
  const areas = [...new Set(input.areas.map((area) => area.toLowerCase()))];
  const websiteIds = [...new Set(input.websiteIds)];
  await workspaceTx(by.workspaceId, async (db) => {
    // Two admins at once must not leave two default branches, or none.
    await db.$executeRaw`SELECT 1 FROM "Workspace" WHERE "id" = ${by.workspaceId} FOR UPDATE`;
    const team = await db.team.findUnique({ where: { id: teamId } });
    if (!team) throw notFound("This team");
    if ((await db.website.count({ where: { id: { in: websiteIds } } })) !== websiteIds.length)
      throw notFound("One of these websites");
    const all = await readBranches(db);
    const others = all.filter((branch) => branch.id !== teamId);
    const before = all.find((branch) => branch.id === teamId) ?? null;
    const taken = (holds: (branch: Branch) => boolean) => others.find(holds)?.name;
    const area = areas.find((entry) => taken((branch) => branch.areas.includes(entry)));
    if (area)
      throw invalid("Check the marked fields.", {
        areas: `${taken((branch) => branch.areas.includes(area))} already serves "${area}".`,
      });
    const website = websiteIds.find((id) => taken((branch) => branch.websiteIds.includes(id)));
    if (website)
      throw invalid("Check the marked fields.", {
        websiteIds: `One of these websites belongs to ${taken((branch) => branch.websiteIds.includes(website))} already.`,
      });
    if (phone && taken((branch) => branch.phone === phone))
      throw invalid("Check the marked fields.", {
        phone: `${taken((branch) => branch.phone === phone)} has this number already.`,
      });
    // The first branch is the default, and the default stays until another one takes its place.
    const isDefault = input.isDefault || !others.some((branch) => branch.isDefault);
    if (isDefault) await db.branch.updateMany({ where: { teamId: { not: teamId } }, data: { isDefault: false } });
    const hours = input.hours as Prisma.InputJsonValue | null;
    const { Prisma: P } = await import("@prisma/client");
    const data = { ...{ address: input.address || null, phone, areas, websiteIds, isDefault }, hours: hours ?? P.DbNull };
    await db.branch.upsert({ where: { teamId }, create: { teamId, workspaceId: by.workspaceId, ...data }, update: data });
    const named = (branch: Omit<Branch, "id" | "name"> | null) => ({
      branch: Boolean(branch),
      address: branch?.address ?? null,
      phone: branch?.phone ?? null,
      hours: branch?.hours ? "Its own" : "Of the workspace",
      areas: branch?.areas ?? [],
      websites: branch?.websiteIds.length ?? 0,
      defaultBranch: branch?.isDefault ?? false,
    });
    const after = { address: input.address || null, phone, hours: input.hours, areas, websiteIds, isDefault };
    const changes = diff(named(before), named(after));
    if (Object.keys(changes).length)
      await recordChange(db, by.workspaceId, by.actor, "updated", { type: "team", id: teamId, label: team.name }, changes);
  });
}

/** The team stays, with its people and records. Another branch becomes the default when this one was. */
export async function endBranch(by: By, teamId: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    await db.$executeRaw`SELECT 1 FROM "Workspace" WHERE "id" = ${by.workspaceId} FOR UPDATE`;
    const branch = await db.branch.findUnique({ where: { teamId }, include: { team: { select: { name: true } } } });
    if (!branch) throw notFound("This branch");
    await db.branch.delete({ where: { teamId } });
    await passOnDefault(db);
    await recordChange(
      ...[db, by.workspaceId, by.actor, "updated" as const, { type: "team", id: teamId, label: branch.team.name }],
      { branch: { from: true, to: false } },
    );
  });
}

/** After a branch went: the first one by name takes what no other does. */
export async function passOnDefault(db: Tx): Promise<void> {
  const left = await readBranches(db);
  if (left.length && !left.some((branch) => branch.isDefault))
    await db.branch.update({ where: { teamId: left[0].id }, data: { isDefault: true } });
}

export type CameThrough = { websiteId?: number | null; number?: string | null };

/** The branch of a new enquiry: of its home, else of its area, else of the number or website, else the default one. */
export async function branchFor(
  db: Tx,
  { propertyId, areas = [], through }: { propertyId?: string | null; areas?: readonly string[]; through?: CameThrough },
): Promise<string | null> {
  const branches = await readBranches(db);
  if (!branches.length) return null;
  const property = propertyId
    ? await db.property.findFirst({ where: { id: propertyId }, select: { teamIds: true, area: true, city: true } })
    : null;
  const wanted = [property?.area, property?.city, ...areas].flatMap((area) => area?.trim().toLowerCase() || []);
  const found =
    branches.find((branch) => property?.teamIds.includes(branch.id)) ??
    wanted.map((area) => branches.find((branch) => branch.areas.includes(area))).find(Boolean) ??
    (through?.number ? branches.find((branch) => branch.phone === through.number) : undefined) ??
    (through?.websiteId ? branches.find((branch) => branch.websiteIds.includes(through.websiteId!)) : undefined) ??
    branches.find((branch) => branch.isDefault);
  return found?.id ?? null;
}

/** The hours of the branch each website belongs to. */
export async function branchHours(db: Pick<Tx, "branch">, websiteIds: number[]): Promise<Map<number, BusinessHours>> {
  if (!websiteIds.length) return new Map();
  const found = await db.branch.findMany({
    where: { websiteIds: { hasSome: websiteIds } },
    select: { websiteIds: true, hours: true },
  });
  return new Map(
    found.flatMap((row) => (row.hours ? row.websiteIds.map((id) => [id, row.hours as BusinessHours] as const) : [])),
  );
}

/** Branches a person may choose between in lists and results. Empty when there is nothing to choose. */
export async function branchChoices(db: Db, access: Access): Promise<{ id: string; name: string }[]> {
  const everything = access.admin || levelOf(access, "lead", "read") === "all";
  const seen = (await readBranches(db)).filter((branch) => everything || access.teamIds.includes(branch.id));
  return seen.length > 1 ? seen.map(({ id, name }) => ({ id, name })) : [];
}

export type BranchFilter = {
  /** For anything that carries teams: leads, contacts, homes, deals, calls and tasks. */
  records: { AND: object[] };
  tickets: Prisma.SupportTicketWhereInput;
};

/**
 * What belongs to one branch. Records of no branch belong to the default one. A record two branches share is counted
 * with the first of them, so that the branches add up; `shared` shows it with both, as a list should.
 */
export async function branchFilter(db: Db, branchId: string, { shared = false } = {}): Promise<BranchFilter> {
  const branches = await readBranches(db);
  const index = branches.findIndex((branch) => branch.id === branchId);
  if (index < 0) throw notFound("This branch");
  const all = branches.map((branch) => branch.id);
  const earlier = shared ? [] : all.slice(0, index);
  const mine = branches[index];
  const own: Prisma.LeadWhereInput = {
    AND: [{ teamIds: { has: branchId } }, ...(earlier.length ? [{ NOT: { teamIds: { hasSome: earlier } } }] : [])],
  };
  const none = { NOT: { teamIds: { hasSome: all } } };
  const noLead: Prisma.SupportTicketWhereInput = { OR: [{ leadId: null }, { lead: { is: none } }] };
  const noHome: Prisma.SupportTicketWhereInput = { OR: [{ propertyId: null }, { property: { is: none } }] };
  const numbers = branches.flatMap((branch) => branch.phone ?? []);
  const otherNumber: Prisma.SupportTicketWhereInput = {
    OR: [{ channelNumberId: null }, { channelNumber: { is: { number: { notIn: numbers } } } }],
  };
  return {
    records: { AND: [mine.isDefault ? { OR: [own, none] } : own] },
    tickets: {
      OR: [
        { lead: { is: own } },
        { AND: [noLead, { property: { is: own as Prisma.PropertyWhereInput } }] },
        {
          AND: [
            ...[noLead, noHome],
            {
              OR: [
                ...(mine.phone ? [{ channelNumber: { is: { number: mine.phone } } }] : []),
                { AND: [otherNumber, { websiteId: { in: mine.websiteIds } }] },
                ...(mine.isDefault
                  ? [{ AND: [otherNumber, { websiteId: { notIn: branches.flatMap((branch) => branch.websiteIds) } }] }]
                  : []),
              ],
            },
          ],
        },
      ],
    },
  };
}
