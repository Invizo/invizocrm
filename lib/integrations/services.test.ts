import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { addProvider, setAiConsent } from "@/lib/ai/providers";
import { saveAppAccess } from "@/lib/apps/connections";
import { closeDb, workspaceDb } from "@/lib/db";
import { readHistory } from "@/lib/history/read";
import { noteRefused, noteWorked } from "@/lib/integrations/health";
import { disconnectService, listServices, SERVICE_IDS, SERVICES } from "@/lib/integrations/services";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { settings } from "@/lib/settings/env";
import { createEndpoint, rotateSecret } from "@/lib/support/event-endpoints";
import { developers } from "@/messages/en/developers";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

let workspace = "";
let boss: CrmContext;
let ann: CrmContext;
const KEY = "sk-test-0123456789abcdefghijklmnop";
const ADDRESS = "https://hooks.example.com/in/4f9c2d7a-private-path";
const publicHost = async () => [{ address: "93.184.216.34", family: 4 }];
const code = (wanted: string) => (error: unknown) => (error as { code?: string }).code === wanted;
const stateOf = async (id: string) => (await listServices(boss)).find((service) => service.id === id);

before(async () => {
  workspace = await makeWorkspace("Integrations");
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada Boss" }), workspace);
  const agents = await makeRole(workspace, "Agent");
  ann = await contextOf(await makePerson(workspace, "REGULAR", { name: "Ann", roleIds: [agents] }), workspace);
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeRateLimit();
  await closeDb();
});

test("only admins read the list or disconnect a service", async () => {
  await assert.rejects(listServices(ann), code("forbidden"));
  await assert.rejects(disconnectService(ann, "ai"), code("forbidden"));
  await assert.rejects(disconnectService(boss, "email"), code("not_found"), "an operator's service is not disconnected here");
  await assert.rejects(disconnectService(boss, "nothing"), code("not_found"));
});

test("every service has its texts, and a new workspace has nothing connected", async () => {
  for (const id of SERVICE_IDS)
    for (const part of ["name", "for", "data", "guide"] as const)
      assert.ok(developers[`svc_${id}_${part}`], `${id} has its ${part}`);
  assert.deepEqual(
    SERVICES.map((service) => service.id),
    [...SERVICE_IDS],
  );
  const services = await listServices(boss);
  assert.equal(services.length, SERVICE_IDS.length);
  for (const id of ["ai", "aiApps", "webhooks", "slack", "companySignIn"])
    assert.equal(services.find((service) => service.id === id)?.state, "off", id);
});

test("a service the operator has not set up says so, and one that is set up is connected", async () => {
  // The map and the address lookup are optional settings of the installation; the email server is required.
  const map = await stateOf("map");
  assert.equal(map?.state, settings().MAP_STYLE_URL ? "connected" : "notSetUp");
  assert.equal(settings().MAP_STYLE_URL, undefined, "this test run has no map service");
  assert.equal(map?.operator, true);
  assert.equal(map?.setup, null, "there is no page in the workspace for it");
  assert.equal(map?.canDisconnect, false);
  assert.equal((await stateOf("email"))?.state, "connected");
  // What is not set up stands after everything else.
  const order = (await listServices(boss)).map((service) => service.state);
  assert.deepEqual(
    order,
    [...order].sort(
      (a, b) =>
        ["attention", "connected", "off", "notSetUp"].indexOf(a) - ["attention", "connected", "off", "notSetUp"].indexOf(b),
    ),
  );
});

test("no saved key, secret or full address is part of the answer", async () => {
  const providerId = await addProvider(workspace, { kind: "openai", model: "gpt-test", apiKey: KEY });
  await setAiConsent(workspace, boss.user.id, true);
  const { endpoint, secret } = await createEndpoint(
    workspace,
    {
      kind: "webhook",
      name: "Our system",
      url: ADDRESS,
      events: ["conversation.created"],
      websiteId: null,
      includePreview: true,
    },
    publicHost,
    boss.user.id,
  );
  const db = workspaceDb(workspace);
  const stored = await db.aiProvider.findUniqueOrThrow({ where: { id: providerId } });
  const row = await db.supportEventEndpoint.findUniqueOrThrow({ where: { id: endpoint.id } });
  const sent = JSON.stringify(await listServices(boss));
  for (const [what, value] of Object.entries({
    key: KEY,
    "key hint": stored.keyHint,
    "encrypted key": stored.keyEncrypted,
    secret: secret!,
    "encrypted secret": row.secretEncrypted!,
    "encrypted address": row.urlEncrypted,
    address: "4f9c2d7a-private-path",
    host: "hooks.example.com",
  }))
    assert.ok(!sent.includes(value), `the ${what} stays on the server`);
  const ai = await stateOf("ai");
  assert.deepEqual(
    { state: ai?.state, by: ai?.connectedBy, count: ai?.count, setup: ai?.setup, worked: ai?.lastWorkedAt },
    { state: "connected", by: "Ada Boss", count: 1, setup: "/settings/support#ai", worked: null },
  );
  const hooks = await stateOf("webhooks");
  assert.deepEqual(
    { state: hooks?.state, by: hooks?.connectedBy, count: hooks?.count },
    { state: "connected", by: "Ada Boss", count: 1 },
  );
  assert.equal(typeof (await rotateSecret(workspace, endpoint.id)), "string");
});

test("a service that refuses its saved access needs attention and stands first", async () => {
  const db = workspaceDb(workspace);
  const provider = await db.aiProvider.findFirstOrThrow();
  await noteWorked(workspace, `ai:${provider.id}`, new Date("2026-12-20T10:00:00Z"));
  assert.equal((await stateOf("ai"))?.state, "connected");
  assert.equal((await stateOf("ai"))?.lastWorkedAt, "2026-12-20T10:00:00.000Z");
  await noteRefused(workspace, `ai:${provider.id}`, new Date("2026-12-21T10:00:00Z"));
  const services = await listServices(boss);
  assert.equal(services[0].id, "ai");
  assert.equal(services[0].state, "attention");
  assert.ok(developers.svc_ai_fix, "the entry says what to do");
  // Once it answers again, the mark goes.
  await noteWorked(workspace, `ai:${provider.id}`, new Date("2026-12-22T10:00:00Z"));
  assert.equal((await stateOf("ai"))?.state, "connected");

  // A connection paused after failed deliveries is the same case.
  await db.supportEventEndpoint.updateMany({ data: { active: false, pausedReason: "Paused after 10 failed deliveries." } });
  assert.equal((await listServices(boss))[0].id, "webhooks");
  assert.equal((await stateOf("webhooks"))?.state, "attention");
});

test("disconnecting deletes what was saved and is written into the history", async () => {
  const db = workspaceDb(workspace);
  await disconnectService(boss, "ai");
  assert.equal(await db.aiProvider.count(), 0);
  assert.equal((await db.workspace.findUniqueOrThrow({ where: { id: workspace } })).aiConsentAt, null);
  assert.equal(await db.serviceHealth.count({ where: { service: { startsWith: "ai:" } } }), 0);
  assert.equal((await stateOf("ai"))?.state, "off");
  await disconnectService(boss, "webhooks");
  assert.equal(await db.supportEventEndpoint.count(), 0);
  const history = await readHistory(db, boss.access, { recordType: "workspace" });
  const labels = history.entries.map((entry) => entry.recordLabel);
  assert.ok(labels.includes("AI providers") && labels.includes("Webhooks"), labels.join());

  await saveAppAccess(boss, { allowed: true, roleIds: [] });
  const apps = await stateOf("aiApps");
  assert.deepEqual(
    { state: apps?.state, by: apps?.connectedBy, count: apps?.count },
    { state: "connected", by: "Ada Boss", count: 0 },
  );
  await disconnectService(boss, "aiApps");
  assert.equal((await stateOf("aiApps"))?.state, "off");
});
