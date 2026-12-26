import type { Invitation } from "@prisma/client";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { passwordProblem } from "@/lib/auth/password";
import { rulesOf } from "@/lib/auth/rules";
import { hashToken, newToken, normalEmail } from "@/lib/auth/tokens";
import { emailLockedMinutes, recordSignInFailure } from "@/lib/auth/lockout";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { recordChange, type Actor } from "@/lib/history/record";
import { ApiError, conflict, invalid } from "@/lib/http/errors";
import { mailBody } from "@/lib/mail/layout";
import { sendMail } from "@/lib/mail/send";
import { settings } from "@/lib/settings/env";
import { applyMembership, assertRoles, assertTeams, type MembershipInput } from "@/lib/workspace/people";
import { startWorkspace } from "@/lib/workspace/start";

/** The only three ways to get an account: the first admin's link, public sign-up when it is on, an invitation. */

const HOUR = 3_600_000;
export const INVITATION_HOURS = 72;
export const SETUP_HOURS = 24;

export const goneLink = () => new ApiError(410, "link_gone", "This link no longer works. It was used, replaced or is too old.");

async function checkPassword(password: string, email: string, workspaceId?: string): Promise<void> {
  const rules = rulesOf(workspaceId ? await systemDb().signInRules.findUnique({ where: { workspaceId } }) : null);
  const problem = passwordProblem(password, email, rules);
  if (problem) throw invalid(problem, { password: problem });
}

/** Creates the person with a password. The email counts as confirmed: the link was sent to it or shown on the server. */
async function createPerson(tx: Tx, person: { name: string; email: string; passwordHash: string }): Promise<string> {
  const user = await tx.user.create({ data: { name: person.name.trim(), email: person.email, emailVerified: true } });
  await tx.account.create({
    data: { userId: user.id, accountId: user.id, providerId: "credential", password: person.passwordHash },
  });
  return user.id;
}

export async function adminExists(): Promise<boolean> {
  return (await systemDb().membership.count({ where: { kind: "ADMIN" } })) > 0;
}

/** Link for the first admin. Null once an admin exists. A new link replaces an earlier unused one. */
export async function createSetupLink(): Promise<string | null> {
  if (await adminExists()) return null;
  const { token, tokenHash } = newToken();
  await systemDb().$transaction([
    systemDb().setupLink.deleteMany({ where: { email: null, usedAt: null } }),
    systemDb().setupLink.create({ data: { tokenHash, expiresAt: new Date(Date.now() + SETUP_HOURS * HOUR) } }),
  ]);
  return `${settings().APP_URL}/setup?token=${token}`;
}

/** Public sign-up: sends a link that proves the address. Says the same for a known and an unknown email. */
export async function requestSignUp(rawEmail: string): Promise<void> {
  if (!settings().PUBLIC_SIGN_UP) throw new ApiError(403, "sign_up_off", "New accounts are by invitation only.");
  const email = normalEmail(rawEmail);
  const footer = `Sent by InvizoCRM at ${settings().APP_URL}`;
  if (await systemDb().user.findUnique({ where: { email } })) {
    await sendMail({
      to: email,
      subject: "You already have an InvizoCRM account",
      ...mailBody({
        title: "You already have an account",
        paragraphs: ["Someone, probably you, tried to sign up with this email. Sign in instead."],
        action: { label: "Sign in", url: `${settings().APP_URL}/sign-in` },
        footer,
      }),
    });
    return;
  }
  const { token, tokenHash } = newToken();
  await systemDb().setupLink.deleteMany({ where: { email, usedAt: null } });
  await systemDb().setupLink.create({ data: { email, tokenHash, expiresAt: new Date(Date.now() + SETUP_HOURS * HOUR) } });
  await sendMail({
    to: email,
    subject: "Create your InvizoCRM workspace",
    ...mailBody({
      title: "Create your workspace",
      paragraphs: [`The link works once, for ${SETUP_HOURS} hours.`],
      action: { label: "Create workspace", url: `${settings().APP_URL}/setup?token=${token}` },
      footer,
    }),
  });
}

export async function readSetupLink(token: string): Promise<{ email: string | null } | null> {
  const link = await systemDb().setupLink.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!link || link.usedAt || link.expiresAt <= new Date()) return null;
  if (!link.email && (await adminExists())) return null;
  return { email: link.email };
}

export type SetupInput = {
  token: string;
  name: string;
  email: string;
  password: string;
  workspaceName: string;
  timeZone: string;
  country: string;
  currency: string;
  areaUnit: string;
  weekStart?: number;
  postalCodeFirst?: boolean;
};

export async function completeSetup(input: SetupInput): Promise<{ email: string; workspaceId: string }> {
  const link = await readSetupLink(input.token);
  if (!link) throw goneLink();
  const email = link.email ?? normalEmail(input.email);
  await checkPassword(input.password, email);
  const passwordHash = await hashPassword(input.password);
  return systemDb().$transaction(async (tx) => {
    // Two people opening the first admin's link at once: the lock lets one finish, the other then finds an admin.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('invizo-first-admin'))`;
    const used = await tx.setupLink.updateMany({
      where: { tokenHash: hashToken(input.token), usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (used.count !== 1) throw goneLink();
    if (!link.email && (await tx.membership.count({ where: { kind: "ADMIN" } })) > 0) throw goneLink();
    if (await tx.user.findUnique({ where: { email } }))
      throw conflict("email_taken", "An account with this email exists. Sign in instead.");
    const userId = await createPerson(tx, { name: input.name, email, passwordHash });
    const workspaceId = await startWorkspace(tx, {
      ...input,
      name: input.workspaceName,
      adminId: userId,
      adminName: input.name.trim(),
    });
    return { email, workspaceId };
  });
}

// ----------------------------------------------------------------------------------------------- Invitations

type Inviter = { workspaceId: string; workspaceName: string; actor: Actor };

async function mailInvitation(inviter: Inviter, email: string, token: string): Promise<void> {
  const mail = {
    to: email,
    subject: `${inviter.actor.name} invites you to ${inviter.workspaceName}`,
    ...mailBody({
      title: `Join ${inviter.workspaceName} on InvizoCRM`,
      paragraphs: [
        `${inviter.actor.name} gave you access. Choose your own password to start.`,
        `The link works once, for ${INVITATION_HOURS} hours.`,
      ],
      action: { label: "Accept invitation", url: `${settings().APP_URL}/invitation?token=${token}` },
      footer: "If you do not know this person, ignore this email.",
    }),
  };
  await sendMail(mail, inviter.workspaceId);
}

export async function invite(inviter: Inviter, input: { email: string } & MembershipInput): Promise<Invitation> {
  const email = normalEmail(input.email);
  const { token, tokenHash } = newToken();
  const invitation = await workspaceTx(inviter.workspaceId, async (tx) => {
    const member = await tx.membership.findFirst({ where: { user: { email } } });
    if (member)
      throw conflict(
        "already_member",
        member.deactivatedAt
          ? "This person was deactivated. Reactivate them instead."
          : "This person is already in the workspace.",
      );
    const roleIds = await assertRoles(tx, input.roleIds);
    const teamIds = await assertTeams(tx, input.teamIds, input.defaultTeamId);
    // Inviting the same address again replaces the open invitation.
    await tx.invitation.updateMany({ where: { email, acceptedAt: null, cancelledAt: null }, data: { cancelledAt: new Date() } });
    const created = await tx.invitation.create({
      data: {
        workspaceId: inviter.workspaceId,
        email,
        kind: input.kind,
        roleIds,
        teamIds,
        defaultTeamId: input.defaultTeamId,
        tokenHash,
        invitedById: inviter.actor.id,
        expiresAt: new Date(Date.now() + INVITATION_HOURS * HOUR),
      },
    });
    await recordChange(
      tx,
      inviter.workspaceId,
      inviter.actor,
      "invited",
      { type: "invitation", id: created.id, label: email },
      { kind: { from: null, to: input.kind.toLowerCase() } },
    );
    return created;
  });
  await mailInvitation(inviter, email, token);
  return invitation;
}

export async function resendInvitation(inviter: Inviter, id: string): Promise<boolean> {
  const { token, tokenHash } = newToken();
  const db = workspaceDb(inviter.workspaceId);
  const { count } = await db.invitation.updateMany({
    where: { id, acceptedAt: null, cancelledAt: null },
    data: { tokenHash, sentAt: new Date(), expiresAt: new Date(Date.now() + INVITATION_HOURS * HOUR) },
  });
  if (count === 0) return false;
  const invitation = await db.invitation.findUniqueOrThrow({ where: { id } });
  await mailInvitation(inviter, invitation.email, token);
  return true;
}

export async function cancelInvitation(workspaceId: string, id: string): Promise<boolean> {
  const { count } = await workspaceDb(workspaceId).invitation.updateMany({
    where: { id, acceptedAt: null, cancelledAt: null },
    data: { cancelledAt: new Date() },
  });
  return count === 1;
}

export async function readInvitation(token: string) {
  const found = await systemDb().invitation.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { workspace: { select: { name: true } }, invitedBy: { select: { name: true } } },
  });
  if (!found || found.acceptedAt || found.cancelledAt || found.expiresAt <= new Date()) return null;
  const hasAccount = (await systemDb().user.count({ where: { email: found.email } })) > 0;
  return {
    email: found.email,
    workspaceId: found.workspaceId,
    workspaceName: found.workspace.name,
    invitedBy: found.invitedBy?.name ?? null,
    hasAccount,
  };
}

/**
 * Accepts an invitation. A new person sets name and password. Someone with an account proves it with their
 * password, so a forwarded link alone cannot put a stranger into it.
 */
export async function acceptInvitation(input: { token: string; name?: string; password: string }): Promise<{ email: string }> {
  const open = await readInvitation(input.token);
  if (!open) throw goneLink();
  const email = open.email;
  let passwordHash = "";
  if (open.hasAccount) {
    const minutes = await emailLockedMinutes(email);
    if (minutes > 0) throw new ApiError(429, "LOCKED", `Too many attempts. Try again in ${minutes} minutes.`);
    const account = await systemDb().account.findFirst({ where: { user: { email }, providerId: "credential" } });
    if (!account?.password || !(await verifyPassword({ hash: account.password, password: input.password }))) {
      await recordSignInFailure(email);
      throw invalid("This password is not right.", { password: "This password is not right." });
    }
  } else {
    if (!input.name?.trim()) throw invalid("Enter your name.", { name: "Enter your name." });
    await checkPassword(input.password, email, open.workspaceId);
    passwordHash = await hashPassword(input.password);
  }
  await systemDb().$transaction(async (tx) => {
    const taken = await tx.invitation.updateMany({
      where: { tokenHash: hashToken(input.token), acceptedAt: null, cancelledAt: null, expiresAt: { gt: new Date() } },
      data: { acceptedAt: new Date() },
    });
    if (taken.count !== 1) throw goneLink();
    const invitation = await tx.invitation.findUniqueOrThrow({ where: { tokenHash: hashToken(input.token) } });
    const existing = await tx.user.findUnique({ where: { email } });
    const userId = existing?.id ?? (await createPerson(tx, { name: input.name!, email, passwordHash }));
    const name = existing?.name ?? input.name!.trim();
    const { workspaceId, kind } = invitation;
    const member = await tx.membership.create({ data: { workspaceId, userId, kind } });
    // Roles and teams that were deleted since the invitation are left out.
    const roleIds = (await tx.role.findMany({ where: { workspaceId, id: { in: invitation.roleIds } } })).map((role) => role.id);
    const teamIds = (await tx.team.findMany({ where: { workspaceId, id: { in: invitation.teamIds } } })).map((team) => team.id);
    const defaultTeamId = teamIds.find((id) => id === invitation.defaultTeamId) ?? null;
    await applyMembership(tx, workspaceId, member, { roleIds, teamIds, defaultTeamId });
    await recordChange(
      tx,
      invitation.workspaceId,
      { kind: "PERSON", id: userId, name },
      "joined",
      { type: "person", id: userId, label: name },
      { kind: { from: null, to: kind.toLowerCase() } },
    );
  });
  return { email };
}
