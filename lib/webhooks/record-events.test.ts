import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { createTask, deleteTask, updateTask } from "@/lib/calendar/tasks";
import { closeDb, workspaceDb, workspaceTx } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { create, createRecord, deleteRecord, updateRecord } from "@/lib/records/engine";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { processEventDelivery, resendDelivery } from "@/lib/support/event-delivery";
import { createEndpoint, recentDeliveries, updateEndpoint } from "@/lib/support/event-endpoints";
import { RECORD_EVENTS, isEventFor } from "@/lib/support/event-types";
import { EVENT_API_VERSION, setEventEnqueue, type EventJob } from "@/lib/support/events";
import { eventOf } from "@/lib/webhooks/queue-event";
import { sweepDeliveries } from "@/lib/webhooks/record-events";
import { DELIVERY_HEADER, EVENT_HEADER, SIGNATURE_HEADER, verifySignature } from "@/lib/webhooks/signing";
import type { DeliverDeps } from "@/lib/webhooks/post";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

let workspace = "";
let other = "";
let boss: CrmContext;
let hook = "";
let secret = "";
const queued: EventJob[] = [];
const sent: { url: string; body: string; headers: Record<string, string> }[] = [];
const now = new Date("2026-12-25T10:00:00Z");
const publicHost = async () => [{ address: "93.184.216.34", family: 4 }];
let answer = 200;
const deps = (lookup: DeliverDeps["lookup"] = publicHost): DeliverDeps => ({
  now: () => now,
  lookup,
  sendEmail: async () => undefined as never,
  fetch: (async (url: string, init: RequestInit) => {
    sent.push({ url, body: String(init.body), headers: init.headers as Record<string, string> });
    return new Response("ignored", { status: answer });
  }) as unknown as typeof fetch,
});
const rows = () =>
  workspaceDb(workspace).supportEventDelivery.findMany({ where: { endpointId: hook }, orderBy: { createdAt: "asc" } });

before(async () => {
  setEventEnqueue(async (job) => void queued.push(job));
  workspace = await makeWorkspace("Hooks", { country: "US" });
  other = await makeWorkspace("No hooks", { country: "US" });
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada Boss" }), workspace);
  const made = await createEndpoint(
    workspace,
    {
      kind: "webhook",
      name: "Our system",
      url: "https://hooks.example.com/in",
      events: [
        "lead.created",
        "lead.updated",
        "lead.deleted",
        "task.created",
        "task.updated",
        "task.deleted",
        "conversation.created",
      ],
      websiteId: null,
      includePreview: true,
    },
    publicHost,
    boss.user.id,
  );
  hook = made.endpoint.id;
  secret = made.secret!;
});
after(async () => {
  setEventEnqueue(null);
  await removeWorkspaces(workspace, other);
  await Promise.all([closeQueue(), closeRateLimit(), closeDb()]);
});

test("a webhook can ask for each main record, and a Slack connection cannot", () => {
  assert.equal(RECORD_EVENTS.length, 27);
  for (const kind of ["lead", "contact", "company", "property", "request", "deal", "offer", "event", "task"])
    for (const action of ["created", "updated", "deleted"])
      assert.ok(isEventFor("webhook", `${kind}.${action}`), `${kind}.${action}`);
  assert.equal(isEventFor("slack", "lead.created"), false);
  assert.equal(isEventFor("webhook", "note.created"), false);
  assert.deepEqual(
    [
      eventOf("lead", "created"),
      eventOf("lead", "assigned"),
      eventOf("task", "completed"),
      eventOf("deal", "erased"),
      eventOf("lead", "exported"),
    ],
    ["lead.created", "lead.updated", "task.updated", "deal.deleted", null],
  );
  assert.equal(eventOf("workspace", "settings"), null);
});

test("each change of a chosen record is one signed delivery with the record as the API gives it", async () => {
  const lead = await createRecord(boss, DEFINITIONS.leads, { name: "Nora New", email: "nora@example.com" });
  // A kind nobody asked for, and a change that is undone, make no delivery.
  await createRecord(boss, DEFINITIONS.contacts, { name: "Carla Contact" });
  await assert.rejects(
    workspaceTx(workspace, async (db) => {
      await create(db, boss, DEFINITIONS.leads, { name: "Never Saved", email: "never@example.com" });
      throw new Error("undone");
    }),
    /undone/,
  );
  await updateRecord(boss, DEFINITIONS.leads, lead, { status: "CONTACTED" });
  const waiting = await rows();
  assert.deepEqual(
    waiting.map((row) => `${row.eventType} ${row.status}`),
    ["lead.created pending", "lead.updated pending"],
  );
  // The undone change left a job without a delivery behind, which the worker skips.
  assert.ok(waiting.every((row) => queued.filter((job) => job.deliveryId === row.id).length === 1));
  assert.deepEqual(await processEventDelivery(queued[1].deliveryId, 1), { skipped: true });
  assert.ok(
    queued.every((job) => (job.delayMs ?? 0) > 0),
    "the job waits for the change to be saved",
  );

  assert.deepEqual(await processEventDelivery(waiting[1].id, 1, deps()), { delivered: true, attempt: 1 });
  const last = sent.at(-1)!;
  assert.equal(last.url, "https://hooks.example.com/in");
  assert.ok(verifySignature(secret, last.body, last.headers[SIGNATURE_HEADER], Math.floor(now.getTime() / 1000)));
  assert.deepEqual([last.headers[EVENT_HEADER], last.headers[DELIVERY_HEADER]], ["lead.updated", waiting[1].eventId]);
  const body = JSON.parse(last.body);
  assert.deepEqual(
    { id: body.id, type: body.type, apiVersion: body.apiVersion, changed: body.data.changed },
    { id: waiting[1].eventId, type: "lead.updated", apiVersion: EVENT_API_VERSION, changed: ["status"] },
  );
  assert.deepEqual(
    { id: body.data.record.id, name: body.data.record.name, email: body.data.record.email, status: body.data.record.status },
    { id: lead, name: "Nora New", email: "nora@example.com", status: "CONTACTED" },
  );
  assert.equal(body.data.record.can, undefined);

  // Tasks have their own code and tell the same way. A record that is gone is named by its id and last name.
  const task = await createTask(boss, { name: "Call Nora", recordType: "lead", recordId: lead });
  await updateTask(boss, task, { done: true });
  await deleteTask(boss, task);
  await deleteRecord(boss, DEFINITIONS.leads, lead);
  const all = await rows();
  assert.deepEqual(
    all.slice(2).map((row) => row.eventType),
    ["task.created", "task.updated", "task.deleted", "lead.deleted"],
  );
  await processEventDelivery(all.at(-1)!.id, 1, deps());
  assert.deepEqual(JSON.parse(sent.at(-1)!.body).data, { record: { id: lead, name: "Nora New" }, changed: [] });

  // Nothing of this workspace reaches another one, and a workspace without webhooks writes nothing.
  const elsewhere = await contextOf(await makePerson(other, "ADMIN"), other);
  await createRecord(elsewhere, DEFINITIONS.leads, { name: "Fay Foreign", email: "fay@example.com" });
  assert.equal(await workspaceDb(other).supportEventDelivery.count(), 0);
  assert.equal((await rows()).length, all.length);
});

test("an address that later leads to an internal network is refused when the event is sent", async () => {
  const lead = await createRecord(boss, DEFINITIONS.leads, { name: "Ivan Inside", email: "ivan@example.com" });
  const delivery = (await rows()).at(-1)!;
  const before = sent.length;
  // The name was public when the webhook was saved. Now it answers with an address of the own network.
  for (const address of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "192.168.1.20", "::1"]) {
    await workspaceDb(workspace).supportEventDelivery.update({
      where: { id: delivery.id },
      data: { status: "pending", attempts: 0 },
    });
    await assert.rejects(
      processEventDelivery(
        delivery.id,
        1,
        deps(async () => [{ address, family: address.includes(":") ? 6 : 4 }]),
      ),
      /private or internal/,
      address,
    );
  }
  assert.equal(sent.length, before, "nothing was sent");
  const shown = (await recentDeliveries(workspace, hook)).find((row) => row.id === delivery.id)!;
  assert.deepEqual([shown.status, shown.nextTryAt, shown.lastStatusCode], ["blocked", null, null]);
  assert.match(shown.lastError ?? "", /private or internal/);
  // One public and one internal answer is refused as well.
  await workspaceDb(workspace).supportEventDelivery.update({
    where: { id: delivery.id },
    data: { status: "pending", attempts: 0 },
  });
  const mixed = async () => [
    { address: "93.184.216.34", family: 4 },
    { address: "10.0.0.5", family: 4 },
  ];
  await assert.rejects(processEventDelivery(delivery.id, 1, deps(mixed)), /private or internal/);
  assert.equal(sent.length, before);
  await deleteRecord(boss, DEFINITIONS.leads, lead);
});

test("a failed delivery shows its reason and the next try, and a person can send it again", async () => {
  await workspaceDb(workspace).supportEventEndpoint.update({
    where: { id: hook },
    data: { consecutiveFailures: 0, active: true },
  });
  const lead = await createRecord(boss, DEFINITIONS.leads, { name: "Rita Retry", email: "rita@example.com" });
  const delivery = (await rows()).at(-1)!;
  answer = 503;
  await assert.rejects(processEventDelivery(delivery.id, 1, deps()), /HTTP 503/);
  let shown = (await recentDeliveries(workspace, hook)).find((row) => row.id === delivery.id)!;
  assert.deepEqual(
    [shown.eventType, shown.status, shown.attempts, shown.lastError, shown.nextTryAt],
    ["lead.created", "pending", 1, "HTTP 503", new Date(now.getTime() + 30_000).toISOString()],
  );
  await assert.rejects(processEventDelivery(delivery.id, 2, deps()), /HTTP 503/);
  shown = (await recentDeliveries(workspace, hook)).find((row) => row.id === delivery.id)!;
  assert.equal(shown.nextTryAt, new Date(now.getTime() + 60_000).toISOString());
  await assert.rejects(resendDelivery(workspace, delivery.id), /still being tried/);
  // The last try fails for good.
  await assert.rejects(processEventDelivery(delivery.id, 5, deps()), /HTTP 503/);
  shown = (await recentDeliveries(workspace, hook)).find((row) => row.id === delivery.id)!;
  assert.deepEqual([shown.status, shown.nextTryAt], ["failed", null]);

  const first = sent.at(-1)!;
  queued.length = 0;
  await resendDelivery(workspace, delivery.id);
  assert.deepEqual(queued, [{ workspaceId: workspace, deliveryId: delivery.id, again: 1 }]);
  answer = 200;
  assert.deepEqual(await processEventDelivery(delivery.id, 1, deps()), { delivered: true, attempt: 1 });
  assert.equal(sent.at(-1)!.body, first.body, "the same content as before");
  assert.equal(sent.at(-1)!.headers[DELIVERY_HEADER], first.headers[DELIVERY_HEADER]);
  // A delivered one can be sent again too, a paused webhook sends nothing, and another workspace finds nothing.
  await resendDelivery(workspace, delivery.id);
  assert.equal(queued.at(-1)?.again, 2);
  await processEventDelivery(delivery.id, 1, deps());
  await updateEndpoint(workspace, hook, { active: false });
  await assert.rejects(resendDelivery(workspace, delivery.id), /paused/);
  await assert.rejects(resendDelivery(other, delivery.id), /no longer exists/);
  await updateEndpoint(workspace, hook, { active: true });
  await deleteRecord(boss, DEFINITIONS.leads, lead);
});

test("what was written but never queued is queued by the sweep", async () => {
  const db = workspaceDb(workspace);
  await db.supportEventDelivery.updateMany({ where: { endpointId: hook, status: "pending" }, data: { status: "failed" } });
  const lead = await createRecord(boss, DEFINITIONS.leads, { name: "Sven Sweep", email: "sven@example.com" });
  const delivery = (await rows()).at(-1)!;
  queued.length = 0;
  assert.deepEqual(await sweepDeliveries(new Date()), { queued: 0 }, "a fresh one is left to its own job");
  const sweep = await sweepDeliveries(new Date(Date.now() + 120_000));
  assert.ok(sweep.queued >= 1);
  assert.ok(queued.some((job) => job.deliveryId === delivery.id));
  await deleteRecord(boss, DEFINITIONS.leads, lead);
});
