import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { GET as whoGet } from "@/app/api/v1/route";
import { GET as listGet, POST as listPost } from "@/app/api/v1/[resource]/route";
import { DELETE as oneDelete, GET as oneGet, PATCH as onePatch } from "@/app/api/v1/[resource]/[id]/route";
import type { CrmContext } from "@/lib/access/context";
import { API_TYPES, REQUEST_KEY_HEADER, type ApiType } from "@/lib/api/choices";
import { describeApi } from "@/lib/api/describe";
import {
  API_KEY_START,
  API_LIMITS,
  createApiKey,
  forgetOldApiCalls,
  listApiCalls,
  listApiKeys,
  MOST_API_KEYS,
  revokeApiKey,
} from "@/lib/api/keys";
import { RESOURCES } from "@/lib/api/resources";
import { closeDb, workspaceDb } from "@/lib/db";
import { readHistory } from "@/lib/history/read";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord } from "@/lib/records/engine";
import { saveLeadRules } from "@/lib/records/leads";
import { closeRateLimit, countUse } from "@/lib/security/rate-limit";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

let workspace = "";
let other = "";
let boss: CrmContext;
let second: CrmContext;
let ann: CrmContext;
let elsewhere: CrmContext;
let harriet = "";
let wish = "";
let contact = "";
let foreign = "";
const code = (wanted: string) => (error: unknown) => (error as { code?: string }).code === wanted;

// Each test reads other fields of the answer.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;
type Answer = { status: number; body: Body; headers: Headers };
/** One request through the route handlers, as it arrives over HTTP. */
async function call(
  method: string,
  path: string,
  key: string | null,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Answer> {
  const url = new URL(`https://crm.example.com/api/v1${path}`);
  const [resource, id] = url.pathname.replace("/api/v1", "").split("/").filter(Boolean);
  const request = new Request(url, {
    method,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const handler = !resource
    ? () => whoGet(request)
    : id
      ? { GET: oneGet, PATCH: onePatch, DELETE: oneDelete }[method]
      : { GET: listGet, POST: listPost }[method];
  assert.ok(handler, `${method} ${path} has a handler`);
  const response = await handler(request, { params: Promise.resolve({ resource, id }) } as never);
  return { status: response.status, body: (await response.json()) as Body, headers: response.headers };
}
const keyFor = async (types: ApiType[], mayWrite = false, by = boss, name = "Tool") =>
  (await createApiKey(by, { name, types, mayWrite, days: 30 })).key;
const names = (answer: Answer) => (answer.body.data as { name: string }[]).map((row) => row.name).sort();

before(async () => {
  workspace = await makeWorkspace("API", { country: "US" });
  other = await makeWorkspace("Elsewhere", { country: "US" });
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada Boss" }), workspace);
  second = await contextOf(await makePerson(workspace, "ADMIN", { name: "Sam Second" }), workspace);
  const agents = await makeRole(workspace, "Agent");
  ann = await contextOf(await makePerson(workspace, "REGULAR", { name: "Ann Agent", roleIds: [agents] }), workspace);
  elsewhere = await contextOf(await makePerson(other, "ADMIN", { name: "Eve Elsewhere" }), other);
  contact = await createRecord(boss, DEFINITIONS.contacts, { name: "Carla Contact", emails: ["carla@example.com"] });
  harriet = await createRecord(boss, DEFINITIONS.leads, {
    name: "Harriet Hidden",
    email: "harriet@example.com",
    assignedToId: ann.user.id,
  });
  wish = await createRecord(boss, DEFINITIONS.requests, { contactId: contact, purpose: "SALE" });
  await createRecord(boss, DEFINITIONS.leads, { name: "Oscar Own", email: "oscar@example.com" });
  foreign = await createRecord(elsewhere, DEFINITIONS.leads, { name: "Foreign Fay", email: "fay@example.com" });
});
after(async () => {
  await removeWorkspaces(workspace, other);
  await Promise.all([closeQueue(), closeRateLimit(), closeDb()]);
});

test("only admins make, list and withdraw keys, and a key is shown once", async () => {
  await assert.rejects(createApiKey(ann, { name: "Mine", types: ["lead"], days: 30 }), code("forbidden"));
  await assert.rejects(listApiKeys(ann), code("forbidden"));
  await assert.rejects(
    createApiKey({ ...boss, acting: { adminName: "Ada", until: new Date() } }, { name: "x", types: ["lead"], days: 30 }),
    code("forbidden"),
  );
  await assert.rejects(createApiKey(boss, { name: "x", types: [], days: 30 }), /kind of record/);
  await assert.rejects(createApiKey(boss, { name: "x", types: ["lead"], days: 7 as never }));
  const { id, key } = await createApiKey(boss, { name: "Website form", types: ["lead", "note"], mayWrite: true, days: 90 });
  assert.ok(key.startsWith(API_KEY_START) && key.length > 40);
  const listed = await listApiKeys(boss);
  const view = listed.find((row) => row.id === id);
  assert.deepEqual(
    {
      name: view?.name,
      types: view?.types,
      mayWrite: view?.mayWrite,
      state: view?.state,
      owner: view?.owner.name,
      end: view?.keyEnd,
    },
    { name: "Website form", types: ["lead", "note"], mayWrite: true, state: "open", owner: "Ada Boss", end: key.slice(-4) },
  );
  assert.ok(!JSON.stringify(listed).includes(key), "the key is not listed");
  const stored = await workspaceDb(workspace).apiKey.findUniqueOrThrow({ where: { id } });
  assert.ok(!JSON.stringify(stored).includes(key), "the key is not stored");
  const days = (new Date(view!.expiresAt).getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 89 && days <= 90);

  // Withdrawn at once.
  assert.equal((await call("GET", "/", key)).body.key, "Website form");
  await revokeApiKey(second, id);
  const refused = await call("GET", "/leads", key);
  assert.deepEqual([refused.status, refused.body.error.code], [401, "key_withdrawn"]);
  assert.equal((await listApiKeys(boss)).find((row) => row.id === id)?.state, "revoked");
  const history = await readHistory(workspaceDb(workspace), boss.access, { recordType: "apiKey", recordId: id });
  assert.deepEqual(history.entries.map((entry) => `${entry.by} ${entry.action}`).sort(), [
    "Ada Boss created",
    "Sam Second removed",
  ]);
});

test("a request without a key, or with one that is unknown, past its date or of someone who left, is refused", async () => {
  assert.deepEqual(
    [(await call("GET", "/leads", null)).status, (await call("GET", "/leads", null)).body.error.code],
    [401, "no_key"],
  );
  assert.equal((await call("GET", "/leads", `${API_KEY_START}nothing`)).body.error.code, "key_unknown");
  assert.equal((await call("GET", "/leads", "invizo_app_something")).body.error.code, "key_unknown");
  const key = await keyFor(["lead"], false, second, "Sam's tool");
  assert.equal((await call("GET", "/leads", key)).status, 200);
  const db = workspaceDb(workspace);
  // The key works in the name of the admin who made it, so it stops with them.
  await db.membership.updateMany({ where: { userId: second.user.id }, data: { kind: "REGULAR" } });
  const left = await call("GET", "/leads", key);
  assert.deepEqual([left.status, left.body.error.code], [401, "key_owner_left"]);
  assert.equal((await listApiKeys(boss)).find((row) => row.name === "Sam's tool")?.state, "owner_left");
  await db.membership.updateMany({ where: { userId: second.user.id }, data: { kind: "ADMIN" } });
  assert.equal((await call("GET", "/leads", key)).status, 200);
  await db.apiKey.updateMany({ where: { name: "Sam's tool" }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await call("GET", "/leads", key)).body.error.code, "key_expired");
});

test("the permission test over the API: a key lists, finds and reads only the kinds it was given", async () => {
  const key = await keyFor(["lead"]);
  const list = await call("GET", "/leads", key);
  assert.equal(list.status, 200);
  assert.deepEqual(names(list), ["Harriet Hidden", "Oscar Own"]);
  assert.deepEqual({ page: list.body.page, total: list.body.total }, { page: 1, total: 2 });
  // Filters, search and sorting are the ones of the list on screen.
  assert.deepEqual(names(await call("GET", `/leads?f.assignedToId=${ann.user.id}`, key)), ["Harriet Hidden"]);
  assert.deepEqual(names(await call("GET", "/leads?q=oscar", key)), ["Oscar Own"]);
  assert.deepEqual(
    (await call("GET", "/leads?sort=name&dir=desc", key)).body.data.map((row: { name: string }) => row.name),
    ["Oscar Own", "Harriet Hidden"],
  );
  assert.equal((await call("GET", "/leads?sort=notes", key)).status, 422, "a field that cannot be sorted");
  assert.equal((await call("GET", "/leads?f.nothing=1", key)).status, 422);

  // Other kinds of record are refused by name, and their ids find nothing under another name.
  for (const name of ["contacts", "properties", "deals", "tasks", "events", "offers", "notes"]) {
    const refused = await call("GET", `/${name}`, key);
    assert.deepEqual([name, refused.status, refused.body.error.code], [name, 403, "forbidden"]);
  }
  assert.equal((await call("GET", `/contacts/${contact}`, key)).status, 403);
  assert.equal((await call("GET", `/leads/${contact}`, key)).status, 404);
  assert.equal((await call("GET", "/people", key)).status, 404);

  const lead = await call("GET", `/leads/${harriet}`, key);
  assert.deepEqual([lead.status, lead.body.name, lead.body.email], [200, "Harriet Hidden", "harriet@example.com"]);
  assert.equal(lead.body.can, undefined, "what a person may do on screen is not part of the API");
  // A request names its contact only for a key that may read contacts. As on screen, the bare id is there.
  const alone = await call("GET", `/requests/${wish}`, await keyFor(["request"]));
  assert.deepEqual([alone.status, alone.body.contactId, alone.body.links.contactId], [200, contact, []]);
  assert.ok(!JSON.stringify(alone.body).includes("Carla"), "the name of the contact stays hidden");
  const both = await call("GET", `/requests/${wish}`, await keyFor(["request", "contact"]));
  assert.deepEqual([both.body.contactId, both.body.links.contactId], [contact, [{ id: contact, name: "Carla Contact" }]]);

  // Nothing of another workspace, by list or by id.
  assert.equal((await call("GET", `/leads/${foreign}`, key)).status, 404);
  assert.ok(!JSON.stringify(list.body).includes("Foreign Fay"));
  const theirs = await keyFor(["lead"], true, elsewhere);
  assert.deepEqual(names(await call("GET", "/leads", theirs)), ["Foreign Fay"]);
  assert.equal((await call("PATCH", `/leads/${harriet}`, theirs, { name: "Taken" })).status, 404);
});

test("a key that only reads cannot change anything, and the refusal is written down", async () => {
  const { id, key } = await createApiKey(boss, { name: "Reports", types: ["lead", "contact", "note"], days: 30 });
  for (const [method, path, body] of [
    ["POST", "/contacts", { name: "New" }],
    ["PATCH", `/contacts/${contact}`, { name: "Changed" }],
    ["DELETE", `/contacts/${contact}`, undefined],
    ["POST", "/notes", { recordType: "contact", recordId: contact, text: "Hello" }],
  ] as const) {
    const refused = await call(method, path, key, body);
    assert.deepEqual([method, refused.status, refused.body.error.message], [method, 403, "This key may only read."]);
  }
  assert.equal((await call("GET", `/contacts/${contact}`, key)).body.name, "Carla Contact");
  const calls = await listApiCalls(boss, id);
  assert.deepEqual(calls.map((entry) => `${entry.method} ${entry.route} ${entry.status}`).sort(), [
    "DELETE contacts 403",
    "GET contacts 200",
    "PATCH contacts 403",
    "POST contacts 403",
    "POST notes 403",
  ]);
  await assert.rejects(listApiCalls(ann, id), code("forbidden"));
  await assert.rejects(listApiCalls(elsewhere, id), code("not_found"));
  assert.equal((await forgetOldApiCalls(new Date(Date.now() + 31 * 86_400_000))) >= 5, true);
});

test("adding, changing and deleting follow the rules of the screens and name the key in the history", async () => {
  const key = await keyFor(["lead", "contact", "task", "note"], true, boss, "Website form");
  // Errors name the field and the reason.
  const wrong = await call("POST", "/leads", key, { name: "", email: "not an address" });
  assert.equal(wrong.status, 422);
  assert.deepEqual([wrong.body.error.code, Object.keys(wrong.body.error.fields).sort()], ["invalid", ["email", "name"]]);

  // A lead that names nobody goes to whom the rules choose.
  await saveLeadRules(boss, { rule: "NEXT_IN_TURN", agentIds: [ann.user.id], areas: {} });
  const made = await call("POST", "/leads", key, { name: "Nora New", email: "Nora@Example.com", phone: "(305) 555-0142" });
  assert.equal(made.status, 201);
  assert.deepEqual(
    [made.body.name, made.body.email, made.body.phone, made.body.assignedToId],
    ["Nora New", "nora@example.com", "+13055550142", ann.user.id],
  );
  const named = await call("POST", "/leads", key, { name: "Paul Picked", email: "paul@example.com", assignedToId: null });
  assert.equal(named.body.assignedToId, null);

  const changed = await call("PATCH", `/leads/${made.body.id}`, key, { status: "CONTACTED" });
  assert.deepEqual([changed.status, changed.body.status, changed.body.name], [200, "CONTACTED", "Nora New"]);
  assert.equal((await call("PATCH", `/leads/${made.body.id}`, key, { status: "NOTHING" })).status, 422);

  // Notes hang on a record the key may use.
  const note = await call("POST", "/notes", key, { recordType: "lead", recordId: made.body.id, text: "Called back." });
  assert.deepEqual(
    [note.status, note.body.text, note.body.author],
    [201, "Called back.", "Ada Boss through the API key Website form"],
  );
  assert.equal(
    (await call("PATCH", `/notes/${note.body.id}`, key, { text: "Called back twice." })).body.text,
    "Called back twice.",
  );
  assert.deepEqual(
    (await call("GET", `/notes?recordType=lead&recordId=${made.body.id}`, key)).body.data.map(
      (row: { text: string }) => row.text,
    ),
    ["Called back twice."],
  );
  assert.equal((await call("GET", "/notes", key)).status, 422);
  const leadsOnly = await keyFor(["lead"], true);
  assert.equal((await call("GET", `/notes?recordType=lead&recordId=${made.body.id}`, leadsOnly)).status, 403);
  // A key for notes and contacts reads no notes of a lead.
  const contactNotes = await keyFor(["contact", "note"], true);
  assert.equal((await call("GET", `/notes?recordType=lead&recordId=${made.body.id}`, contactNotes)).status, 404);
  assert.equal((await call("GET", `/notes/${note.body.id}`, contactNotes)).status, 404);
  assert.equal((await call("DELETE", `/notes/${note.body.id}`, key)).body.deleted, true);

  // Tasks: nobody is given one unless the request says so.
  const task = await call("POST", "/tasks", key, { name: "Send the brochure", recordType: "lead", recordId: made.body.id });
  assert.deepEqual(
    [task.status, task.body.name, task.body.assignedToId, task.body.record.name],
    [201, "Send the brochure", null, "Nora New"],
  );
  assert.equal((await call("PATCH", `/tasks/${task.body.id}`, key, { done: true })).body.doneAt !== null, true);
  assert.deepEqual(names(await call("GET", "/tasks?state=done", key)), ["Send the brochure"]);
  assert.equal((await call("DELETE", `/tasks/${task.body.id}`, key)).status, 200);
  assert.equal((await call("GET", `/tasks/${task.body.id}`, key)).status, 404);

  const gone = await call("DELETE", `/leads/${made.body.id}`, key);
  assert.deepEqual([gone.status, gone.body], [200, { id: made.body.id, deleted: true }]);
  assert.equal((await call("GET", `/leads/${made.body.id}`, key)).status, 404);
  const history = await readHistory(workspaceDb(workspace), boss.access, { recordType: "lead", recordId: made.body.id });
  assert.deepEqual(
    history.entries.map((entry) => `${entry.by}: ${entry.action}`).sort(),
    ["created", "deleted", "updated"].map((action) => `Ada Boss through the API key Website form: ${action}`),
  );
});

test("a repeated create with the same request key makes one record and gets the same answer", async () => {
  const key = await keyFor(["contact"], true);
  const send = (body: unknown, requestKey = "order-7781") =>
    call("POST", "/contacts", key, body, { [REQUEST_KEY_HEADER]: requestKey });
  const first = await send({ name: "Rita Repeat", emails: ["rita@example.com"] });
  const again = await send({ name: "Rita Repeat", emails: ["rita@example.com"] });
  assert.equal(first.status, 201);
  assert.deepEqual([again.status, again.body], [first.status, first.body]);
  assert.equal(again.headers.get("Idempotent-Replayed"), "true");
  assert.deepEqual(names(await call("GET", "/contacts?q=rita", key)), ["Rita Repeat"]);
  // The same request key with other content is an error of the caller, and nothing is added.
  const other = await send({ name: "Somebody Else" });
  assert.deepEqual([other.status, other.body.error.code], [422, "request_key_reused"]);
  // A request that failed left nothing behind, so the corrected one goes through with the same key.
  assert.equal((await send({ name: "" }, "order-7782")).status, 422);
  assert.equal((await send({ name: "Fixed Fred" }, "order-7782")).status, 201);
  // Another key has its own request keys.
  const second = await keyFor(["contact"], true);
  const theirs = await call("POST", "/contacts", second, { name: "Rita Repeat" }, { [REQUEST_KEY_HEADER]: "order-7781" });
  assert.equal(theirs.status, 201);
  assert.notEqual(theirs.body.id, first.body.id);
  assert.equal(names(await call("GET", "/contacts?q=rita", key)).length, 2);
  // Without a request key every request counts.
  await call("POST", "/contacts", key, { name: "Twice Tim" });
  await call("POST", "/contacts", key, { name: "Twice Tim" });
  assert.equal(names(await call("GET", "/contacts?q=twice", key)).length, 2);
});

test("a key over its limit is told when to try again", async () => {
  const { id, key } = await createApiKey(boss, { name: "Busy", types: ["lead"], days: 30 });
  await Promise.all(Array.from({ length: API_LIMITS.key }, () => countUse(`api:key:${id}`, 60)));
  const late = await call("GET", "/leads", key);
  assert.deepEqual([late.status, late.body.error.code], [429, "too_many_requests"]);
  const wait = Number(late.headers.get("Retry-After"));
  assert.ok(wait >= 1 && wait <= 60);
  assert.equal(late.body.error.retryAfterSeconds, wait);
  assert.ok(
    (await listApiCalls(boss, id)).some((entry) => entry.status === 429),
    "it is written down",
  );
});

test("a workspace has a limited number of open keys", async () => {
  const db = workspaceDb(other);
  await db.apiKey.deleteMany();
  for (let index = 0; index < MOST_API_KEYS; index += 1)
    await createApiKey(elsewhere, { name: `Key ${index}`, types: ["lead"], days: 30 });
  await assert.rejects(createApiKey(elsewhere, { name: "One more", types: ["lead"], days: 30 }), /open keys/);
});

test("the description is generated from the definitions and names every address", () => {
  const made = describeApi("https://crm.example.com") as {
    paths: Record<string, Record<string, unknown>>;
    components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
  };
  assert.deepEqual(RESOURCES.map((resource) => resource.type).sort(), [...API_TYPES].sort());
  for (const resource of RESOURCES) {
    assert.deepEqual(Object.keys(made.paths[`/${resource.name}`]).sort(), ["get", "post"], resource.name);
    assert.deepEqual(
      Object.keys(made.paths[`/${resource.name}/{id}`]).sort(),
      ["delete", "get", "parameters", "patch"],
      resource.name,
    );
  }
  for (const field of DEFINITIONS.leads.fields)
    assert.ok(made.components.schemas.Lead.properties?.[field.name], `leads.${field.name}`);
  // The copy in docs is the same, so a change to the API shows in a review. Renew it with: pnpm api:describe --write
  const kept = JSON.parse(readFileSync("docs/openapi.json", "utf8"));
  assert.deepEqual(JSON.parse(JSON.stringify(made)), kept, "docs/openapi.json is out of date: run pnpm api:describe --write");
});
