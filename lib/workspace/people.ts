import type { MemberKind } from "@prisma/client";
import { z } from "zod";
import { rolesOf, type CrmContext } from "@/lib/access/context";
import {
  LEVEL_ACTIONS,
  mergeRoles,
  REACH_PERMISSIONS,
  RECORD_TYPES,
  SWITCH_PERMISSIONS,
  type RoleRules,
} from "@/lib/access/permissions";
import { newToken } from "@/lib/auth/tokens";
import { systemDb, workspaceTx, type Tx } from "@/lib/db";
import { diff, recordChange } from "@/lib/history/record";
import { conflict, invalid, notFound } from "@/lib/http/errors";
import { mailBody } from "@/lib/mail/layout";
import { sendMail } from "@/lib/mail/send";
import { settings } from "@/lib/settings/env";
import { endSupportWork } from "@/lib/support/team";

type By = Pick<CrmContext, "workspaceId" | "actor">;

export const membershipInput = z.object({
  kind: z.enum(["ADMIN", "REGULAR"]),
  roleIds: z.array(z.string()).max(50),
  teamIds: z.array(z.string()).max(100),
  defaultTeamId: z.string().nullable(),
});
export type MembershipInput = z.infer<typeof membershipInput>;

/** Locks the workspace's admins for this transaction, so two admins cannot demote each other at the same time. */
async function assertAnotherAdmin(tx: Tx, userId: string): Promise<void> {
  const admins = await tx.$queryRaw<{ userId: string }[]>`
    SELECT "userId" FROM "Membership" WHERE "kind" = 'ADMIN' AND "deactivatedAt" IS NULL FOR UPDATE`;
  if (!admins.some((admin) => admin.userId !== userId))
    throw conflict("last_admin", "This is the only admin. Make someone else admin first.");
}

const shape = {
  user: { select: { name: true, email: true, twoFactorEnabled: true } },
  roles: { select: { role: { select: { id: true, name: true } } } },
  defaultTeam: { select: { name: true } },
} as const;

async function findMember(tx: Tx, userId: string) {
  const member = await tx.membership.findFirst({ where: { userId }, include: shape });
  if (!member) throw notFound("This person");
  return member;
}

/** Ids come from the browser, so they are looked up in this workspace before they are saved. */
export async function assertRoles(tx: Tx, ids: string[]): Promise<string[]> {
  const wanted = [...new Set(ids)];
  if ((await tx.role.count({ where: { id: { in: wanted } } })) !== wanted.length) throw notFound("One of these roles");
  return wanted;
}
export async function assertTeams(tx: Tx, ids: string[], defaultTeamId: string | null): Promise<string[]> {
  const wanted = [...new Set(ids)];
  if ((await tx.team.count({ where: { id: { in: wanted } } })) !== wanted.length) throw notFound("One of these teams");
  if (defaultTeamId && !wanted.includes(defaultTeamId))
    throw invalid("The default team must be one of the person's teams.", { defaultTeamId: "Choose one of the person's teams." });
  return wanted;
}

/** Writes roles and teams of a member. Also used when an invitation is accepted. */
export async function applyMembership(
  tx: Tx,
  workspaceId: string,
  member: { id: string; userId: string },
  input: Omit<MembershipInput, "kind">,
): Promise<void> {
  const { id: membershipId, userId } = member;
  await tx.memberRole.deleteMany({ where: { membershipId } });
  await tx.memberRole.createMany({ data: input.roleIds.map((roleId) => ({ workspaceId, membershipId, roleId })) });
  await tx.teamMember.deleteMany({ where: { workspaceId, userId, teamId: { notIn: input.teamIds } } });
  await tx.teamMember.createMany({
    data: input.teamIds.map((teamId) => ({ workspaceId, teamId, userId })),
    skipDuplicates: true,
  });
  await tx.membership.update({ where: { id: membershipId }, data: { defaultTeamId: input.defaultTeamId } });
}

export async function changePerson(by: By, userId: string, input: MembershipInput): Promise<void> {
  await workspaceTx(by.workspaceId, async (tx) => {
    const named = async () => {
      const member = await findMember(tx, userId);
      const teams = await tx.team.findMany({
        where: { members: { some: { userId } } },
        select: { name: true },
        orderBy: { name: "asc" },
      });
      return {
        member,
        facts: {
          kind: member.kind.toLowerCase(),
          roles: member.roles.map((entry) => entry.role.name).sort(),
          teams: teams.map((team) => team.name),
          defaultTeam: member.defaultTeam?.name ?? null,
        },
      };
    };
    const before = await named();
    if (before.member.kind === "ADMIN" && input.kind !== "ADMIN") await assertAnotherAdmin(tx, userId);
    const roleIds = await assertRoles(tx, input.roleIds);
    const teamIds = await assertTeams(tx, input.teamIds, input.defaultTeamId);
    await tx.membership.update({ where: { id: before.member.id }, data: { kind: input.kind } });
    await applyMembership(tx, by.workspaceId, before.member, { roleIds, teamIds, defaultTeamId: input.defaultTeamId });
    const changes = diff(before.facts, (await named()).facts);
    if (Object.keys(changes).length)
      await recordChange(
        tx,
        by.workspaceId,
        by.actor,
        "updated",
        { type: "person", id: userId, label: before.member.user.name },
        changes,
      );
  });
}

/** A deactivated person keeps their records and history but is signed out of this workspace at once. */
export async function setActive(by: By, userId: string, active: boolean): Promise<void> {
  await workspaceTx(by.workspaceId, async (tx) => {
    const member = await findMember(tx, userId);
    if ((member.deactivatedAt === null) === active) return;
    if (!active && member.kind === "ADMIN") await assertAnotherAdmin(tx, userId);
    await tx.membership.update({ where: { id: member.id }, data: { deactivatedAt: active ? null : new Date() } });
    if (!active) await endSupportWork(tx, by.workspaceId, userId);
    await recordChange(tx, by.workspaceId, by.actor, active ? "reactivated" : "deactivated", {
      type: "person",
      id: userId,
      label: member.user.name,
    });
  });
  if (!active)
    await systemDb().session.deleteMany({ where: { userId, OR: [{ workspaceId: by.workspaceId }, { workspaceId: null }] } });
}

const RESET_HOURS = 24;

/** Emails a link for a new password. The admin never sees it, and it works although recovery is turned off. */
export async function sendPasswordLink(by: By, userId: string): Promise<void> {
  const { token } = newToken();
  const member = await workspaceTx(by.workspaceId, async (tx) => {
    const found = await findMember(tx, userId);
    if (found.deactivatedAt) throw conflict("deactivated", "This person is deactivated. Reactivate them first.");
    await recordChange(tx, by.workspaceId, by.actor, "password_link", { type: "person", id: userId, label: found.user.name });
    return found;
  });
  await systemDb().verification.create({
    data: { identifier: `reset-password:${token}`, value: userId, expiresAt: new Date(Date.now() + RESET_HOURS * 3_600_000) },
  });
  // By the server's own way, not the workspace's: the account may belong to other workspaces too, and whoever runs this
  // workspace's email service could read the link there.
  await sendMail({
    to: member.user.email,
    subject: "Choose a new InvizoCRM password",
    ...mailBody({
      title: "Choose a new password",
      paragraphs: [
        `${by.actor.name} sent you this link. It works once, for ${RESET_HOURS} hours. Your current password works until you choose a new one.`,
      ],
      action: { label: "Choose a new password", url: `${settings().APP_URL}/reset-password?token=${token}` },
      footer: `Sent by InvizoCRM at ${settings().APP_URL}`,
    }),
  });
}

/** For someone who lost their phone. */
export async function turnOffTwoStep(by: By, userId: string): Promise<void> {
  const elsewhere = await systemDb().membership.count({
    where: { userId, deactivatedAt: null, workspaceId: { not: by.workspaceId } },
  });
  if (elsewhere > 0)
    throw conflict(
      "other_workspaces",
      "This person also belongs to another workspace, so only they can turn it off. They can use a recovery code.",
    );
  const member = await workspaceTx(by.workspaceId, async (tx) => {
    const found = await findMember(tx, userId);
    if (!found.user.twoFactorEnabled) throw conflict("already_off", "Two-step sign-in is already off.");
    await recordChange(tx, by.workspaceId, by.actor, "two_step_off", { type: "person", id: userId, label: found.user.name });
    return found;
  });
  await systemDb().$transaction([
    systemDb().twoFactor.deleteMany({ where: { userId } }),
    systemDb().user.update({ where: { id: userId }, data: { twoFactorEnabled: false } }),
  ]);
  await sendMail({
    to: member.user.email,
    subject: "Two-step sign-in was turned off",
    ...mailBody({
      title: "Two-step sign-in was turned off",
      paragraphs: [
        `${by.actor.name} turned it off for your account, so your password alone opens it now.`,
        "Turn it on again under Settings, My account. If you did not ask for this, tell your agency.",
      ],
      footer: `Sent by InvizoCRM at ${settings().APP_URL}`,
    }),
  });
}

export type PersonRow = {
  id: string;
  name: string;
  kind: MemberKind;
  active: boolean;
  email?: string;
  twoStep?: boolean;
  roleIds?: string[];
  teamIds?: string[];
  defaultTeamId?: string | null;
};
export type InvitationRow = { id: string; email: string; kind: MemberKind; expiresAt: string; expired: boolean };

/** Everyone in the workspace. Regular users get only names, for choosing and reading. */
export async function listPeople(context: CrmContext): Promise<{ people: PersonRow[]; invitations: InvitationRow[] }> {
  const { admin } = context.access;
  const [members, teams, invitations] = await Promise.all([
    context.db.membership.findMany({
      where: admin ? {} : { deactivatedAt: null },
      include: { user: true, roles: true },
      orderBy: { user: { name: "asc" } },
    }),
    admin ? context.db.teamMember.findMany() : [],
    admin
      ? context.db.invitation.findMany({ where: { acceptedAt: null, cancelledAt: null }, orderBy: { createdAt: "desc" } })
      : [],
  ]);
  return {
    people: members.map((member) => ({
      id: member.userId,
      name: member.user.name,
      kind: member.kind,
      active: member.deactivatedAt === null,
      ...(admin && {
        email: member.user.email,
        twoStep: member.user.twoFactorEnabled,
        roleIds: member.roles.map((entry) => entry.roleId),
        teamIds: teams.filter((entry) => entry.userId === member.userId).map((entry) => entry.teamId),
        defaultTeamId: member.defaultTeamId,
      }),
    })),
    invitations: invitations.map(({ id, email, kind, expiresAt }) => ({
      id,
      email,
      kind,
      expiresAt: expiresAt.toISOString(),
      expired: expiresAt <= new Date(),
    })),
  };
}

export type AccessLine = { name: string; value: string; from: string[] };
export type AccessReport = {
  admin: boolean;
  records: { type: string; rights: AccessLine[] }[];
  permissions: AccessLine[];
  fields: AccessLine[];
};

/** What a person may do and which role gives it, for the "Access" view. */
export async function explainAccess(context: CrmContext, userId: string): Promise<AccessReport> {
  const member = await context.db.membership.findFirst({ where: { userId } });
  if (!member) throw notFound("This person");
  if (member.kind === "ADMIN") return { admin: true, records: [], permissions: [], fields: [] };
  const roles = await rolesOf(context.workspace, userId);
  const merged = mergeRoles(roles.map((role) => role.rules));
  const words = (value: unknown) => (value === true ? "yes" : value === false || value === undefined ? "no" : String(value));
  // A role is named when it alone would give the same right.
  const givenBy = (value: string, read: (rules: RoleRules) => unknown) =>
    value === "no"
      ? []
      : [
          ...new Set(
            roles
              .filter((role) => words(read(role.rules)) === value)
              .map((role) =>
                role.through === "person"
                  ? role.roleName
                  : role.through === "baseline"
                    ? `${role.roleName} (baseline)`
                    : `${role.roleName} (team ${role.through.team})`,
              ),
          ),
        ];
  const line = (name: string, value: unknown, read: (rules: RoleRules) => unknown): AccessLine => ({
    name,
    value: words(value),
    from: givenBy(words(value), read),
  });
  return {
    admin: false,
    records: RECORD_TYPES.map((type) => ({
      type,
      rights: (["create", ...LEVEL_ACTIONS] as const).map((action) =>
        line(action, merged.records[type][action], (rules) => {
          const rights = rules.records[type];
          return rights && rights !== "off" ? rights[action] : undefined;
        }),
      ),
    })),
    permissions: [...REACH_PERMISSIONS, ...SWITCH_PERMISSIONS].map((name) =>
      line(name, merged.permissions[name], (rules) => rules.permissions[name]),
    ),
    fields: Object.entries(merged.fields).flatMap(([type, fields]) =>
      Object.entries(fields ?? {})
        .filter(([, right]) => right.read === false || right.edit === false)
        .map(([field, right]) => ({
          name: `${type} ${field}`,
          value: right.read === false ? "hidden" : "read_only",
          from: roles.filter((role) => role.rules.fields[type as "lead"]?.[field]).map((role) => role.roleName),
        })),
    ),
  };
}
