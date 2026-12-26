import type { MemberKind, SupportLevel } from "@prisma/client";
import { hashPassword } from "better-auth/crypto";
import { buildContext, type ContextResult, type CrmContext } from "@/lib/access/context";
import { STARTING_ROLES, type RoleRules } from "@/lib/access/permissions";
import { systemDb } from "@/lib/db";
import type { Browser } from "@/tests/support/browser";

export const PASSWORD = "correct horse battery";
let counter = 0;
export const stamp = () => `${process.pid}-${Date.now()}-${(counter += 1)}`;

export async function makeWorkspace(name = "Test agency", extra: Record<string, unknown> = {}): Promise<string> {
  return (await systemDb().workspace.create({ data: { name, slug: `t-${stamp()}`, ...extra } })).id;
}

export async function makeRole(workspaceId: string, name: string, rules?: Partial<RoleRules>): Promise<string> {
  const found = rules ?? STARTING_ROLES.find((role) => role.name === name)?.rules;
  const data = { workspaceId, name: `${name} ${stamp()}`, records: {}, permissions: {}, fields: {}, ...(found as object) };
  return (await systemDb().role.create({ data })).id;
}

export async function makeTeam(
  workspaceId: string,
  name: string,
  userIds: string[] = [],
  roleIds: string[] = [],
): Promise<string> {
  const team = await systemDb().team.create({ data: { workspaceId, name: `${name} ${stamp()}` } });
  await systemDb().teamMember.createMany({ data: userIds.map((userId) => ({ workspaceId, teamId: team.id, userId })) });
  await systemDb().teamRole.createMany({ data: roleIds.map((roleId) => ({ workspaceId, teamId: team.id, roleId })) });
  return team.id;
}

let passwordHash: Promise<string> | undefined;
type Person = { name?: string; password?: boolean; roleIds?: string[]; email?: string; supportLevel?: SupportLevel | null };

export async function makePerson(workspaceId: string, kind: MemberKind = "REGULAR", person: Person = {}): Promise<string> {
  const { name = `${kind.toLowerCase()} person`, email = `p-${stamp()}@example.com`, roleIds = [] } = person;
  const user = await systemDb().user.create({ data: { name, email, emailVerified: true } });
  if (person.password) {
    passwordHash ??= hashPassword(PASSWORD);
    await systemDb().account.create({
      data: { userId: user.id, accountId: user.id, providerId: "credential", password: await passwordHash },
    });
  }
  await join(workspaceId, user.id, kind, roleIds, person.supportLevel ?? null);
  return user.id;
}

export async function join(
  workspaceId: string,
  userId: string,
  kind: MemberKind = "REGULAR",
  roleIds: string[] = [],
  supportLevel: SupportLevel | null = null,
): Promise<void> {
  const member = await systemDb().membership.create({ data: { workspaceId, userId, kind, supportLevel } });
  await systemDb().memberRole.createMany({ data: roleIds.map((roleId) => ({ workspaceId, membershipId: member.id, roleId })) });
}

export async function contextOf(userId: string, workspaceId: string): Promise<CrmContext> {
  const result = await buildContext(userId, workspaceId);
  if (result.state !== "ok") throw new Error(`No context: ${result.state}`);
  return result.context;
}

export async function sessionOf(browser: Browser) {
  const id = (await browser.session())?.session.id;
  return id ? systemDb().session.findUnique({ where: { id } }) : null;
}

/** What a page of the app would find for this browser. */
export async function visit(browser: Browser, address: string | null = "198.51.100.7"): Promise<ContextResult> {
  const session = await sessionOf(browser);
  return session ? buildContext(session.userId, session.workspaceId, { ...session, address }) : { state: "signed_out" };
}

/** Deletes test workspaces with everything in them, and people left without one. */
export async function removeWorkspaces(...ids: string[]): Promise<void> {
  const members = await systemDb().membership.findMany({ where: { workspaceId: { in: ids } }, select: { userId: true } });
  await systemDb().workspace.deleteMany({ where: { id: { in: ids } } });
  await systemDb().user.deleteMany({ where: { id: { in: members.map((member) => member.userId) }, memberships: { none: {} } } });
}
