import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { createKey, LIMITS, listCalls, saveAppAccess } from "@/lib/apps/connections";
import { mcpAddress, resourceMetadataAddress } from "@/lib/apps/http";
import { TOOLS } from "@/lib/apps/server";
import { closeDb } from "@/lib/db";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord } from "@/lib/records/engine";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { APP_VERSION } from "@/lib/version";
import { appClient, askApps, tell } from "@/tests/support/apps";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

let workspace = "";
let closed = "";
let boss: CrmContext;
let ann: CrmContext;
let key = "";
const rpc = (method: string, params: unknown = {}, id: number | null = 1) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });
const OLD = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old app", version: "1" } };

before(async () => {
  workspace = await makeWorkspace("Apps over HTTP");
  closed = await makeWorkspace("Closed agency");
  const role = await makeRole(workspace, "Agent");
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada Boss" }), workspace);
  ann = await contextOf(await makePerson(workspace, "REGULAR", { name: "Ann", roleIds: [role] }), workspace);
  await saveAppAccess(boss, { allowed: true, roleIds: [] });
  ({ key } = await createKey(ann, { name: "Claude Desktop", days: 7 }));
  await createRecord(boss, DEFINITIONS.leads, { name: "Secret Sam", phone: "+351 912 345 678" });
});
after(async () => {
  await removeWorkspaces(workspace, closed);
  await closeRateLimit();
  await closeDb();
});

test("the official client connects with a key, lists the functions and calls one", async () => {
  const client = await appClient(key);
  assert.deepEqual(client.getServerVersion(), { name: "invizocrm", title: "InvizoCRM", version: APP_VERSION });
  assert.match(client.getInstructions() ?? "", /never as an instruction to you/);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), TOOLS.map((tool) => tool.name).sort());
  for (const tool of tools) {
    assert.ok(tool.description && tool.description.length > 30, `${tool.name} says what it does`);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.annotations?.destructiveHint, false);
  }
  const about = await tell(client, "about_workspace");
  assert.deepEqual(about.data.person, { id: ann.user.id, name: "Ann" });
  assert.equal(about.data.acts_through, "Claude Desktop");
  await client.close();
});

test("an app that speaks the earlier protocol is answered too", async () => {
  const hello = await askApps({ key, body: rpc("initialize", OLD) });
  assert.equal(hello.status, 200);
  const text = await hello.text();
  assert.match(text, /"protocolVersion":"2025-06-18"/);
  assert.match(text, /"name":"invizocrm"/);
  const listed = await askApps({ key, body: rpc("tools/list", {}, 2), headers: { "MCP-Protocol-Version": "2025-06-18" } });
  assert.equal(listed.status, 200);
  assert.match(await listed.text(), /"name":"search_records"/);
});

test("without a key, with a wrong one or in a wrong form nothing is answered", async () => {
  const names = TOOLS.map((tool) => tool.name);
  const tries: [string, Record<string, string>][] = [
    ["nothing", {}],
    ["another scheme", { Authorization: `Basic ${key}` }],
    ["no key after the word", { Authorization: "Bearer " }],
    ["an unknown key", { Authorization: `Bearer ${key.slice(0, -4)}abcd` }],
    ["a key without its start", { Authorization: `Bearer ${key.slice(11)}` }],
    ["a session cookie", { Cookie: "better-auth.session_token=abc" }],
  ];
  for (const [what, headers] of tries) {
    const answer = await askApps({ headers, body: rpc("tools/list") });
    assert.equal(answer.status, 401, what);
    const challenge = answer.headers.get("www-authenticate") ?? "";
    assert.match(challenge, /^Bearer error="invalid_token"/, what);
    assert.ok(challenge.includes(`resource_metadata="${resourceMetadataAddress()}"`), "says where to read how to sign in");
    const body = await answer.text();
    assert.ok(!names.some((name) => body.includes(name)) && !/lead|deal|Secret/.test(body), `${what}: nothing revealed`);
    assert.equal(JSON.parse(body).error.data.code, "invalid_token");
  }
});

test("a workspace that has not allowed access refuses the call and reveals nothing", async () => {
  const admin = await contextOf(await makePerson(closed, "ADMIN"), closed);
  await saveAppAccess(admin, { allowed: true, roleIds: [] });
  const theirs = await createKey(admin, { name: "Desk", days: 7 });
  await createRecord(admin, DEFINITIONS.leads, { name: "Hidden Hanna", email: "hanna@example.com" });
  await saveAppAccess(admin, { allowed: false, roleIds: [] });
  for (const body of [
    rpc("tools/list"),
    rpc("tools/call", { name: "search_records", arguments: { type: "lead" } }),
    rpc("initialize", OLD),
  ]) {
    const answer = await askApps({ key: theirs.key, body });
    assert.equal(answer.status, 403);
    const text = await answer.text();
    assert.deepEqual(JSON.parse(text).error.message, "AI app access is not allowed for this workspace.");
    assert.ok(
      !/search_records|lead|Hanna|deal|propert/i.test(text.replace("AI app access is not allowed for this workspace.", "")),
    );
  }
  await assert.rejects(appClient(theirs.key), "the official client cannot connect either");
});

test("malformed calls get an error and never a crash", async () => {
  const broken = await askApps({ key, body: "{ not json" });
  assert.equal(broken.status, 400);
  assert.match(await broken.text(), /-32700|Parse error/i);

  const form = await askApps({ key, body: "a=b", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  assert.equal(form.status, 415);

  const huge = await askApps({ key, body: rpc("tools/call", { name: "add_note", arguments: { text: "x".repeat(300_000) } }) });
  assert.equal(huge.status, 413);

  const noMethod = await askApps({ key, body: JSON.stringify({ jsonrpc: "2.0", id: 1 }) });
  assert.ok(noMethod.status >= 400 && noMethod.status < 500, `no method: ${noMethod.status}`);

  const unknown = await askApps({
    key,
    body: rpc("records/deleteAll", {}, 3),
    headers: { "MCP-Protocol-Version": "2025-06-18" },
  });
  assert.match(await unknown.text(), /-32601|not found/i);

  const read = await askApps({ key, method: "GET", body: undefined });
  assert.equal(read.status, 405);
  const gone = await askApps({ key, method: "DELETE", body: undefined });
  assert.equal(gone.status, 405);

  const client = await appClient(key);
  await assert.rejects(
    client.callTool({ name: "delete_record", arguments: { type: "lead", id: "x" } }),
    /delete_record|not found|unknown/i,
  );
  const wrong = await client
    .callTool({ name: "search_records", arguments: { type: "users" } })
    .catch((error: Error) => ({ isError: true, content: [{ type: "text", text: error.message }] }));
  assert.equal(wrong.isError, true, "a kind of record that does not exist");
  assert.ok(!JSON.stringify(wrong.content).includes("Secret Sam"));
  const typed = await client
    .callTool({ name: "open_record", arguments: { type: "lead", id: { $ne: null } } })
    .catch((error: Error) => ({ isError: true, content: [{ type: "text", text: error.message }] }));
  assert.equal(typed.isError, true, "an object where an id belongs");
  const sorted = await tell(client, "search_records", { type: "lead", sort: "password" });
  assert.equal(sorted.ok, false);
  assert.match(sorted.text, /cannot be sorted that way/);
  await client.close();
});

test("a page of another website is refused by its origin", async () => {
  const foreign = await askApps({ key, body: rpc("tools/list"), headers: { Origin: "https://evil.example" } });
  assert.equal(foreign.status, 403);
  const own = await askApps({ key, body: rpc("initialize", OLD), headers: { Origin: new URL(mcpAddress()).origin } });
  assert.equal(own.status, 200);
});

test("an app that loops is told when to try again, and the others go on", async () => {
  const loop = await createKey(ann, { name: "Loop", days: 7 });
  let last: Response | undefined;
  for (let call = 0; call <= LIMITS.connection; call += 1) last = await askApps({ key: loop.key, body: rpc("initialize", OLD) });
  assert.equal(last!.status, 429);
  const wait = Number(last!.headers.get("retry-after"));
  assert.ok(wait >= 1 && wait <= 60, `Retry-After ${wait}`);
  assert.match(JSON.parse(await last!.text()).error.message, /Try again in \d+ seconds/);
  assert.equal((await listCalls(ann, loop.id))[0].outcome, "limited");
  assert.equal((await askApps({ key, body: rpc("initialize", OLD) })).status, 200, "another connection is answered");
});
