import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { cancelEvent, createEvent, getEvent, giveFeedback, listEvents, updateEvent } from "@/lib/calendar/events";
import { createTask, listTasks, logCall, updateTask } from "@/lib/calendar/tasks";
import { closeDb, systemDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { mergeContacts } from "@/lib/records/duplicates";
import { createRecord, getRecord } from "@/lib/records/engine";
import { listNotifications } from "@/lib/records/notifications";
import { readTimeline } from "@/lib/records/timeline";
import { contextOf, makePerson, makeRole, makeTeam, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const { contacts, leads } = DEFINITIONS;
let workspace = "";
let boss: CrmContext;
let ann: CrmContext;
let bob: CrmContext;
let stranger: CrmContext;
let property = "";
const status = (wanted: number) => (error: unknown) => (error as { status?: number }).status === wanted;
const code = (wanted: string) => (error: unknown) => (error as { code?: string }).code === wanted;
const at = (time: string) => ({
  startsAt: new Date(`${time}:00Z`),
  endsAt: new Date(new Date(`${time}:00Z`).getTime() + 3_600_000),
});

before(async () => {
  workspace = await makeWorkspace("Events", { country: "US" });
  const role = await makeRole(workspace, "Agent");
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada" }), workspace);
  const [a, b, c] = await Promise.all(
    ["Ann", "Bob", "Cat"].map((name) => makePerson(workspace, "REGULAR", { name, roleIds: [role] })),
  );
  const team = await makeTeam(workspace, "North", [a, b]);
  await systemDb().membership.updateMany({ where: { userId: { in: [a, b] } }, data: { defaultTeamId: team } });
  [ann, bob, stranger] = await Promise.all([a, b, c].map((id) => contextOf(id, workspace)));
  property = (
    await systemDb().property.create({
      data: { workspaceId: workspace, name: "12 Elm St", city: "Miami", currency: "USD", price: 500_000, status: "ACTIVE" },
    })
  ).id;
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeQueue();
  await closeDb();
});

test("a viewing takes the address and shows on the property and the contact", async () => {
  await assert.rejects(createEvent(ann, { type: "VIEWING", ...at("2027-03-01T10:00") }), status(422));
  const contact = await createRecord(ann, contacts, { name: "Vera View" });
  const id = await createEvent(ann, { type: "VIEWING", ...at("2027-03-01T10:00"), propertyId: property, contactIds: [contact] });
  const event = await getEvent(ann, id);
  assert.deepEqual([event.name, event.place], ["Viewing, 12 Elm St, Miami", "12 Elm St, Miami"]);
  assert.deepEqual([event.property?.name, event.contacts[0].name], ["12 Elm St", "Vera View"]);
  const { entries } = await readTimeline(ann, contacts, contact);
  assert.equal(entries.filter((entry) => entry.kind === "event").length, 1);
  assert.deepEqual(
    (await readTimeline(ann, contacts, contact, undefined, "event")).entries.map((entry) => entry.kind),
    ["event"],
  );
});

test("an overlap warns first and can still be saved", async () => {
  await createEvent(ann, { type: "MEETING", name: "Bank", ...at("2027-03-02T10:00") });
  const second = { type: "MEETING" as const, ...at("2027-03-02T10:30") };
  await assert.rejects(createEvent(ann, second), code("overlap"));
  const id = await createEvent(ann, { ...second, force: true });
  await assert.rejects(updateEvent(ann, id, { ...at("2027-03-02T10:15") }), code("overlap"));
  await updateEvent(ann, id, { ...at("2027-03-02T11:00") });
  await updateEvent(ann, id, { notes: "Bring the papers" });
});

test("colleagues see details in the team, strangers see nothing, the calendar right shows busy times", async () => {
  const id = await createEvent(ann, { type: "MEETING", name: "Private talk", ...at("2027-03-03T10:00") });
  const range = { from: new Date("2027-03-03T00:00Z"), to: new Date("2027-03-04T00:00Z") };
  assert.equal((await listEvents(bob, range))[0].name, "Private talk");
  await assert.rejects(updateEvent(bob, id, { name: "Mine" }), status(403));
  assert.deepEqual(await listEvents(stranger, range), []);
  await assert.rejects(getEvent(stranger, id), status(404));
  const role = await makeRole(workspace, "Front desk", { permissions: { calendar: "all" } });
  const desk = await contextOf(await makePerson(workspace, "REGULAR", { roleIds: [role] }), workspace);
  const [busy] = await listEvents(desk, range);
  assert.deepEqual([busy.open, busy.name, busy.type, busy.agentIds], [false, "Busy", null, [ann.access.userId]]);
  assert.deepEqual(await listEvents(desk, { ...range, type: "MEETING" }), [], "a filter tells nothing either");
});

test("planning for a colleague tells them; moving and cancelling too", async () => {
  const id = await createEvent(ann, { type: "MEETING", name: "Team", ...at("2027-03-05T10:00"), agentIds: [bob.access.userId] });
  await assert.rejects(
    createEvent(ann, { type: "MEETING", ...at("2027-03-05T10:00"), agentIds: [stranger.access.userId] }),
    status(403),
  );
  await updateEvent(boss, id, at("2027-03-05T12:00"));
  await cancelEvent(boss, id);
  const kinds = (await listNotifications(bob)).items.map((item) => item.kind);
  assert.deepEqual(kinds.slice(0, 3), ["event_cancelled", "event_moved", "event_booked"]);
  await assert.rejects(cancelEvent(boss, id), code("not_planned"));
  assert.deepEqual(await listEvents(bob, { from: new Date("2027-03-05T00:00Z"), to: new Date("2027-03-06T00:00Z") }), []);
});

test("feedback is on both records and declines the match", async () => {
  const contact = await createRecord(ann, contacts, { name: "Kit Chen" });
  const request = await systemDb().request.create({ data: { workspaceId: workspace, contactId: contact, name: "Kit's home" } });
  await systemDb().match.create({
    data: { workspaceId: workspace, requestId: request.id, propertyId: property, score: 90, details: [] },
  });
  const id = await createEvent(ann, { type: "VIEWING", ...at("2027-03-08T10:00"), propertyId: property, contactIds: [contact] });
  const answer = { interest: 1, feedback: "Kitchen too small", declined: true };
  await assert.rejects(giveFeedback(ann, id, answer), status(422), "not before it happened");
  const past = new Date(Date.now() - 7_200_000);
  await systemDb().event.update({ where: { id }, data: { startsAt: past, endsAt: new Date(past.getTime() + 1_800_000) } });
  await assert.rejects(giveFeedback(ann, id, { ...answer, feedback: "" }), status(422));
  await giveFeedback(ann, id, answer);
  const { entries } = await readTimeline(ann, contacts, contact);
  const event = entries.find((entry) => entry.kind === "event");
  assert.equal(event?.kind === "event" && event.feedback, "Kitchen too small");
  assert.equal(await systemDb().event.count({ where: { propertyId: property, feedback: "Kitchen too small" } }), 1);
  const match = await systemDb().match.findFirstOrThrow({ where: { requestId: request.id } });
  assert.deepEqual([match.state, match.reason], ["DECLINED", "Kitchen too small"]);
  assert.deepEqual(match.declinedAt, { price: "500000", status: "ACTIVE" });
});

test("a logged call is on the timeline, finishes its task and is told apart from the voice agent", async () => {
  const lead = await createRecord(ann, leads, { name: "Cal Later", phone: "3055550188" });
  const link = { recordType: "lead", recordId: lead };
  const taskId = await createTask(ann, { name: "Call back", kind: "call", dueAt: new Date("2027-01-01"), ...link });
  assert.equal((await listTasks(ann, { person: "me" })).find((task) => task.id === taskId)?.record?.name, "Cal Later");
  const call = {
    ...link,
    recordType: "lead" as const,
    direction: "out" as const,
    result: "answered" as const,
    note: "Wants a garden",
  };
  await assert.rejects(logCall(ann, { ...call, minutes: 5, startedAt: new Date(Date.now() + 86_400_000) }), status(422));
  await logCall(ann, { ...call, minutes: 5, startedAt: new Date(), phone: "305 555 0188", taskId });
  const [entry] = (await readTimeline(ann, leads, lead, undefined, "call")).entries;
  assert.ok(entry.kind === "call");
  assert.deepEqual([entry.source, entry.seconds, entry.phone, entry.note], ["person", 300, "+13055550188", "Wants a garden"]);
  assert.equal((await getRecord(ann, leads, lead)).values.status, "CONTACTED", "a lead that was reached is no longer new");
  assert.equal(
    (await listTasks(ann, {})).some((task) => task.id === taskId),
    false,
  );
  await updateTask(ann, taskId, { done: false });
  assert.equal(
    (await listTasks(ann, {})).some((task) => task.id === taskId),
    true,
  );
  await assert.rejects(updateTask(stranger, taskId, { done: true }), status(404));
});

test("merging moves events, tasks and calls along", async () => {
  const [keep, other] = await Promise.all(["One", "Two"].map((name) => createRecord(boss, contacts, { name })));
  await createEvent(boss, { type: "MEETING", ...at("2027-04-01T10:00"), contactIds: [other] });
  await createTask(boss, { name: "Send papers", recordType: "contact", recordId: other });
  await logCall(boss, {
    recordType: "contact",
    recordId: other,
    direction: "in",
    result: "answered",
    startedAt: new Date(),
    minutes: 1,
    note: "",
  });
  await mergeContacts(boss, keep, other, []);
  const kinds = (await readTimeline(boss, contacts, keep)).entries.map((entry) => entry.kind);
  for (const kind of ["event", "task", "call"] as const) assert.ok(kinds.includes(kind), kind);
});
