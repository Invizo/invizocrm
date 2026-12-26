import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { bookIn, createEvent, type Booking } from "@/lib/calendar/events";
import { addDayOff, freeTimes, saveSchedule, type Hours } from "@/lib/calendar/schedule";
import { closeDb, systemDb, workspaceTx } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const visitor = { kind: "VISITOR" as const, id: null, name: "Website visitor" };
const allDays = (from: string, to: string): Hours => Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((day) => [day, [[from, to]]]));
let workspace = "";
let boss: CrmContext;

before(async () => {
  workspace = await makeWorkspace("Booking", { timeZone: "America/New_York" });
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada" }), workspace);
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeQueue();
  await closeDb();
});

/** An agent of their own per test, so tests do not fill each other's day. */
async function agent(schedule: Partial<Parameters<typeof saveSchedule>[2]> = {}): Promise<string> {
  const id = await makePerson(workspace, "REGULAR");
  await saveSchedule(boss, id, {
    timeZone: "America/New_York",
    hours: allDays("09:00", "12:00") as never,
    bufferMinutes: 30,
    viewingMinutes: 30,
    noticeMinutes: 0,
    ...schedule,
  });
  return id;
}
const free = async (userId: string, from: string, options: { days?: number; now?: Date } = {}) =>
  (
    await workspaceTx(workspace, (db) =>
      freeTimes(db, userId, { from, days: options.days ?? 1, now: options.now ?? new Date("2026-01-01T00:00:00Z") }),
    )
  ).map((time) => time.toISOString().slice(0, 16));
const book = (booking: Omit<Booking, "workspaceId" | "source">, now = new Date("2026-01-01T00:00:00Z")) =>
  workspaceTx(workspace, (db) => bookIn(db, visitor, { workspaceId: workspace, source: "chatbot", ...booking }, now), {
    timeout: 60_000,
  });

test("nine o'clock stays nine o'clock when the clocks change", async () => {
  const id = await agent({ hours: { 7: [["09:00", "10:00"]] } as never });
  // Sundays: 1 and 8 March, 25 October and 1 November 2026.
  assert.deepEqual(await free(id, "2026-03-01"), ["2026-03-01T14:00", "2026-03-01T14:30"]);
  assert.deepEqual(await free(id, "2026-03-08"), ["2026-03-08T13:00", "2026-03-08T13:30"]);
  assert.deepEqual(await free(id, "2026-10-25"), ["2026-10-25T13:00", "2026-10-25T13:30"]);
  assert.deepEqual(await free(id, "2026-11-01"), ["2026-11-01T14:00", "2026-11-01T14:30"]);
});

test("hours over the change offer no time that does not exist and none twice", async () => {
  const id = await agent({ hours: allDays("00:00", "04:00") as never });
  assert.deepEqual(
    (await free(id, "2026-03-08")).map((time) => time.slice(11)),
    ["05:00", "05:30", "06:00", "06:30", "07:00", "07:30"],
  );
  const back = await free(id, "2026-11-01");
  assert.equal(new Set(back).size, back.length);
});

test("until 15:00 with a 30 minute buffer means 15:30 or later, and the same before an event", async () => {
  const id = await agent({ hours: allDays("13:00", "18:00") as never });
  await createEvent(boss, {
    type: "MEETING",
    startsAt: new Date("2026-06-03T18:30:00Z"),
    endsAt: new Date("2026-06-03T19:00:00Z"),
    agentIds: [id],
  });
  assert.deepEqual(
    (await free(id, "2026-06-03")).map((time) => time.slice(11)),
    ["17:00", "17:30", "19:30", "20:00", "20:30", "21:00", "21:30"],
  );
});

test("days off, notice, unusual hours and deactivated people", async () => {
  const id = await agent({
    noticeMinutes: 90,
    hours: {
      3: [
        ["09:00", "10:00"],
        ["11:00", "12:00"],
      ],
    } as never,
  });
  assert.deepEqual(await free(id, "2026-06-04"), [], "no hours on Thursday");
  assert.equal((await free(id, "2026-06-03")).length, 4);
  assert.deepEqual(await free(id, "2026-06-03", { now: new Date("2026-06-03T13:40:00Z") }), ["2026-06-03T15:30"]);
  await addDayOff(boss, id, { from: "2026-06-01", to: "2026-06-03" });
  assert.deepEqual(await free(id, "2026-06-03"), []);
  assert.equal((await free(id, "2026-06-10")).length, 4);
  await systemDb().membership.updateMany({ where: { userId: id }, data: { deactivatedAt: new Date() } });
  assert.deepEqual(await free(id, "2026-06-10"), []);
});

test("20 people choose one time at once: one gets it, the others are offered new times", async () => {
  const id = await agent();
  const start = new Date("2026-06-03T14:00:00Z");
  const results = await Promise.all(Array.from({ length: 20 }, () => book({ agentId: id, start })));
  assert.equal(results.filter((result) => result.booked).length, 1);
  assert.equal(await systemDb().event.count({ where: { workspaceId: workspace, agentIds: { has: id } } }), 1);
  for (const result of results)
    if (!result.booked) {
      assert.ok(result.times.length > 0);
      assert.ok(result.times.every((time) => time.getTime() !== start.getTime()));
    }
});

test("the same request sent again does not book twice", async () => {
  const id = await agent();
  const booking = { agentId: id, start: new Date("2026-06-03T14:00:00Z"), requestKey: `call-${id}` };
  const results = await Promise.all([book(booking), book(booking), book(booking)]);
  const ids = results.map((result) => result.booked && result.event.id);
  assert.equal(new Set(ids).size, 1);
  assert.ok(ids[0]);
});

test("a time outside the hours cannot be booked", async () => {
  const id = await agent();
  for (const time of ["2026-06-03T03:00:00Z", "2026-06-03T14:10:00Z", "2025-06-03T14:00:00Z"])
    assert.equal((await book({ agentId: id, start: new Date(time) })).booked, false, time);
});

test("wrong hours are refused", async () => {
  await assert.rejects(agent({ hours: { 1: [["12:00", "09:00"]] } as never }), /marked times/);
  await assert.rejects(
    agent({
      hours: {
        1: [
          ["09:00", "12:00"],
          ["11:00", "15:00"],
        ],
      } as never,
    }),
    /marked times/,
  );
});
