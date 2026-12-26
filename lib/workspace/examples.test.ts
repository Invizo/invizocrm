import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { requireSettings } from "@/lib/access/require";
import { searchProperties } from "@/lib/assistant/skills/homes";
import { createEvent } from "@/lib/calendar/events";
import { createTask } from "@/lib/calendar/tasks";
import { closeQueue } from "@/lib/queue/jobs";
import { closeDb, systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { createDeal } from "@/lib/deals/deals";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord, deleteRecord, getRecord, listRecords, updateRecord } from "@/lib/records/engine";
import { readToday } from "@/lib/today/today";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";
import { addExamples, hasExamples, removeExamples } from "./examples";

const { contacts, properties, leads, companies, requests, deals } = DEFINITIONS;
const all = [contacts, properties, leads, companies, requests, deals];
let workspace = "";
let bare = "";
let boss: CrmContext;
const status = (wanted: number) => (error: unknown) => (error as { status?: number }).status === wanted;
const names = async (definition: (typeof all)[number]) =>
  (await listRecords(boss, definition, {})).rows.map((row) => row.name).sort();

before(async () => {
  workspace = await makeWorkspace("Examples", { country: "US" });
  bare = await makeWorkspace("Without pipelines", { country: "US" });
  await workspaceTx(workspace, (tx) => addStartingPipelines(tx, workspace));
  boss = await contextOf(await makePerson(workspace, "ADMIN"), workspace);
});
after(async () => {
  await removeWorkspaces(workspace, bare);
  await closeQueue();
  await closeDb();
});

test("Today points an admin of an empty workspace to a first step, and nobody else", async () => {
  assert.equal((await readToday(boss)).fresh, true);
  const agent = await contextOf(await makePerson(workspace), workspace);
  assert.equal((await readToday(agent)).fresh, false);
  assert.throws(() => requireSettings(agent, "workspace"), status(403));
});

test("the examples come once, are named as examples and stay out of public view", async () => {
  const [first, second] = await Promise.allSettled([addExamples(boss), addExamples(boss)]);
  assert.deepEqual([first.status, second.status].sort(), ["fulfilled", "rejected"], "two clicks at once add them once");
  await assert.rejects(addExamples(boss), status(409));
  assert.equal(await hasExamples(workspace), true);
  assert.equal((await readToday(boss)).fresh, false);
  for (const definition of all) {
    const { rows } = await listRecords(boss, definition, {});
    assert.ok(rows.length > 0, definition.slug);
    for (const row of rows) assert.match(row.name, /\(example\)$/);
  }

  const db = workspaceDb(workspace);
  const onSale = await db.property.findFirstOrThrow({ where: { status: "ACTIVE" } });
  await updateRecord(boss, properties, onSale.id, { bedrooms: 5 });
  assert.equal(await db.property.count({ where: { publishedAt: { not: null } } }), 0, "also not after an edit");
  assert.equal((await searchProperties(workspace, {})).homes.length, 0);
});

test("removing takes out the examples and leaves the agency's own work", async () => {
  const db = workspaceDb(workspace);
  const buyer = await db.contact.findFirstOrThrow({ where: { name: { startsWith: "Maria" } } });
  const seller = await db.contact.findFirstOrThrow({ where: { name: { startsWith: "James" } } });
  const home = await db.property.findFirstOrThrow({ where: { status: "ACTIVE" } });
  const pipeline = await db.pipeline.findFirstOrThrow({ include: { stages: true } });
  const own = await createRecord(boss, contacts, { name: "Ada Brook", phones: ["+13055550177"], types: ["buyer"] });
  const request = await createRecord(boss, requests, { name: "Flat for Maria", contactId: buyer.id, purpose: "SALE" });
  const deal = await createDeal(boss, {
    name: "Own deal",
    propertyId: home.id,
    value: 500_000,
    contacts: [{ contactId: seller.id, part: "seller" }],
    pipelineId: pipeline.id,
  });
  const task = await createTask(boss, { name: "Own task", recordType: "contact", recordId: seller.id });
  const startsAt = new Date(Date.now() + 9 * 86_400_000);
  const event = await createEvent(boss, {
    ...{ type: "MEETING", name: "Own meeting", force: true },
    ...{ startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), propertyId: home.id, contactIds: [seller.id] },
  });

  const { removed, kept } = await removeExamples(boss);
  assert.deepEqual(kept, [buyer.name], "a contact with a request of the agency stays and is named");
  assert.ok(removed > 10);
  assert.equal(await hasExamples(workspace), false);
  assert.deepEqual(await names(contacts), ["Ada Brook", buyer.name].sort());
  assert.deepEqual(await names(requests), ["Flat for Maria"]);
  assert.deepEqual(await names(deals), ["Own deal"]);
  for (const definition of [properties, leads, companies]) assert.deepEqual(await names(definition), []);
  assert.equal((await getRecord(boss, contacts, own)).name, "Ada Brook");
  assert.equal((await getRecord(boss, requests, request)).name, "Flat for Maria");
  assert.equal((await db.deal.findUniqueOrThrow({ where: { id: deal } })).propertyId, null);
  const left = await db.task.findMany({ orderBy: { createdAt: "asc" } });
  assert.deepEqual([left.map(({ id }) => id), left[0]?.recordId], [[task], null]);
  assert.deepEqual(
    (await db.event.findMany()).map(({ id }) => id),
    [event],
  );
  const gone = await systemDb().changeEntry.count({ where: { workspaceId: workspace, action: "deleted" } });
  assert.ok(gone >= removed, "each removal is in the history");
  assert.deepEqual(await removeExamples(boss), { removed: 0, kept: [] }, "a second click changes nothing");
});

test("an example that someone deleted by hand is no trouble later, and examples can come again", async () => {
  await addExamples(boss);
  const lead = (await listRecords(boss, leads, {})).rows[0]!;
  await deleteRecord(boss, leads, lead.id);
  await removeExamples(boss);
  assert.deepEqual(await names(leads), []);
});

test("a workspace without pipelines gets the examples without deals", async () => {
  const admin = await contextOf(await makePerson(bare, "ADMIN"), bare);
  await addExamples(admin);
  assert.equal((await listRecords(admin, deals, {})).total, 0);
  assert.equal((await listRecords(admin, properties, {})).total, 4);
  await removeExamples(admin);
  assert.equal((await listRecords(admin, contacts, {})).total, 0);
});
