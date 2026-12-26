import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { logInAs, stopActing } from "@/lib/auth/acting";
import { cleanSignInLog, readSignIns } from "@/lib/auth/log";
import { nextPath } from "@/lib/auth/next-path";
import { passwordProblem, PLAIN_PASSWORD_RULES } from "@/lib/auth/password";
import { DEFAULT_RULES, rulesInput, saveRules, type Rules } from "@/lib/auth/rules";
import { endSession, endSessionAsAdmin, listSessions } from "@/lib/auth/sessions";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import { inRanges, isPublicAddress, parseRange } from "@/lib/security/addresses";
import { decrypt, encrypt } from "@/lib/security/encrypt";
import { addressOf } from "@/lib/security/rate-limit";
import { changePerson } from "@/lib/workspace/people";
import { Browser } from "@/tests/support/browser";
import { lastMailTo } from "@/tests/support/mail";
import {
  contextOf,
  join,
  makePerson,
  makeRole,
  makeWorkspace,
  PASSWORD,
  removeWorkspaces,
  sessionOf,
  visit,
} from "@/tests/support/people";

const made: string[] = [];
let index = 0;
/** Each test has its own workspace, because rules hold for everybody in it. */
async function agency(rules: Partial<Rules> = {}) {
  const workspaceId = await makeWorkspace(`Agency ${(index += 1)}`);
  made.push(workspaceId);
  await systemDb().signInRules.create({ data: { workspaceId, ...DEFAULT_RULES, ...rules } });
  const admin = await makePerson(workspaceId, "ADMIN", { name: "Ada Admin", password: true });
  const agent = await makePerson(workspaceId, "REGULAR", {
    name: "Ben Agent",
    password: true,
    roleIds: [await makeRole(workspaceId, "Agent")],
  });
  return { workspaceId, admin, agent };
}
const emailOf = async (id: string) => (await systemDb().user.findUniqueOrThrow({ where: { id } })).email;
async function signedIn(userId: string, address?: string): Promise<Browser> {
  const browser = new Browser(address);
  assert.equal((await browser.post("/sign-in/email", { email: await emailOf(userId), password: PASSWORD })).status, 200);
  return browser;
}
const outcomes = async (workspaceId: string) =>
  (await readSignIns(workspaceDb(workspaceId) as never, {})).entries.map((entry) => entry.outcome);
before(() => undefined);
after(async () => {
  await removeWorkspaces(...made);
  await closeDb();
});

test("password rules: length, letters, digits, both cases, common words and the own name", () => {
  const strict = { passwordLength: 12, passwordLetters: 4, passwordDigits: 2, passwordBothCases: true };
  assert.equal(passwordProblem("Harbour 2468 view", "", strict), null);
  assert.match(passwordProblem("Harbour 24", "", strict)!, /12 characters/);
  assert.match(passwordProblem("Abc 1234 5678", "", strict)!, /4 letters/);
  assert.match(passwordProblem("Harbour view one", "", strict)!, /2 digits/);
  assert.match(passwordProblem("harbour 2468 view", "", strict)!, /capital and small/);
  assert.match(passwordProblem("short", "", { ...PLAIN_PASSWORD_RULES, passwordLength: 3 })!, /10 characters/);
  assert.ok(passwordProblem("Password2026"));
  assert.ok(passwordProblem("olivia.lopez1", "olivia.lopez@example.com"));
  assert.equal(rulesInput.safeParse({ ...DEFAULT_RULES, passwordLength: 6 }).success, false);
  assert.equal(rulesInput.safeParse({ ...DEFAULT_RULES, twoStepByApp: false, twoStepByEmail: false }).success, false);
});

test("the strictest agency decides over a password that is used in both", async () => {
  const [plain, strict] = [await agency(), await agency({ passwordDigits: 3 })];
  const browser = await signedIn(plain.agent);
  const change = (newPassword: string) => browser.post("/change-password", { currentPassword: PASSWORD, newPassword });
  await join(strict.workspaceId, plain.agent);
  assert.match(String((await change("a much better one")).data?.message), /3 digits/);
  assert.equal((await change("a much better one 123")).status, 200);
});

test("with recovery off for admins the page answers the same and the email explains it", async () => {
  const { admin, agent } = await agency({ recovery: "NOT_ADMINS" });
  const ask = async (email: string) => new Browser().post("/request-password-reset", { email, redirectTo: "/reset-password" });
  const answers = [await ask(await emailOf(admin)), await ask(await emailOf(agent)), await ask("nobody@example.com")];
  assert.deepEqual(new Set(answers.map((answer) => JSON.stringify(answer))).size, 1);
  assert.match((await lastMailTo(await emailOf(admin))).text, /admin of your agency can send you a link/i);
  assert.match((await lastMailTo(await emailOf(agent))).text, /reset-password/);
  assert.equal(
    (await systemDb().verification.count({ where: { value: admin, identifier: { startsWith: "reset-password" } } })) <= 1,
    true,
  );
});

test("sessions end after their longest time and after too long without use", async () => {
  const { agent } = await agency({ sessionHours: 8, idleHours: 1 });
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);
  for (const [data, state] of [
    [{ createdAt: hoursAgo(7.9), lastSeenAt: hoursAgo(0.9) }, "ok"],
    [{ createdAt: hoursAgo(8.1), lastSeenAt: hoursAgo(0) }, "signed_out"],
    [{ createdAt: hoursAgo(2), lastSeenAt: hoursAgo(1.1) }, "signed_out"],
  ] as const) {
    const browser = await signedIn(agent);
    const { id } = (await sessionOf(browser))!;
    await systemDb().session.update({ where: { id }, data });
    assert.equal((await visit(browser)).state, state);
    assert.equal((await browser.session()) !== null, state === "ok");
    if (state === "ok") assert.ok(Date.now() - (await sessionOf(browser))!.lastSeenAt.getTime() < 60_000);
  }
});

test("one session per person: a new sign-in ends the earlier one", async () => {
  const { agent, admin } = await agency({ oneSession: true });
  const [first, colleague] = [await signedIn(agent), await signedIn(admin)];
  const second = await signedIn(agent);
  assert.equal(await first.session(), null);
  assert.ok((await second.session()) && (await colleague.session()));
});

test("allowed addresses: others are refused with the reason and logged, named people may come from anywhere", async () => {
  const { workspaceId, admin, agent } = await agency();
  const context = await contextOf(admin, workspaceId);
  const office = { ...DEFAULT_RULES, allowedAddresses: ["203.0.113.0/24"] };
  await assert.rejects(saveRules(context, office, "198.51.100.7"), { code: "invalid" });
  await assert.rejects(saveRules(context, office, null), { code: "invalid" });
  await saveRules(context, { ...office, anywhereIds: [admin] }, "198.51.100.7");
  const outside = await signedIn(agent);
  const refused = await visit(outside, "198.51.100.7");
  assert.deepEqual(refused.state === "address_refused" && refused.address, "198.51.100.7");
  assert.equal((await visit(outside, null)).state, "address_refused");
  assert.equal((await visit(outside, "203.0.113.9")).state, "ok");
  assert.equal((await visit(await signedIn(admin), "198.51.100.7")).state, "ok");
  assert.ok((await outcomes(workspaceId)).includes("address"));
  const [entry] = await workspaceDb(workspaceId).changeEntry.findMany({ where: { recordType: "sign_in" } });
  assert.deepEqual((entry.changes as Record<string, unknown>).allowedAddresses, { from: [], to: ["203.0.113.0/24"] });
});

test("an allowed IPv6 address names one computer, so the session keeps the whole address", async () => {
  const { agent } = await agency({ allowedAddresses: ["2001:db8::5"] });
  const browser = await signedIn(agent, "2001:db8::5");
  assert.equal((await sessionOf(browser))?.ipAddress, "2001:db8::5");
  assert.equal((await visit(browser, (await sessionOf(browser))!.ipAddress)).state, "ok");
});

test("the log lists every attempt with address and browser, never a password, and forgets after 90 days", async () => {
  const { workspaceId, agent } = await agency();
  const email = await emailOf(agent);
  for (let attempt = 0; attempt < 5; attempt += 1)
    await new Browser("192.0.2.44").post("/sign-in/email", { email, password: "guess number one" });
  await new Browser("192.0.2.44").post("/sign-in/email", { email, password: PASSWORD });
  await new Browser("192.0.2.44").post("/sign-in/email", { email, password: PASSWORD });
  const { entries } = await readSignIns(workspaceDb(workspaceId) as never, { personId: agent });
  assert.deepEqual(
    entries.map((entry) => entry.outcome),
    ["locked", ...Array(5).fill("wrong_password")],
  );
  assert.deepEqual([entries[0].address, entries[0].browser, entries[0].person], ["192.0.2.44", "Test browser", "Ben Agent"]);
  assert.ok(!JSON.stringify(entries).includes("guess"));
  await systemDb().signInEntry.updateMany({
    where: { id: entries[0].id },
    data: { createdAt: new Date(Date.now() - 91 * 86_400_000) },
  });
  await cleanSignInLog();
  assert.equal((await outcomes(workspaceId)).length, 5);
});

test("a known password does not reset the count of wrong codes", async () => {
  const { agent } = await agency();
  const email = await emailOf(agent);
  await systemDb().user.update({ where: { id: agent }, data: { twoFactorEnabled: true } });
  const statuses = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const browser = new Browser();
    const first = await browser.post("/sign-in/email", { email, password: PASSWORD });
    if (first.status !== 200) {
      statuses.push(first.status);
      break;
    }
    await browser.post("/two-factor/send-otp", {});
    statuses.push((await browser.post("/two-factor/verify-otp", { code: "abcdef" })).status);
  }
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429]);
});

test("only allowed ways of the second step can be turned on, and a required one holds people back", async () => {
  const { agent, workspaceId } = await agency({ requireTwoStep: true, twoStepByEmail: false });
  const browser = await signedIn(agent);
  assert.equal((await visit(browser)).state, "needs_two_step");
  assert.equal((await browser.post("/two-factor/enable", { password: PASSWORD, method: "otp" })).data?.code, "WAY_OFF");
  assert.equal((await browser.post("/two-factor/enable", { password: PASSWORD, method: "totp" })).status, 200);
  await systemDb().user.update({ where: { id: agent }, data: { twoFactorEnabled: true } });
  const seen = await visit(browser);
  assert.equal(seen.state === "ok" && seen.context.workspaceId, workspaceId);
});

test("people end their own sessions, admins those of the workspace, nobody foreign ones", async () => {
  const { workspaceId, admin, agent } = await agency();
  const stranger = await agency();
  const [one, two, boss, foreign] = [
    await signedIn(agent),
    await signedIn(agent),
    await signedIn(admin),
    await signedIn(stranger.agent),
  ];
  for (const browser of [one, two, boss, foreign]) await visit(browser);
  const ids = await Promise.all([one, two, boss, foreign].map(async (browser) => (await sessionOf(browser))!.id));
  assert.deepEqual((await listSessions({ userId: agent }, ids[0])).map((row) => row.current).sort(), [false, true]);
  assert.equal((await listSessions({ workspaceId }, ids[2])).length, 3);
  await assert.rejects(endSession({ userId: agent }, ids[2]), { code: "not_found" });
  await endSession({ userId: agent }, ids[1]);
  const context = await contextOf(admin, workspaceId);
  await assert.rejects(endSessionAsAdmin(context, ids[3]), { code: "not_found" });
  await endSessionAsAdmin(context, ids[0]);
  assert.deepEqual([await one.session(), await two.session()], [null, null]);
  assert.ok((await boss.session()) && (await foreign.session()));
});

test("log in as: own password, regular users of this workspace, both names, one hour", async () => {
  const { workspaceId, admin, agent } = await agency();
  const [stranger, second] = [await agency(), await makePerson(workspaceId, "ADMIN")];
  const browser = await signedIn(admin);
  const session = (await sessionOf(browser))!;
  const context = await contextOf(admin, workspaceId);
  await assert.rejects(logInAs(context, session, agent, "not the password"), { code: "invalid" });
  await assert.rejects(logInAs(context, session, second, PASSWORD), { code: "forbidden" });
  await assert.rejects(logInAs(context, session, stranger.agent, PASSWORD), { code: "not_found" });
  await assert.rejects(logInAs(await contextOf(agent, workspaceId), session, second, PASSWORD), { code: "forbidden" });
  await logInAs(context, session, agent, PASSWORD);

  const seen = await visit(browser);
  assert.ok(seen.state === "ok");
  assert.deepEqual([seen.context.user.id, seen.context.access.admin, seen.context.accountLocked], [agent, false, true]);
  assert.deepEqual(seen.context.actor, { kind: "PERSON", id: admin, name: "Ada Admin as Ben Agent" });
  assert.equal(
    (await browser.post("/change-password", { currentPassword: PASSWORD, newPassword: "a much better one" })).data?.code,
    "ACCOUNT_LOCKED",
  );
  await assert.rejects(logInAs(seen.context, session, agent, PASSWORD), { code: "forbidden" });
  const entry = await workspaceDb(workspaceId).changeEntry.findFirstOrThrow({ where: { action: "logged_in_as" } });
  assert.deepEqual([entry.actorName, entry.recordLabel], ["Ada Admin", "Ben Agent"]);

  const viewer = async () => {
    const found = await visit(browser);
    return found.state === "ok" ? found.context.user.id : found.state;
  };
  // Becoming an admin, running out of time and stopping all lead back to the admin's own view.
  await changePerson(context, agent, { kind: "ADMIN", roleIds: [], teamIds: [], defaultTeamId: null });
  assert.equal(await viewer(), admin);
  await changePerson(context, agent, { kind: "REGULAR", roleIds: [], teamIds: [], defaultTeamId: null });
  assert.equal(await viewer(), agent);
  const { actingUntil } = (await sessionOf(browser))!;
  assert.ok(actingUntil!.getTime() - Date.now() <= 3_600_000);
  await systemDb().session.update({ where: { id: session.id }, data: { actingUntil: new Date(Date.now() - 1) } });
  assert.equal(await viewer(), admin);
  await logInAs(context, session, agent, PASSWORD);
  await stopActing(session);
  assert.equal(await viewer(), admin);
});

test("addresses, encryption and return paths", () => {
  assert.deepEqual(parseRange("203.0.113.7"), { address: "203.0.113.7", prefix: 32, family: "ipv4" });
  for (const wrong of ["", "203.0.113", "203.0.113.0/33", "203.0.113.0/", "2001:db8::/129", "example.com", "1.2.3.4/8/9"])
    assert.equal(parseRange(wrong), null, wrong);
  assert.equal(inRanges("::ffff:203.0.113.7", ["203.0.113.0/24"]), true);
  assert.equal(inRanges("2001:db8::7", ["2001:db8::/32"]), true);
  for (const inside of [
    "127.0.0.1",
    "10.2.3.4",
    "172.20.0.2",
    "192.168.1.1",
    "169.254.169.254",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:10.0.0.1",
    "0.0.0.0",
    "64:ff9b::a00:1",
  ])
    assert.equal(isPublicAddress(inside), false, inside);
  for (const outside of ["8.8.8.8", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(outside), true, outside);
  // The proxy appends the address it saw. Entries before that come from the caller.
  assert.equal(addressOf(new Headers({ "x-forwarded-for": "203.0.113.1, 198.51.100.7" })), "198.51.100.7");

  const stored = encrypt("secret", "place one");
  assert.equal(decrypt(stored, "place one"), "secret");
  assert.throws(() => decrypt(stored, "place two"));
  assert.notEqual(stored, encrypt("secret", "place one"));

  assert.equal(nextPath("/contacts?view=mine"), "/contacts?view=mine");
  for (const wrong of [
    "//example.com",
    "/\\example.com",
    "/\t/example.com",
    "/\n/example.com",
    "https://example.com",
    "/sign-in",
    "",
    null,
  ])
    assert.equal(nextPath(wrong), "/today", String(wrong));
});
