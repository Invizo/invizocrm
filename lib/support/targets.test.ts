import { test } from "node:test";
import assert from "node:assert/strict";
import { nextOpening, DEFAULT_HOURS, businessMinutesBetween, firstReplyStatus, formatMinutesLeft } from "@/lib/support/targets";

const at = (iso: string) => new Date(iso);

test("business minutes: inside one working day", () => {
  assert.equal(businessMinutesBetween(at("2026-12-01T10:00:00Z"), at("2026-12-01T11:30:00Z"), DEFAULT_HOURS), 90);
});

test("business minutes: skips the night and the weekend", () => {
  // Friday 16:00 to Monday 10:00 = 60 min Friday + 60 min Monday.
  assert.equal(businessMinutesBetween(at("2026-12-04T16:00:00Z"), at("2026-12-07T10:00:00Z"), DEFAULT_HOURS), 120);
});

test("business minutes: ticket created outside hours starts at the next opening", () => {
  assert.equal(businessMinutesBetween(at("2026-12-05T12:00:00Z"), at("2026-12-07T09:30:00Z"), DEFAULT_HOURS), 30);
});

test("business minutes: honours the timezone", () => {
  const berlin = { ...DEFAULT_HOURS, timezone: "Europe/Berlin" };
  // 09:00 Berlin is 08:00 UTC in December.
  assert.equal(businessMinutesBetween(at("2026-12-01T07:00:00Z"), at("2026-12-01T09:00:00Z"), berlin), 60);
});

test("first reply: ok, then breaching at 80 percent, then breached", () => {
  const base = { createdAt: at("2026-12-01T09:00:00Z"), firstResponseAt: null, priority: "URGENT" as const };
  assert.equal(firstReplyStatus({ ...base, now: at("2026-12-01T09:20:00Z") }).state, "ok");
  const soon = firstReplyStatus({ ...base, now: at("2026-12-01T09:50:00Z") });
  assert.deepEqual([soon.state, soon.minutesLeft], ["breaching", 10]);
  assert.equal(firstReplyStatus({ ...base, now: at("2026-12-01T10:05:00Z") }).state, "breached");
});

test("first reply: a ticket already replied to is not flagged", () => {
  const result = firstReplyStatus({
    createdAt: at("2026-12-01T09:00:00Z"),
    firstResponseAt: at("2026-12-01T09:30:00Z"),
    priority: "URGENT",
    now: at("2026-12-03T09:00:00Z"),
  });
  assert.equal(result.state, "replied");
});

test("minutes left reads naturally", () => {
  assert.deepEqual([formatMinutesLeft(45), formatMinutesLeft(120), formatMinutesLeft(135)], ["45 min", "2 h", "2 h 15 min"]);
});

test("resolution target: on time, due soon at 80%, overdue, and solved late after a reopen", async () => {
  const { resolutionStatus, DEFAULT_RESOLUTION } = await import("@/lib/support/targets");
  const hours = {
    timezone: "UTC",
    days: { mon: [540, 1020], tue: [540, 1020], wed: [540, 1020], thu: [540, 1020], fri: [540, 1020], sat: null, sun: null },
  } as const;
  // Monday 2026-12-14 09:00 UTC, urgent: 4 business hours.
  const createdAt = new Date("2026-12-14T09:00:00Z");
  const at = (iso: string) =>
    resolutionStatus({ createdAt, solvedAt: null, priority: "URGENT", now: new Date(iso), hours: hours as never });
  assert.equal(DEFAULT_RESOLUTION.URGENT, 240);
  assert.equal(at("2026-12-14T10:00:00Z").state, "ok");
  assert.deepEqual([at("2026-12-14T12:12:00Z").state, at("2026-12-14T12:12:00Z").minutesLeft], ["due_soon", 48]);
  assert.equal(at("2026-12-14T13:00:00Z").state, "overdue");
  // Outside business hours the clock stands still: 3 h on Friday, the weekend, then 30 min on Monday.
  const friday = resolutionStatus({
    createdAt: new Date("2026-12-18T14:00:00Z"),
    solvedAt: null,
    priority: "URGENT",
    now: new Date("2026-12-21T09:30:00Z"),
    hours: hours as never,
  });
  assert.deepEqual([friday.usedMinutes, friday.state], [210, "due_soon"]);
  const solved = (iso: string) =>
    resolutionStatus({
      createdAt,
      solvedAt: new Date(iso),
      priority: "URGENT",
      now: new Date("2026-12-20T00:00:00Z"),
      hours: hours as never,
    });
  assert.equal(solved("2026-12-14T12:00:00Z").state, "solved_on_time");
  // Reopened and solved again the next day: the time runs from the start to the latest solve.
  assert.deepEqual([solved("2026-12-15T10:00:00Z").state, solved("2026-12-15T10:00:00Z").usedMinutes], ["solved_late", 540]);
});

test("next opening: now, later today, after the weekend, across a clock change, and never", () => {
  const day = [540, 1020] as [number, number];
  const hours: Parameters<typeof nextOpening>[0] = {
    timezone: "Europe/London",
    days: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: null, sun: null },
  };
  const back = (at: string, week = hours) => nextOpening(week, new Date(at))?.toISOString() ?? null;
  assert.equal(back("2026-12-23T10:30:00Z"), "2026-12-23T10:30:00.000Z");
  assert.equal(back("2026-12-23T07:00:00Z"), "2026-12-23T09:00:00.000Z");
  assert.equal(back("2026-12-25T17:00:00Z"), "2026-12-28T09:00:00.000Z");
  assert.equal(back("2026-03-27T18:00:00Z"), "2026-03-30T08:00:00.000Z", "summer time began in between");
  assert.equal(
    back("2026-03-29T00:00:00Z", { ...hours, days: { ...hours.days, sun: day } }),
    "2026-03-29T08:00:00.000Z",
    "the clocks change on the day itself",
  );
  assert.equal(
    back("2026-12-23T10:30:00Z", {
      ...hours,
      days: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null },
    }),
    null,
  );
});
