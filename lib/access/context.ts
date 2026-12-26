import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { CompanySignIn, MemberKind, Session, SignInRules, User, Workspace } from "@prisma/client";
import { auth } from "@/lib/auth/server";
import { mayComeFrom, rulesOf } from "@/lib/auth/rules";
import { mergeRoles, type Access, type RoleRules } from "@/lib/access/permissions";
import { roleRules } from "@/lib/access/role-rules";
import { systemDb, workspaceDb, type WorkspaceDb } from "@/lib/db";
import type { Actor } from "@/lib/history/record";
import { addressOf } from "@/lib/security/rate-limit";

export type CrmContext = {
  user: Pick<User, "id" | "name" | "email" | "image" | "locale" | "twoFactorEnabled">;
  workspace: Workspace;
  workspaceId: string;
  kind: MemberKind;
  access: Access;
  /** Who is written into the history. While an admin is logged in as someone else, both names. */
  actor: Actor;
  /** Set while an admin sees the workspace as this person. */
  acting: { adminName: string; until: Date } | null;
  /** The account belongs to the company's sign-in system or to someone else, so name and password are not changed here. */
  accountLocked: boolean;
  /** This session cannot move to another workspace of the person. */
  onlyThisWorkspace: boolean;
  defaultTeamId: string | null;
  db: WorkspaceDb;
};

export type ContextResult =
  | { state: "signed_out" }
  | { state: "no_workspace"; userId: string }
  | { state: "needs_two_step"; userId: string }
  | { state: "address_refused"; address: string | null; workspaceId: string; workspaceName: string }
  | { state: "company_only"; workspaceId: string; workspaceName: string; workspaceSlug: string }
  | { state: "ok"; context: CrmContext };

/** What the session row says about this request. Tests and scripts leave it out. */
export type SessionFacts = Pick<
  Session,
  "id" | "method" | "onlyWorkspaceId" | "actingAsId" | "actingUntil" | "createdAt" | "lastSeenAt"
> & { address: string | null };

const HOUR = 3_600_000;
const SEEN_EVERY = 5 * 60_000;

/** Roles as stored, read leniently: a damaged role gives nothing instead of stopping everyone. */
export function readRules(role: { records: unknown; permissions: unknown; fields: unknown }): RoleRules {
  const found = roleRules.safeParse({ records: role.records, permissions: role.permissions, fields: role.fields });
  return found.success ? found.data : { records: {}, permissions: {}, fields: {} };
}

export type RoleSource = {
  roleId: string;
  roleName: string;
  rules: RoleRules;
  through: "person" | "baseline" | { team: string };
};

/** Every role that applies to a person, with the way it reached them. */
export async function rolesOf(workspace: Pick<Workspace, "id" | "baselineRoleId">, userId: string): Promise<RoleSource[]> {
  const db = workspaceDb(workspace.id);
  const [own, teams, baseline] = await Promise.all([
    db.memberRole.findMany({ where: { membership: { userId } }, include: { role: true } }),
    db.teamRole.findMany({
      where: { team: { members: { some: { userId } } } },
      include: { role: true, team: { select: { name: true } } },
    }),
    workspace.baselineRoleId ? db.role.findUnique({ where: { id: workspace.baselineRoleId } }) : null,
  ]);
  const source = (
    role: { id: string; name: string; records: unknown; permissions: unknown; fields: unknown },
    through: RoleSource["through"],
  ): RoleSource => ({
    roleId: role.id,
    roleName: role.name,
    rules: readRules(role),
    through,
  });
  return [
    ...own.map((entry) => source(entry.role, "person")),
    ...teams.map((entry) => source(entry.role, { team: entry.team.name })),
    ...(baseline ? [source(baseline, "baseline")] : []),
  ];
}

export async function loadAccess(
  workspace: Pick<Workspace, "id" | "baselineRoleId" | "removeCreated">,
  userId: string,
  kind: MemberKind,
): Promise<Access> {
  const [roles, members] = await Promise.all([
    kind === "ADMIN" ? [] : rolesOf(workspace, userId),
    workspaceDb(workspace.id).teamMember.findMany({
      where: { team: { members: { some: { userId } } } },
      select: { userId: true, teamId: true },
    }),
  ]);
  return {
    userId,
    admin: kind === "ADMIN",
    rights: mergeRoles(roles.map((role) => role.rules)),
    teamIds: [...new Set(members.map((member) => member.teamId))],
    teamUserIds: [...new Set([userId, ...members.map((member) => member.userId)])],
    removeCreated: workspace.removeCreated,
  };
}

type Rich = Workspace & { signInRules: SignInRules | null; companySignIn: CompanySignIn | null };

export async function buildContext(
  userId: string,
  wantedWorkspaceId: string | null,
  session?: SessionFacts,
): Promise<ContextResult> {
  const user = await systemDb().user.findUnique({
    where: { id: userId },
    include: {
      memberships: {
        where: { deactivatedAt: null, workspaceId: session?.onlyWorkspaceId ?? undefined },
        include: { workspace: { include: { signInRules: true, companySignIn: true } } },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!user) return { state: "signed_out" };
  const membership = user.memberships.find((entry) => entry.workspaceId === wantedWorkspaceId) ?? user.memberships[0];
  if (!membership) return { state: "no_workspace", userId };
  const { signInRules, companySignIn, ...workspace } = membership.workspace as Rich;
  const rules = rulesOf(signInRules);
  const now = Date.now();

  if (session) {
    const over = (limit: number | null, since: Date) => limit !== null && now - since.getTime() > limit * HOUR;
    if (over(rules.sessionHours, session.createdAt) || over(rules.idleHours, session.lastSeenAt)) {
      await systemDb().session.deleteMany({ where: { id: session.id } });
      return { state: "signed_out" };
    }
    if (!mayComeFrom(rules, userId, session.address))
      return { state: "address_refused", address: session.address, workspaceId: workspace.id, workspaceName: workspace.name };
    if (
      companySignIn?.enabled &&
      companySignIn.adminsOnlyPassword &&
      session.method === "PASSWORD" &&
      membership.kind !== "ADMIN"
    )
      return { state: "company_only", workspaceId: workspace.id, workspaceName: workspace.name, workspaceSlug: workspace.slug };
    if (now - session.lastSeenAt.getTime() > SEEN_EVERY || wantedWorkspaceId !== workspace.id)
      await systemDb().session.updateMany({
        where: { id: session.id },
        data: { lastSeenAt: new Date(), workspaceId: workspace.id },
      });
  }
  // With OpenID Connect the provider asks for its own second step.
  if (rules.requireTwoStep && !user.twoFactorEnabled && session?.method !== "OIDC") return { state: "needs_two_step", userId };

  let person: User = user;
  let seen = membership as Pick<typeof membership, "kind" | "defaultTeamId">;
  let acting: CrmContext["acting"] = null;
  if (session?.actingAsId && session.actingUntil && session.actingUntil.getTime() > now && membership.kind === "ADMIN") {
    // Checked on every request, so deactivating or promoting the person ends the view.
    const target = await systemDb().membership.findFirst({
      where: { workspaceId: workspace.id, userId: session.actingAsId, kind: "REGULAR", deactivatedAt: null },
      include: { user: true },
    });
    if (target) {
      person = target.user;
      seen = target;
      acting = { adminName: user.name, until: session.actingUntil };
    }
  }
  const { id, name, email, image, locale, twoFactorEnabled } = person;
  return {
    state: "ok",
    context: {
      user: { id, name, email, image, locale, twoFactorEnabled },
      workspace,
      workspaceId: workspace.id,
      kind: seen.kind,
      access: await loadAccess(workspace, id, seen.kind),
      actor: { kind: "PERSON", id: user.id, name: acting ? `${user.name} as ${name}` : name },
      acting,
      accountLocked: acting !== null || (session !== undefined && session.method !== "PASSWORD"),
      onlyThisWorkspace: acting !== null || Boolean(session?.onlyWorkspaceId),
      defaultTeamId: seen.defaultTeamId,
      db: workspaceDb(workspace.id),
    },
  };
}

/** The session behind this request, with the fields InvizoCRM added to it. */
export const readSession = cache(async (): Promise<(SessionFacts & { userId: string; workspaceId: string | null }) | null> => {
  const found = await headers();
  const session = await auth().api.getSession({ headers: found, query: { disableCookieCache: true } });
  if (!session) return null;
  const row = await systemDb().session.findUnique({ where: { id: session.session.id } });
  return row ? { ...row, address: addressOf(found) } : null;
});

/** The signed-in person of this request, read from the database once per request. */
export const readContext = cache(async (): Promise<ContextResult> => {
  const session = await readSession();
  return session ? buildContext(session.userId, session.workspaceId, session) : { state: "signed_out" };
});

export const ENTRY_PAGES = {
  signed_out: "/sign-in",
  no_workspace: "/no-workspace",
  needs_two_step: "/two-step/set-up",
  address_refused: "/no-workspace",
  company_only: "/no-workspace",
} as const;

/** For pages: sends people who cannot continue to the page that helps them. */
export async function getCrmContext(): Promise<CrmContext> {
  const result = await readContext();
  if (result.state === "ok") return result.context;
  redirect(ENTRY_PAGES[result.state]);
}
