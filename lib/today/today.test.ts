import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { createEvent } from "@/lib/calendar/events";
import { createTask, logCall } from "@/lib/calendar/tasks";
import { closeDb, systemDb, workspaceTx } from "@/lib/db";
import { createDeal } from "@/lib/deals/deals";
import { makeOffer, offerInput } from "@/lib/deals/offers";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord, updateRecord } from "@/lib/records/engine";
import { mapLink } from "@/lib/today/map-link";
import { readToday } from "@/lib/today/today";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces, stamp } from "@/tests/support/people";

const { contacts, leads, properties } = DEFINITIONS;
const MINUTE = 60_000;
let workspace = "";
let boss: CrmContext;
let ann: CrmContext;
let bob: CrmContext;
/** Noon in the workspace, so that "today" has room on both sides. */
const now = new Date("2027-05-04T12:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * MINUTE);

const leadOf = async (by: CrmContext, name: string, minutes: number, more = {}) => {
  const id = await createRecord(by, leads, { name, email: `${stamp()}@example.test`, ...more });
  await systemDb().lead.update({ where: { id }, data: { createdAt: ago(minutes) } });
  return id;
};
const call = (by: CrmContext, recordType: "lead" | "contact", recordId: string, minutes: number, more = {}) =>
  systemDb().callLog.create({
    data: {
      ...{ workspaceId: workspace, recordType, recordId, startedAt: ago(minutes), assignedToId: by.access.userId },
      ...{ direction: "in", result: "no_answer", ...more },
    },
  });

before(async () => {
  workspace = await makeWorkspace("Today", { country: "US", timeZone: "UTC" });
  await workspaceTx(workspace, (db) => addStartingPipelines(db, workspace));
  const role = await makeRole(workspace, "Agent");
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada" }), workspace);
  [ann, bob] = await Promise.all(
    ["Ann", "Bob"].map(async (name) => contextOf(await makePerson(workspace, "REGULAR", { name, roleIds: [role] }), workspace)),
  );
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeQueue();
  await closeDb();
});

test("nobody waits: the day is still there, in order and with the numbers to call", async () => {
  const contact = await createRecord(ann, contacts, { name: "Vera View", phones: ["+1 305 555 0107"] });
  const book = (time: string, place: string) =>
    createEvent(ann, {
      ...{ type: "VALUATION", place, contactIds: [contact], timeZone: "UTC" },
      startsAt: new Date(`2027-05-04T${time}:00Z`),
      endsAt: new Date(new Date(`2027-05-04T${time}:00Z`).getTime() + 30 * MINUTE),
    });
  await book("16:00", "9 Oak Ave");
  await book("14:00", "12 Elm St");
  const today = await readToday(ann, now);
  assert.deepEqual([today.day, today.waiting, today.offers], ["2027-05-04", [], []]);
  assert.deepEqual(
    today.events.map((event) => event.place),
    ["12 Elm St", "9 Oak Ave"],
  );
  assert.deepEqual(today.phones, { [contact]: "+13055550107" });
  assert.deepEqual((await readToday(bob, now)).events, []);
});

test("the longest wait is on top, whatever it is about", async () => {
  const missed = await createRecord(ann, contacts, { name: "Missed Mia", phones: ["+1 305 555 0110"] });
  await call(ann, "contact", missed, 20);
  await leadOf(ann, "Lead Leo", 180, { message: "Is it still free?" });
  const back = await createRecord(ann, contacts, { name: "Callback Cal" });
  await createTask(ann, { name: "Call Cal", kind: "call", dueAt: ago(60), recordType: "contact", recordId: back });
  const { waiting, tasks } = await readToday(ann, now);
  assert.deepEqual(
    waiting.map((person) => [person.name, person.why, now.getTime() - Date.parse(person.since)]),
    [
      ["Lead Leo", ["lead"], 180 * MINUTE],
      ["Callback Cal", ["callback"], 60 * MINUTE],
      ["Missed Mia", ["missed_call"], 20 * MINUTE],
    ],
  );
  assert.deepEqual([waiting[0].message, waiting[2].phone], ["Is it still free?", "+13055550110"]);
  // A call that is due stands with the people who wait, not a second time among the tasks.
  assert.deepEqual(tasks, []);
  assert.deepEqual((await readToday(bob, now)).waiting, []);
});

test("an answer by anyone takes the person off the list", async () => {
  const of = async (by: CrmContext) => (await readToday(by, now)).waiting.map((person) => person.name);
  const lead = await leadOf(ann, "Answered Abe", 90);
  const contact = await createRecord(ann, contacts, { name: "Reached Rae" });
  await call(ann, "contact", contact, 50);
  assert.deepEqual((await of(ann)).slice(1, 4), ["Answered Abe", "Callback Cal", "Reached Rae"]);
  // Trying without reaching anyone is no answer.
  await call(boss, "contact", contact, 40, { direction: "out", result: "no_answer" });
  assert.ok((await of(ann)).includes("Reached Rae"));
  await call(boss, "contact", contact, 30, { direction: "out", result: "answered" });
  await call(boss, "lead", lead, 30, { direction: "out", result: "voicemail" });
  assert.deepEqual(await of(ann), ["Lead Leo", "Callback Cal", "Missed Mia"]);
  // A new missed call starts a new wait, from its own moment.
  await call(ann, "contact", contact, 10);
  assert.deepEqual((await of(ann)).at(-1), "Reached Rae");
  await updateRecord(boss, leads, lead, { status: "CONTACTED" });
  const { tasks, waiting } = await readToday(ann, now);
  await logCall(ann, {
    ...{ recordType: "contact", recordId: waiting[1].id, taskId: waiting[1].taskId!, direction: "out", startedAt: new Date() },
    ...{ minutes: 4, result: "answered", note: "" },
  });
  assert.deepEqual([tasks, (await of(ann)).includes("Callback Cal")], [[], false]);
});

test("a lead nobody looks after waits for everyone who may see it, and its calls count once", async () => {
  const id = await leadOf(boss, "Orphan Ola", 200);
  await systemDb().lead.update({ where: { id }, data: { assignedToId: null } });
  await call(boss, "lead", id, 100, { assignedToId: null });
  const found = (await readToday(boss, now)).waiting.filter((person) => person.id === id);
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].why, found[0].unassigned, found[0].since], [["lead", "missed_call"], true, ago(200).toISOString()]);
  assert.ok(!(await readToday(ann, now)).waiting.some((person) => person.id === id));
});

test("tasks of today and before, and offers of my deals that end within two days", async () => {
  await createTask(ann, { name: "Late", dueAt: new Date("2027-05-01T09:00Z") });
  await createTask(ann, { name: "Tonight", dueAt: new Date("2027-05-04T21:00Z") });
  await createTask(ann, { name: "Tomorrow", dueAt: new Date("2027-05-05T09:00Z") });
  await createTask(ann, { name: "Someday" });
  const home = await createRecord(ann, properties, { name: "7 Bay Rd", price: 400_000, currency: "USD" });
  const deal = await createDeal(ann, { name: "Bay Rd", propertyId: home });
  const later = new Date("2031-05-04T12:00Z");
  const offer = (amount: number, expiresAt: Date) =>
    makeOffer(ann, deal, offerInput.parse({ amount, offeredOn: "2027-05-04", expiresAt: expiresAt.toISOString() }));
  await offer(390_000, new Date(later.getTime() + 6 * 60 * MINUTE));
  await offer(380_000, new Date(later.getTime() + 60 * 60 * MINUTE));
  const { tasks } = await readToday(ann, now);
  assert.deepEqual(
    tasks.map((task) => task.name),
    ["Late", "Tonight"],
  );
  const { offers } = await readToday(ann, later);
  assert.deepEqual(
    offers.map((entry) => [entry.property?.name, Number(entry.amount), entry.deal.name]),
    [["7 Bay Rd", 390_000, "Bay Rd"]],
  );
  assert.deepEqual((await readToday(bob, later)).offers, []);
});

test("an address opens the map app of the device", () => {
  assert.equal(mapLink("9 Oak Ave, Miami", "iPhone; CPU iPhone OS 19"), "https://maps.apple.com/?q=9%20Oak%20Ave%2C%20Miami");
  assert.equal(mapLink("9 Oak Ave", "Linux; Android 16"), "geo:0,0?q=9%20Oak%20Ave");
  assert.equal(mapLink("9 Oak Ave", "X11; Linux x86_64"), "https://www.openstreetmap.org/search?query=9%20Oak%20Ave");
});
