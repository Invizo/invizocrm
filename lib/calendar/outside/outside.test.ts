import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { answerUntold, createEvent, getEvent, listEvents, updateEvent } from "@/lib/calendar/events";
import { changeCalendar, readCalendars } from "@/lib/calendar/outside/accounts";
import { syncPerson } from "@/lib/calendar/outside/sync";
import { isFree } from "@/lib/calendar/schedule";
import { closeDb, systemDb, workspaceTx } from "@/lib/db";
import { closeQueue, jobQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord } from "@/lib/records/engine";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { encrypt } from "@/lib/security/encrypt";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

/** One Google calendar in memory, with what the sync uses of it. */
type Item = Record<string, unknown> & { id: string; etag: string; updated: string };
const items = new Map<string, Item>();
let created = 0;
let down = false;
let version = 0;
const put = (id: string, body: object, updated = new Date()) => {
  const item = { ...items.get(id), ...body, id, etag: `"${++version}"`, updated: updated.toISOString() } as Item;
  items.set(id, item);
  return item;
};
const google: typeof fetch = async (input, init) => {
  if (down) return new Response("", { status: 401 });
  const url = new URL(String(input));
  const id = decodeURIComponent(url.pathname.split("/events/")[1] ?? "");
  const method = init?.method ?? "GET";
  const body = init?.body ? (JSON.parse(String(init.body)) as { id: string }) : null;
  if (method === "POST") {
    if (items.has(body!.id)) return new Response("", { status: 409 });
    created++;
    return Response.json(put(body!.id, body!));
  }
  if (!id) return Response.json({ items: [...items.values()] });
  if (!items.has(id)) return new Response("", { status: 404 });
  if (method === "DELETE") return (items.delete(id), new Response(null, { status: 204 }));
  if (method === "PATCH") {
    const wanted = new Headers(init?.headers).get("if-match");
    if (wanted && wanted !== items.get(id)!.etag) return new Response("", { status: 412 });
    return Response.json(put(id, body!));
  }
  return Response.json(items.get(id));
};

let workspace = "";
let other = "";
let calendarId = "";
let ann: CrmContext;
let bob: CrmContext;
let stranger: CrmContext;
let contact = "";
const guest = `guest-${Date.now()}@example.com`;
const HOUR = 3_600_000;
/** Ten in the morning, some days from now, in the workspace's UTC. */
const day = (ahead: number, hour = 10) => new Date(Math.floor(Date.now() / 86_400_000 + ahead) * 86_400_000 + hour * HOUR);
const timesOf = (start: Date) => ({
  ...{ start: { dateTime: start.toISOString() }, end: { dateTime: new Date(+start + HOUR).toISOString() } },
});
const sync = () => syncPerson(workspace, ann.access.userId, { fetch: google });
const meet = (start: Date, extra: object = {}) =>
  createEvent(ann, { type: "MEETING", name: "Visit", startsAt: start, endsAt: new Date(+start + HOUR), ...extra });
const copyOf = async (eventId: string) =>
  (await systemDb().eventCopy.findFirstOrThrow({ where: { eventId } })).outsideId as string;

before(async () => {
  workspace = await makeWorkspace("Outside", { timeZone: "UTC" });
  other = await makeWorkspace("Elsewhere", { timeZone: "UTC" });
  const role = await makeRole(workspace, "Agent");
  const [a, b] = await Promise.all(["Ann", "Bob"].map((name) => makePerson(workspace, "REGULAR", { name, roleIds: [role] })));
  ann = await contextOf(a, workspace);
  bob = await contextOf(b, workspace);
  stranger = await contextOf(await makePerson(other, "ADMIN"), other);
  contact = await createRecord(ann, DEFINITIONS.contacts, { name: "Gil Guest", emails: [guest] });
  const tokens = { access: "a", refresh: "r", expiresAt: Date.now() + 86_400_000 };
  const account = await systemDb().outsideAccount.create({
    data: {
      ...{ workspaceId: workspace, userId: a, provider: "google", address: "ann@example.com", calendar: true },
      access: encrypt(JSON.stringify(tokens), `outside-account:${workspace}:${a}`),
    },
  });
  calendarId = (
    await systemDb().outsideCalendar.create({
      data: {
        ...{ workspaceId: workspace, accountId: account.id, userId: a, outsideId: "main", name: "Main" },
        ...{ blocks: true, target: true, writable: true },
      },
    })
  ).id;
});
beforeEach(async () => {
  items.clear();
  created = 0;
  await systemDb().event.deleteMany({ where: { workspaceId: workspace } });
  await systemDb().eventCopy.deleteMany({ where: { workspaceId: workspace } });
});
after(async () => {
  await removeWorkspaces(workspace, other);
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("an outside appointment blocks its time, and only the time is kept", async () => {
  const start = day(8);
  put("dentist", { summary: "Dentist", ...timesOf(start) });
  put("free", { summary: "Birthday", transparency: "transparent", ...timesOf(day(9)) });
  await sync();
  await sync();
  const rows = await systemDb().busyTime.findMany({ where: { workspaceId: workspace } });
  assert.equal(rows.length, 1);
  assert.ok(!JSON.stringify(rows).includes("Dentist"));
  assert.equal(await workspaceTx(workspace, (db) => isFree(db, ann.access.userId, start)), false);
  await assert.rejects(meet(start), (error) => (error as { code?: string }).code === "overlap");

  const range = { from: day(7), to: day(10) };
  const [mine] = await listEvents(ann, range, { outside: true });
  assert.deepEqual([mine.name, mine.open, mine.can.edit], ["Busy", false, false]);
  assert.deepEqual(await listEvents(ann, range), []);
  assert.deepEqual(await listEvents(stranger, range, { outside: true }), []);
  assert.deepEqual((await readCalendars(bob)).accounts, []);
  await assert.rejects(
    changeCalendar(bob, calendarId, { blocks: false }),
    (error) => (error as { status?: number }).status === 404,
  );
});

test("an event is written once, follows a move here and never blocks itself", async () => {
  const id = await meet(day(5));
  await sync();
  await sync();
  assert.equal(created, 1);
  assert.equal(await systemDb().busyTime.count({ where: { workspaceId: workspace } }), 0);
  await updateEvent(ann, id, { startsAt: day(6), endsAt: new Date(+day(6) + HOUR) });
  await sync();
  assert.equal((items.get(await copyOf(id))!.start as { dateTime: string }).dateTime, day(6).toISOString());
  assert.equal(created, 1);
  // The answer to the first write was lost: the same key finds it again.
  await systemDb().eventCopy.updateMany({ where: { eventId: id }, data: { outsideId: null, version: null } });
  await sync();
  assert.equal(items.size, 1);
});

test("a move outside changes the event, and the contact hears of it only when the agent says so", async () => {
  const id = await meet(day(5), { contactIds: [contact] });
  await sync();
  const told = async () =>
    (await jobQueue().getJobs()).filter(
      (job) => job?.name === "event.mail" && job.data.eventId === id && job.data.kind === "moved",
    ).length;
  put(await copyOf(id), timesOf(day(6)), new Date(Date.now() + 1000));
  await sync();
  const moved = await getEvent(ann, id);
  assert.deepEqual([moved.startsAt, moved.untold], [day(6).toISOString(), true]);
  assert.equal(await told(), 0);
  await Promise.all([answerUntold(ann, id, { tell: true }), answerUntold(ann, id, { tell: true })]);
  assert.equal((await getEvent(ann, id)).untold, false);
  assert.equal(await told(), 1);
});

test("when both sides moved it, the later change stays and the history names the other", async () => {
  const id = await meet(day(5));
  await sync();
  put(await copyOf(id), timesOf(day(6)), new Date(Date.now() - 60_000));
  await updateEvent(ann, id, { startsAt: day(7), endsAt: new Date(+day(7) + HOUR) });
  await sync();
  assert.equal((await getEvent(ann, id)).startsAt, day(7).toISOString());
  assert.equal((items.get(await copyOf(id))!.start as { dateTime: string }).dateTime, day(7).toISOString());
  const history = await systemDb().changeEntry.findMany({ where: { workspaceId: workspace, recordId: id } });
  assert.ok(JSON.stringify(history).includes("timeNotKept"));
});

test("one event deleted outside is cancelled, many at once are written again", async () => {
  const one = await meet(day(5));
  await sync();
  items.clear();
  await sync();
  assert.equal((await getEvent(ann, one)).status, "CANCELLED");

  const many: string[] = [];
  for (let index = 0; index < 11; index++) many.push(await meet(day(20 + index)));
  await sync();
  items.clear();
  await sync();
  assert.equal(await systemDb().event.count({ where: { id: { in: many }, status: "PLANNED" } }), 11);
  assert.equal(items.size, 11);
});

test("a calendar that cannot be read keeps the known times", async () => {
  put("dentist", timesOf(day(8)));
  await sync();
  down = true;
  // The access is refused twice, and no app is set up to renew it with.
  await sync();
  await sync();
  down = false;
  assert.equal(await systemDb().busyTime.count({ where: { workspaceId: workspace } }), 1);
  assert.equal((await readCalendars(ann)).accounts[0].calendars[0].failing, true);
});
