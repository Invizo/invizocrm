import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { JWTPayload } from "jose";
import { companyInput, saveCompanySignIn, withSecret, type CompanyInput } from "@/lib/auth/company/config";
import { endedByProvider, leaveAddress, testProvider } from "@/lib/auth/company/oidc";
import { closeDb, systemDb } from "@/lib/db";
import { Browser } from "@/tests/support/browser";
import {
  contextOf,
  join,
  makePerson,
  makeRole,
  makeTeam,
  makeWorkspace,
  PASSWORD,
  removeWorkspaces,
  sessionOf,
  stamp,
  visit,
} from "@/tests/support/people";
import { Provider } from "@/tests/support/provider";

const provider = new Provider();
let workspaceId = "";
let other = "";
let sales = "";
let byHand = "";
let agentRole = "";
const input = (extra: Partial<CompanyInput> = {}): CompanyInput =>
  companyInput.parse({
    method: "OIDC",
    enabled: true,
    label: "Lopez account",
    config: { issuer: provider.issuer, clientId: provider.clientId },
    createPeople: true,
    roleIds: [agentRole],
    teamMap: { "CRM Sales": sales },
    adminsOnlyPassword: false,
    ...extra,
  });
let admin: Awaited<ReturnType<typeof contextOf>>;
const save = (extra: Partial<CompanyInput> = {}) => saveCompanySignIn(admin, input(extra));
const company = () => systemDb().companySignIn.findUniqueOrThrow({ where: { workspaceId } });

before(async () => {
  await provider.start();
  [workspaceId, other] = [await makeWorkspace("Lopez Homes"), await makeWorkspace("Other")];
  admin = await contextOf(await makePerson(workspaceId, "ADMIN", { name: "Ada Admin", password: true }), workspaceId);
  agentRole = await makeRole(workspaceId, "Agent");
  [sales, byHand] = [await makeTeam(workspaceId, "Sales"), await makeTeam(workspaceId, "By hand")];
  await save({ secret: provider.secret });
});
after(async () => {
  await removeWorkspaces(workspaceId, other);
  await Promise.all([provider.stop(), closeDb()]);
});

async function signIn(claims: JWTPayload, next = "/today") {
  const browser = new Browser();
  const start = await browser.open(`/company/start?${new URLSearchParams({ workspace: workspaceId, next })}`);
  const back = provider.allow(start.location, claims);
  return { browser, back, end: await browser.open(back) };
}
const problem = (location: string) => new URL(location).searchParams.get("problem");

test("an unknown person is created with roles and teams, and lands on the page they wanted", async () => {
  const email = `Ola-${stamp()}@example.com`;
  const { browser, end, back } = await signIn(
    { sub: stamp(), email, email_verified: true, name: "Ola New", groups: ["CRM Sales", "Else"] },
    "/today?x=1",
  );
  assert.equal(new URL(end.location).pathname, "/today");
  const seen = await visit(browser);
  assert.equal(seen.state, "ok");
  if (seen.state !== "ok") return;
  assert.deepEqual(
    [seen.context.user.name, seen.context.user.email, seen.context.kind],
    ["Ola New", email.toLowerCase(), "REGULAR"],
  );
  assert.deepEqual(seen.context.access.teamIds, [sales]);
  assert.equal(seen.context.access.rights.records.lead.read, "own");
  assert.equal(seen.context.accountLocked, true);
  // The same answer cannot be used a second time, nor in another browser.
  assert.equal(problem((await browser.open(back)).location), "company_again");
  assert.equal(problem((await new Browser().open(back)).location), "company_again");
});

test("mapped teams follow the groups and teams given by hand stay", async () => {
  const claims = { sub: stamp(), email: `gus-${stamp()}@example.com`, email_verified: true, name: "Gus" };
  const { browser } = await signIn({ ...claims, groups: ["CRM Sales"] });
  const { userId } = (await sessionOf(browser))!;
  await systemDb().teamMember.create({ data: { workspaceId, teamId: byHand, userId } });
  const again = await signIn({ ...claims, groups: [] });
  const seen = await visit(again.browser);
  assert.deepEqual(seen.state === "ok" && seen.context.access.teamIds, [byHand]);
});

test("an email the provider did not check joins no account", async () => {
  const userId = await makePerson(workspaceId, "REGULAR", { name: "Vera Known" });
  const { email } = await systemDb().user.findUniqueOrThrow({ where: { id: userId } });
  for (const claim of [{ email_verified: false }, { email_verified: "false" }, {}]) {
    const { browser, end } = await signIn({ sub: stamp(), email, ...claim });
    assert.equal(problem(end.location), "company_refused");
    assert.equal(await browser.session(), null);
  }
  assert.equal(await systemDb().account.count({ where: { userId } }), 0);
  const { end } = await signIn({ sub: stamp(), email, email_verified: true });
  assert.equal(new URL(end.location).pathname, "/today");
});

test("unknown and deactivated people get the same neutral refusal", async () => {
  const claims = { sub: stamp(), email: `dan-${stamp()}@example.com`, email_verified: true };
  const { browser } = await signIn(claims);
  const { userId } = (await sessionOf(browser))!;
  await systemDb().membership.updateMany({ where: { userId }, data: { deactivatedAt: new Date() } });
  await save({ createPeople: false });
  const unknown = `new-${stamp()}@example.com`;
  assert.equal(problem((await signIn({ sub: stamp(), email: unknown, email_verified: true })).end.location), "company_refused");
  assert.equal(problem((await signIn(claims)).end.location), "company_refused");
  assert.equal(await systemDb().user.count({ where: { email: unknown } }), 0);
  assert.equal(await systemDb().signInEntry.count({ where: { workspaceId, userId, outcome: "deactivated" } }), 1);
  await save();
});

test("a person in two workspaces reaches only the one whose provider signed them in", async () => {
  const userId = await makePerson(workspaceId, "REGULAR", { password: true });
  await join(other, userId, "ADMIN");
  const { email } = await systemDb().user.findUniqueOrThrow({ where: { id: userId } });
  const { browser } = await signIn({ sub: stamp(), email, email_verified: true });
  const id = (await sessionOf(browser))!.id;
  await systemDb().session.update({ where: { id }, data: { workspaceId: other } });
  const seen = await visit(browser);
  assert.equal(seen.state === "ok" && seen.context.workspaceId, workspaceId);
  // Nor can this session take over the account that also belongs elsewhere.
  for (const [path, body] of [
    ["/change-password", { currentPassword: PASSWORD, newPassword: "a much better one", revokeOtherSessions: true }],
    ["/two-factor/enable", { password: PASSWORD, method: "otp" }],
  ] as const)
    assert.equal((await browser.post(path, body)).data?.code, "ACCOUNT_LOCKED");
});

test("a sign-out reported by the provider ends the session, a forged one does not", async () => {
  const event = { events: { "http://schemas.openid.net/event/backchannel-logout": {} } };
  const sub = stamp();
  const { browser } = await signIn({ sub, sid: "abc", email: `sid-${stamp()}@example.com`, email_verified: true });
  const row = await company();
  const stranger = new Provider();
  await stranger.start();
  for (const token of [
    await stranger.sign({ sub, jti: stamp(), ...event }),
    await provider.sign({ sub, jti: stamp() }),
    await provider.sign({ sub, jti: stamp(), nonce: "x", ...event }),
    await provider.sign({ sub, jti: stamp(), ...event }, "another-app"),
  ])
    await assert.rejects(endedByProvider(row, token), { code: "invalid" });
  await stranger.stop();
  assert.ok(await browser.session());
  await endedByProvider(row, await provider.sign({ sub, sid: "abc", jti: stamp(), ...event }));
  assert.equal(await browser.session(), null);
  assert.match((await leaveAddress(row))!, /\/leave\?/);
});

test("with company sign-in only, agents are sent there and admins keep their password", async () => {
  await save({ adminsOnlyPassword: true });
  const agent = await makePerson(workspaceId, "REGULAR", { password: true });
  const states = [];
  for (const id of [agent, admin.user.id]) {
    const { email } = await systemDb().user.findUniqueOrThrow({ where: { id } });
    const browser = new Browser();
    await browser.post("/sign-in/email", { email, password: PASSWORD });
    states.push((await visit(browser)).state);
  }
  assert.deepEqual(states, ["company_only", "ok"]);
  assert.equal(await systemDb().signInEntry.count({ where: { userId: agent, outcome: "company_only" } }), 1);
  await save();
});

test("the secret is stored encrypted, stays out of the history and is not sent to a new address", async () => {
  const row = await company();
  assert.ok(row.secret && !row.secret.includes(provider.secret));
  const history = JSON.stringify(await systemDb().changeEntry.findMany({ where: { workspaceId } }));
  assert.ok(!history.includes(provider.secret));
  await testProvider(await withSecret(workspaceId, input()));
  const moved = input({ config: { ...input().config, issuer: "https://collector.example" } } as Partial<CompanyInput>);
  await assert.rejects(withSecret(workspaceId, moved), { code: "invalid" });
  await assert.rejects(
    testProvider(
      await withSecret(workspaceId, {
        ...moved,
        secret: "x",
        config: { ...moved.config, issuer: `${provider.issuer}/wrong` },
      } as CompanyInput),
    ),
    { code: "invalid" },
  );
});

test("a cancelled sign-in and a wrong state lead back to the sign-in page", async () => {
  const browser = new Browser();
  const start = await browser.open(`/company/start?workspace=${workspaceId}`);
  const state = new URL(start.location).searchParams.get("state")!;
  assert.equal(problem((await browser.open("/company/callback?code=x&state=other")).location), "company_again");
  const second = new Browser();
  const fresh = new URL((await second.open(`/company/start?workspace=${workspaceId}`)).location).searchParams.get("state")!;
  assert.notEqual(state, fresh);
  assert.equal(
    problem((await second.open(`/company/callback?error=access_denied&state=${fresh}`)).location),
    "company_cancelled",
  );
});
