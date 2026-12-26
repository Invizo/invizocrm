import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { buildContext } from "@/lib/access/context";
import { hasNoAccess, may, mayCreate } from "@/lib/access/permissions";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import {
  changePerson,
  explainAccess,
  listPeople,
  sendPasswordLink,
  setActive,
  turnOffTwoStep,
  type MembershipInput,
} from "@/lib/workspace/people";
import { deleteRole, listRoles, saveAccessSettings, saveRole } from "@/lib/workspace/roles";
import { deleteTeam, saveTeam } from "@/lib/workspace/teams";
import { Browser } from "@/tests/support/browser";
import { lastMailTo, linkIn, mailsTo } from "@/tests/support/mail";
import {
  contextOf,
  join,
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
const by = () => contextOf(adminId, workspaceId);
const as = (kind: "ADMIN" | "REGULAR", extra: Partial<MembershipInput> = {}): MembershipInput => ({
  kind,
  roleIds: [],
  teamIds: [],
  defaultTeamId: null,
  ...extra,
});
const historyOf = (recordId: string) =>
  workspaceDb(workspaceId).changeEntry.findMany({ where: { recordId }, orderBy: { createdAt: "desc" } });
const lead = (extra: object = {}) => ({ assignedIds: ["someone"], teamIds: [], collaboratorIds: [], ...extra });

test("the only admin can be neither demoted nor deactivated, also when two try at once", async () => {
  await assert.rejects(changePerson(await by(), adminId, as("REGULAR")), { code: "last_admin" });
  await assert.rejects(setActive(await by(), adminId, false), { code: "last_admin" });
  const second = await makePerson(workspaceId, "REGULAR", { name: "Otto" });
  await changePerson(await by(), second, as("ADMIN"));
  const context = await by();
  const both = await Promise.allSettled([
    changePerson(context, adminId, as("REGULAR")),
    changePerson(context, second, as("REGULAR")),
  ]);
  assert.deepEqual(both.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  await changePerson(context, adminId, as("ADMIN"));
  await changePerson(context, second, as("REGULAR"));
});

test("a regular user has nothing until a role reaches them: directly, through a team or as baseline", async () => {
  const userId = await makePerson(workspaceId);
  const access = async () => (await contextOf(userId, workspaceId)).access;
  assert.equal(hasNoAccess(await access()), true);

  const role = await makeRole(workspaceId, "Leads", {
    records: { lead: { create: true, read: "team", edit: "team", delete: "no", stream: "team" } },
  });
  await changePerson(await by(), userId, as("REGULAR", { roleIds: [role] }));
  assert.equal(mayCreate(await access(), "lead"), true);
  await changePerson(await by(), userId, as("REGULAR"));
  assert.equal(hasNoAccess(await access()), true);

  const team = await saveTeam(await by(), null, { name: `Sales ${stamp()}`, memberIds: [userId], roleIds: [role] });
  assert.equal(may(await access(), "lead", "edit", lead({ teamIds: [team] })), true);
  assert.equal(may(await access(), "lead", "edit", lead()), false);
  const report = await explainAccess(await by(), userId);
  const read = report.records.find((entry) => entry.type === "lead")!.rights.find((right) => right.name === "read")!;
  assert.equal(read.value, "team");
  assert.match(read.from[0], /^Leads .* \(team Sales /);
  await deleteTeam(await by(), team);
  assert.equal(hasNoAccess(await access()), true);

  await saveAccessSettings(await by(), { baselineRoleId: role, removeCreated: false });
  assert.equal(mayCreate(await access(), "lead"), true);
  assert.equal((await access()).removeCreated, false);
  await deleteRole(await by(), role);
  assert.equal(hasNoAccess(await access()), true);
  assert.equal((await by()).workspace.baselineRoleId, null);
});

test("changes to people, roles and teams are in the history with names", async () => {
  const userId = await makePerson(workspaceId, "REGULAR", { name: "Hana" });
  const roleId = await saveRole(await by(), null, {
    name: `Office ${stamp()}`,
    rules: { records: {}, permissions: { export: true }, fields: {} },
  });
  const { name } = await systemDb().role.findUniqueOrThrow({ where: { id: roleId } });
  await saveRole(await by(), roleId, { name, rules: { records: { deal: "off" }, permissions: { export: false }, fields: {} } });
  const teamId = await saveTeam(await by(), null, { name: `North ${stamp()}`, memberIds: [], roleIds: [] });
  await changePerson(await by(), userId, as("REGULAR", { roleIds: [roleId], teamIds: [teamId], defaultTeamId: teamId }));
  const [changed] = await historyOf(userId);
  const team = await systemDb().team.findUniqueOrThrow({ where: { id: teamId } });
  assert.equal(changed.actorName, "Olivia Admin");
  assert.deepEqual(changed.changes, {
    roles: { from: [], to: [name] },
    teams: { from: [], to: [team.name] },
    defaultTeam: { from: null, to: team.name },
  });
  assert.deepEqual((await historyOf(roleId))[0].changes, { deal: { from: null, to: "off" }, export: { from: true, to: false } });
  await assert.rejects(
    saveRole(await by(), null, { name: name.toUpperCase(), rules: { records: {}, permissions: {}, fields: {} } }),
    { code: "name_taken" },
  );
  assert.equal((await listRoles(await by())).find((role) => role.id === roleId)?.people, 1);
});

test("ids of another workspace are refused everywhere", async () => {
  const other = await makeWorkspace("Elsewhere");
  const [stranger, role, team] = [await makePerson(other), await makeRole(other, "Agent"), await makeTeam(other, "Foreign")];
  const mine = await makePerson(workspaceId);
  const missing = { code: "not_found" };
  await assert.rejects(changePerson(await by(), stranger, as("ADMIN")), missing);
  await assert.rejects(changePerson(await by(), mine, as("REGULAR", { roleIds: [role] })), missing);
  await assert.rejects(changePerson(await by(), mine, as("REGULAR", { teamIds: [team] })), missing);
  await assert.rejects(saveTeam(await by(), null, { name: "Mixed", memberIds: [stranger], roleIds: [] }), missing);
  await assert.rejects(saveTeam(await by(), team, { name: "Taken", memberIds: [], roleIds: [] }), missing);
  await assert.rejects(deleteRole(await by(), role), missing);
  await assert.rejects(saveAccessSettings(await by(), { baselineRoleId: role, removeCreated: true }), missing);
  await assert.rejects(explainAccess(await by(), stranger), missing);
  await assert.rejects(sendPasswordLink(await by(), stranger), missing);
  await removeWorkspaces(other);
});

test("a deactivated person is out at once and keeps their name in the history", async () => {
  const userId = await makePerson(workspaceId, "REGULAR", { name: "Leo Leaver", password: true });
  const { email } = await systemDb().user.findUniqueOrThrow({ where: { id: userId } });
  const browser = new Browser();
  await browser.post("/sign-in/email", { email, password: PASSWORD });
  await setActive(await by(), userId, false);
  assert.equal(await browser.session(), null);
  assert.equal((await buildContext(userId, workspaceId)).state, "no_workspace");
  assert.equal((await historyOf(userId))[0].recordLabel, "Leo Leaver");
});

test("colleagues see names only", async () => {
  const userId = await makePerson(workspaceId);
  const { people, invitations } = await listPeople(await contextOf(userId, workspaceId));
  assert.ok(people.length > 1);
  for (const person of people) assert.deepEqual(Object.keys(person).sort(), ["active", "id", "kind", "name"]);
  assert.deepEqual(invitations, []);
});

test("an admin sends a link for a new password without seeing one", async () => {
  const userId = await makePerson(workspaceId, "REGULAR", { password: true });
  const { email } = await systemDb().user.findUniqueOrThrow({ where: { id: userId } });
  await sendPasswordLink(await by(), userId);
  const link = new URL(linkIn(await lastMailTo(email)));
  assert.equal(link.pathname, "/reset-password");
  const token = link.searchParams.get("token");
  assert.equal((await new Browser().post("/reset-password", { token, newPassword: "a much better one" })).status, 200);
  assert.equal((await new Browser().post("/reset-password", { token, newPassword: "another good one" })).status, 400);
  assert.equal((await new Browser().post("/sign-in/email", { email, password: "a much better one" })).status, 200);
});

test("the second step is turned off for a lost phone, the person is told, and not for people elsewhere too", async () => {
  const userId = await makePerson(workspaceId, "REGULAR", { password: true });
  const { email } = await systemDb().user.update({ where: { id: userId }, data: { twoFactorEnabled: true } });
  const other = await makeWorkspace("Second agency");
  await join(other, userId);
  await assert.rejects(turnOffTwoStep(await by(), userId), { code: "other_workspaces" });
  await removeWorkspaces(other);
  await turnOffTwoStep(await by(), userId);
  assert.equal((await new Browser().post("/sign-in/email", { email, password: PASSWORD })).data?.twoFactorRedirect, undefined);
  assert.match((await lastMailTo(email)).subject, /turned off/);
  assert.equal((await mailsTo(email)).length, 1);
  assert.equal((await historyOf(userId))[0].action, "two_step_off");
});
