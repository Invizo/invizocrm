import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import {
  callerOfKey,
  createKey,
  endAllConnections,
  endConnection,
  forgetOldCalls,
  KEY_START,
  LIMITS,
  listCalls,
  listConnections,
  MOST_CONNECTIONS,
  noteCall,
  overLimit,
  readAppAccess,
  saveAppAccess,
  type Caller,
} from "@/lib/apps/connections";
import { DEFAULT_RULES, saveRules } from "@/lib/auth/rules";
import { hashToken } from "@/lib/auth/tokens";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import { readHistory } from "@/lib/history/read";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { contextOf, join, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

let workspace = "";
let other = "";
let boss: CrmContext;
let ann: CrmContext;
let bob: CrmContext;
let agents = "";
let helpers = "";
const code = (wanted: string) => (error: unknown) => (error as { code?: string }).code === wanted;
const refusal = async (key: string, address: string | null = null, now = new Date()) => {
  const found = await callerOfKey(key, address, now);
  return "refused" in found ? found.refused : "answered";
};
const caller = async (key: string): Promise<Caller> => {
  const found = await callerOfKey(key);
  assert.ok(!("refused" in found), "the key is answered");
  return found;
};

before(async () => {
  workspace = await makeWorkspace("Apps");
  other = await makeWorkspace("Another agency");
  agents = await makeRole(workspace, "Agent");
  helpers = await makeRole(workspace, "Helper");
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada Boss" }), workspace);
  ann = await contextOf(await makePerson(workspace, "REGULAR", { name: "Ann", roleIds: [agents] }), workspace);
  bob = await contextOf(await makePerson(workspace, "REGULAR", { name: "Bob", roleIds: [helpers] }), workspace);
});
beforeEach(async () => {
  await workspaceDb(workspace).appConnection.deleteMany();
  await workspaceDb(workspace).membership.updateMany({ data: { deactivatedAt: null } });
  await saveRules(boss, DEFAULT_RULES, null);
  await saveAppAccess(boss, { allowed: true, roleIds: [] });
});
after(async () => {
  await removeWorkspaces(workspace, other);
  await closeRateLimit();
  await closeDb();
});

test("AI app access is off until an admin allows it, and only an admin changes that", async () => {
  const fresh = await makeWorkspace("Fresh");
  try {
    const admin = await contextOf(await makePerson(fresh, "ADMIN"), fresh);
    const agent = await contextOf(await makePerson(fresh, "REGULAR"), fresh);
    assert.deepEqual(await readAppAccess(fresh), { allowed: false, roleIds: [] });
    await assert.rejects(createKey(admin, { name: "Desk", days: 30 }), code("forbidden"), "not even an admin while it is off");
    await assert.rejects(saveAppAccess(agent, { allowed: true, roleIds: [] }), code("forbidden"));
    await saveAppAccess(admin, { allowed: true, roleIds: [] });
    assert.ok((await createKey(agent, { name: "Desk", days: 30 })).key);
    await assert.rejects(
      saveAppAccess(admin, { allowed: true, roleIds: [agents] }),
      code("invalid"),
      "a role of another workspace",
    );
  } finally {
    await removeWorkspaces(fresh);
  }
});

test("a key is shown once and stored only as a hash", async () => {
  const { id, key } = await createKey(ann, { name: "Claude Desktop", days: 30 });
  assert.ok(key.startsWith(KEY_START) && key.length > 50);
  const row = await workspaceDb(workspace).appConnection.findUniqueOrThrow({ where: { id } });
  assert.equal(row.keyHash, hashToken(key));
  assert.equal(row.keyEnd, key.slice(-4));
  assert.equal(JSON.stringify(row).includes(key.slice(KEY_START.length)), false, "the key is in no column");
  const [mine] = await listConnections(ann);
  assert.equal(JSON.stringify(mine).includes(key.slice(KEY_START.length, -4)), false, "and in no list");
  assert.deepEqual(
    {
      name: mine.name,
      kind: mine.kind,
      keyEnd: mine.keyEnd,
      mayChange: mine.mayChange,
      state: mine.state,
      person: mine.person.name,
    },
    { name: "Claude Desktop", kind: "key", keyEnd: key.slice(-4), mayChange: false, state: "open", person: "Ann" },
  );
  const days = (new Date(mine.expiresAt!).getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 29.9 && days <= 30, "it ends after the days chosen");
  const history = JSON.stringify(await readHistory(boss.db, boss.access, { recordType: "appConnection", recordId: id }));
  assert.ok(
    history.includes("Claude Desktop") && !history.includes(key.slice(KEY_START.length)),
    "the history names it without the key",
  );
});

test("a key needs a name and one of the end dates on offer", async () => {
  await assert.rejects(createKey(ann, { name: " ", days: 30 }), /name/);
  await assert.rejects(createKey(ann, { name: "Desk", days: 400 as 365 }));
  await assert.rejects(createKey(ann, { name: "Desk" } as never), "never without an end date");
});

test("the key answers with the person's rights as they are now, and names the app", async () => {
  const { key } = await createKey(ann, { name: "Claude Desktop", days: 7, mayChange: true });
  const found = await caller(key);
  assert.equal(found.context.user.id, ann.user.id);
  assert.equal(found.context.workspaceId, workspace);
  assert.equal(found.context.access.admin, false);
  assert.deepEqual(found.context.actor, { kind: "PERSON", id: ann.user.id, name: "Ann", via: "Claude Desktop" });
  assert.equal(found.connection.mayChange, true);
  assert.equal((await caller((await createKey(ann, { name: "Reader", days: 7 })).key)).connection.mayChange, false);

  assert.equal(await refusal(`${KEY_START}${"x".repeat(43)}`), "unknown");
  assert.equal(await refusal(key.slice(0, -1)), "unknown");
  assert.equal(await refusal(key.slice(KEY_START.length)), "unknown", "only with its start");
  assert.equal(await refusal(`${key}${"x".repeat(300)}`), "unknown");
});

test("a key stops when it is ended, when its end date has passed and when access is turned off", async () => {
  const { id, key } = await createKey(ann, { name: "Desk", days: 7 });
  assert.equal(await refusal(key, null, new Date(Date.now() + 6.9 * 86_400_000)), "answered");
  assert.equal(await refusal(key, null, new Date(Date.now() + 7.1 * 86_400_000)), "expired");

  await saveAppAccess(boss, { allowed: false, roleIds: [] });
  assert.equal(await refusal(key), "off");
  await saveAppAccess(boss, { allowed: true, roleIds: [] });
  assert.equal(await refusal(key), "answered");

  await endConnection(ann, id);
  assert.equal(await refusal(key), "ended");
  assert.equal((await listConnections(ann))[0].state, "ended");
  await endConnection(ann, id);
});

test("a key stops at the next call when the person leaves", async () => {
  const { key } = await createKey(ann, { name: "Desk", days: 365 });
  assert.equal(await refusal(key), "answered");

  await workspaceDb(workspace).membership.updateMany({ where: { userId: ann.user.id }, data: { deactivatedAt: new Date() } });
  assert.equal(await refusal(key), "left", "deactivated");
  await workspaceDb(workspace).membership.updateMany({ where: { userId: ann.user.id }, data: { deactivatedAt: null } });
  assert.equal(await refusal(key), "answered");

  // Someone who also works for another agency keeps that workspace, and the key of this one still stops.
  const cat = await makePerson(workspace, "REGULAR", { name: "Cat", roleIds: [agents] });
  await join(other, cat, "ADMIN");
  const hers = await createKey(await contextOf(cat, workspace), { name: "Desk", days: 365 });
  assert.equal((await caller(hers.key)).context.workspaceId, workspace);
  await systemDb().membership.deleteMany({ where: { userId: cat, workspaceId: workspace } });
  assert.equal(await refusal(hers.key), "left", "removed here, still a member elsewhere");
});

test("only the chosen roles connect an app, and a key stops when its role is taken out", async () => {
  await saveAppAccess(boss, { allowed: true, roleIds: [agents] });
  await assert.rejects(createKey(bob, { name: "Desk", days: 30 }), code("forbidden"));
  const { key } = await createKey(ann, { name: "Desk", days: 30 });
  assert.ok((await createKey(boss, { name: "Desk", days: 30 })).key, "an admin always may");

  await saveAppAccess(boss, { allowed: true, roleIds: [helpers] });
  assert.equal(await refusal(key), "role");
  assert.ok((await createKey(bob, { name: "Desk", days: 30 })).key);
  const history = JSON.stringify(await readHistory(boss.db, boss.access, { recordType: "workspace", recordId: workspace }));
  assert.ok(history.includes("Agent") && history.includes("Helper"), "the history says which roles");
});

test("the sign-in rules of the workspace count for a key too", async () => {
  const { key } = await createKey(ann, { name: "Desk", days: 30 });
  await saveRules(boss, { ...DEFAULT_RULES, allowedAddresses: ["203.0.113.0/24"], anywhereIds: [boss.user.id] }, "203.0.113.9");
  assert.equal(await refusal(key, "203.0.113.20"), "answered");
  assert.equal(await refusal(key, "198.51.100.7"), "address");
  assert.equal(await refusal(key, null), "address");

  await saveRules(boss, { ...DEFAULT_RULES, requireTwoStep: true }, null);
  assert.equal(await refusal(key), "sign_in", "no second step set up, so no sign-in and no key");
  const sso = await createKey(ann, { name: "From the company's sign-in", days: 30 }, { method: "OIDC" });
  assert.equal(await refusal(sso.key), "answered", "there the provider asks for the second step");
});

test("nobody makes a key in another person's name", async () => {
  const acting = { ...ann, acting: { adminName: "Ada Boss", until: new Date(Date.now() + 60_000) } };
  await assert.rejects(createKey(acting, { name: "Desk", days: 30 }), code("forbidden"));
});

test("a person sees and ends their own connections, an admin everyone's", async () => {
  const hers = await createKey(ann, { name: "Ann's desk", days: 30 });
  const his = await createKey(bob, { name: "Bob's desk", days: 30 });
  assert.deepEqual(
    (await listConnections(ann)).map((row) => row.name),
    ["Ann's desk"],
  );
  await assert.rejects(listConnections(ann, { all: true }), code("forbidden"));
  assert.deepEqual((await listConnections(boss, { all: true })).map((row) => row.name).sort(), ["Ann's desk", "Bob's desk"]);
  await assert.rejects(endConnection(ann, his.id), code("not_found"), "not found, not refused: nothing is revealed");
  await assert.rejects(listCalls(ann, his.id), code("not_found"));
  await endConnection(boss, his.id);
  assert.equal(await refusal(his.key), "ended");
  assert.equal(await refusal(hers.key), "answered");

  const stranger = await contextOf(await makePerson(other, "ADMIN"), other);
  await assert.rejects(endConnection(stranger, hers.id), code("not_found"), "another workspace");
  assert.deepEqual(await listConnections(stranger, { all: true }), []);
});

test("an admin ends every connection at once", async () => {
  const keys = [await createKey(ann, { name: "One", days: 30 }), await createKey(bob, { name: "Two", days: 30 })];
  await assert.rejects(endAllConnections(ann), code("forbidden"));
  assert.equal(await endAllConnections(boss), 2);
  for (const { key } of keys) assert.equal(await refusal(key), "ended");
  assert.equal(await endAllConnections(boss), 0);
});

test("a person has a limited number of open connections", async () => {
  const db = workspaceDb(workspace);
  const data = { workspaceId: workspace, userId: ann.user.id, name: "Filler", expiresAt: new Date(Date.now() + 86_400_000) };
  await db.appConnection.createMany({ data: Array.from({ length: MOST_CONNECTIONS }, () => data) });
  await assert.rejects(createKey(ann, { name: "One more", days: 30 }), code("invalid"));
  await db.appConnection.updateMany({ where: { name: "Filler" }, data: { endedAt: new Date() } });
  assert.ok((await createKey(ann, { name: "One more", days: 30 })).key, "ended ones do not count");
});

test("calls are counted per connection, and the app is told how long to wait", async () => {
  const { connection } = await caller((await createKey(ann, { name: "Loop", days: 30 })).key);
  for (let call = 0; call < LIMITS.connection; call += 1) assert.equal(await overLimit(connection), null);
  const wait = await overLimit(connection);
  assert.ok(wait !== null && wait >= 1 && wait <= 60, `told to wait ${wait} seconds`);
  const second = await caller((await createKey(bob, { name: "Calm", days: 30 })).key);
  assert.equal(await overLimit(second.connection), null, "another connection is not held up");
});

test("what a connection called is written down, kept for a while and then forgotten", async () => {
  const { id, key } = await createKey(ann, { name: "Desk", days: 30 });
  const { connection } = await caller(key);
  assert.equal((await listConnections(ann))[0].lastUsedAt, null);
  const early = new Date(Date.now() - 31 * 86_400_000);
  await noteCall(connection, "search_records", "ok", null, early);
  await noteCall(connection, "open_record", "ok", { type: "lead", id: "abc" });
  await noteCall(connection, "add_note", "refused");
  assert.deepEqual(
    (await listCalls(ann, id)).map(({ name, outcome, recordType, link }) => [name, outcome, recordType, link]),
    [
      ["add_note", "refused", null, null],
      ["open_record", "ok", "lead", "/leads/abc"],
      ["search_records", "ok", null, null],
    ],
  );
  assert.equal((await listCalls(boss, id)).length, 3, "an admin reads them too");
  assert.ok((await listConnections(ann))[0].lastUsedAt, "and when it was last used");
  assert.ok((await forgetOldCalls()) >= 1);
  assert.deepEqual(
    (await listCalls(ann, id)).map((call) => call.name),
    ["add_note", "open_record"],
  );
});
