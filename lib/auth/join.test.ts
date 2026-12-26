import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  acceptInvitation,
  cancelInvitation,
  completeSetup,
  createSetupLink,
  invite,
  readInvitation,
  readSetupLink,
  resendInvitation,
} from "@/lib/auth/join";
import { hashToken } from "@/lib/auth/tokens";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import type { MembershipInput } from "@/lib/workspace/people";
import { lastMailTo, linkIn } from "@/tests/support/mail";
import {
  contextOf,
  makePerson,
  makeRole,
  makeTeam,
  makeWorkspace,
  PASSWORD,
  removeWorkspaces,
  stamp,
} from "@/tests/support/people";

let workspaceId = "";
let adminId = "";
before(async () => {
  workspaceId = await makeWorkspace("Harbour Homes");
  adminId = await makePerson(workspaceId, "ADMIN", { name: "Olivia Admin" });
});
after(async () => {
  await removeWorkspaces(workspaceId);
  await closeDb();
});

const inviter = async () => {
  const context = await contextOf(adminId, workspaceId);
  return { workspaceId, workspaceName: context.workspace.name, actor: context.actor };
};
const regular: MembershipInput = { kind: "REGULAR", roleIds: [], teamIds: [], defaultTeamId: null };
const tokenIn = (link: string) => new URL(link).searchParams.get("token")!;
const gone = { name: "ApiError", code: "link_gone" };
const setup = {
  name: "Nia New",
  password: PASSWORD,
  workspaceName: "Nia Homes",
  timeZone: "America/New_York",
  country: "US",
  currency: "USD",
  areaUnit: "sqft",
};

test("the first admin's link is refused once an admin exists", async () => {
  // Other tests have workspaces at the same time, so an admin exists here.
  assert.equal(await createSetupLink(), null);
  const token = `first-${stamp()}`;
  await systemDb().setupLink.create({ data: { tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 60_000) } });
  assert.equal(await readSetupLink(token), null);
  const email = `late-${stamp()}@example.com`;
  await assert.rejects(completeSetup({ ...setup, token, email }), gone);
  assert.equal(await systemDb().user.count({ where: { email } }), 0);
});

test("a setup link works once, even when used twice at the same moment, and starts with three roles", async () => {
  const token = `signup-${stamp()}`;
  const email = `nia-${stamp()}@example.com`;
  await systemDb().setupLink.create({ data: { email, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 60_000) } });
  const results = await Promise.allSettled([
    completeSetup({ ...setup, token, email: "other@example.com" }),
    completeSetup({ ...setup, token, email: "other@example.com" }),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  const user = await systemDb().user.findUniqueOrThrow({
    where: { email },
    include: { memberships: { include: { workspace: { include: { roles: true } } } } },
  });
  const [member] = user.memberships;
  assert.deepEqual([member.kind, member.workspace.name], ["ADMIN", "Nia Homes"]);
  assert.deepEqual(member.workspace.roles.map((role) => role.name).sort(), ["Agent", "Assistant", "Team lead"]);
  await removeWorkspaces(member.workspaceId);
});

test("an invitation works once, a resend replaces the earlier link, and roles and teams arrive with it", async () => {
  const email = `ben-${stamp()}@example.com`;
  const role = await makeRole(workspaceId, "Agent");
  const [team, dropped] = [await makeTeam(workspaceId, "Sales"), await makeTeam(workspaceId, "Closed")];
  const invitation = await invite(await inviter(), {
    ...regular,
    email,
    roleIds: [role],
    teamIds: [team, dropped],
    defaultTeamId: team,
  });
  await systemDb().team.delete({ where: { id: dropped } });
  const first = tokenIn(linkIn(await lastMailTo(email)));
  assert.equal((await readInvitation(first))?.workspaceName, "Harbour Homes");
  assert.equal(await resendInvitation(await inviter(), invitation.id), true);
  const second = tokenIn(linkIn(await lastMailTo(email, 2)));
  assert.notEqual(first, second);
  assert.equal(await readInvitation(first), null);
  await assert.rejects(acceptInvitation({ token: first, name: "Ben", password: PASSWORD }), gone);
  await acceptInvitation({ token: second, name: "Ben Buyer-Agent", password: PASSWORD });
  await assert.rejects(acceptInvitation({ token: second, name: "Ben", password: PASSWORD }), gone);
  const member = await workspaceDb(workspaceId).membership.findFirstOrThrow({
    where: { user: { email } },
    include: { user: true, roles: true },
  });
  assert.deepEqual([member.kind, member.user.name, member.defaultTeamId], ["REGULAR", "Ben Buyer-Agent", team]);
  assert.deepEqual(
    member.roles.map((entry) => entry.roleId),
    [role],
  );
  assert.deepEqual((await contextOf(member.userId, workspaceId)).access.teamIds, [team]);
});

test("roles and teams of another workspace cannot be given", async () => {
  const other = await makeWorkspace("Elsewhere");
  const [role, team] = [await makeRole(other, "Team lead"), await makeTeam(other, "Foreign")];
  const email = `eve-${stamp()}@example.com`;
  await assert.rejects(invite(await inviter(), { ...regular, email, roleIds: [role] }), { code: "not_found" });
  await assert.rejects(invite(await inviter(), { ...regular, email, teamIds: [team] }), { code: "not_found" });
  assert.equal(await systemDb().invitation.count({ where: { email } }), 0);
  await removeWorkspaces(other);
});

test("expired and cancelled invitations are refused", async () => {
  const email = `old-${stamp()}@example.com`;
  const invitation = await invite(await inviter(), { ...regular, email });
  const hours = (invitation.expiresAt.getTime() - Date.now()) / 3_600_000;
  assert.ok(hours > 71.9 && hours <= 72);
  const token = tokenIn(linkIn(await lastMailTo(email)));
  await systemDb().invitation.update({ where: { id: invitation.id }, data: { expiresAt: new Date(Date.now() - 1_000) } });
  await assert.rejects(acceptInvitation({ token, name: "Old", password: PASSWORD }), gone);
  await systemDb().invitation.update({ where: { id: invitation.id }, data: { expiresAt: new Date(Date.now() + 60_000) } });
  assert.equal(await cancelInvitation(workspaceId, invitation.id), true);
  await assert.rejects(acceptInvitation({ token, name: "Old", password: PASSWORD }), gone);
  assert.equal(await resendInvitation(await inviter(), invitation.id), false);
});

test("someone with an account must know their password to join", async () => {
  const otherWorkspace = await makeWorkspace("Second agency");
  const userId = await makePerson(otherWorkspace, "REGULAR", { name: "Cara Both", password: true });
  const { email } = await systemDb().user.findUniqueOrThrow({ where: { id: userId } });
  await invite(await inviter(), { ...regular, email });
  const token = tokenIn(linkIn(await lastMailTo(email)));
  assert.equal((await readInvitation(token))?.hasAccount, true);
  await assert.rejects(acceptInvitation({ token, password: "not her password" }), { code: "invalid" });
  await acceptInvitation({ token, password: PASSWORD });
  assert.equal(await systemDb().membership.count({ where: { userId } }), 2);
  await removeWorkspaces(otherWorkspace);
});
