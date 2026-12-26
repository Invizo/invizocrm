import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, clockOf, isDay, localTime, minutesOf, momentOf, weekdayOf } from "@/lib/calendar/time";

const at = (day: string, clock: string, zone: string) => momentOf(day, minutesOf(clock)!, zone).toISOString();

test("the same clock time is another moment after the clocks change", () => {
  // New York: forward on 8 March 2026, back on 1 November 2026.
  assert.equal(at("2026-03-07", "09:00", "America/New_York"), "2026-03-07T14:00:00.000Z");
  assert.equal(at("2026-03-08", "09:00", "America/New_York"), "2026-03-08T13:00:00.000Z");
  assert.equal(at("2026-10-31", "09:00", "America/New_York"), "2026-10-31T13:00:00.000Z");
  assert.equal(at("2026-11-01", "09:00", "America/New_York"), "2026-11-01T14:00:00.000Z");
});

test("a skipped time moves on, a repeated time is the first one", () => {
  assert.equal(at("2026-03-08", "02:30", "America/New_York"), "2026-03-08T07:30:00.000Z");
  assert.deepEqual(localTime(new Date("2026-03-08T07:30:00Z"), "America/New_York"), { day: "2026-03-08", minutes: 210 });
  assert.equal(at("2026-11-01", "01:30", "America/New_York"), "2026-11-01T05:30:00.000Z");
});

test("zones with half hours, south of the equator, midnight and the date line", () => {
  assert.equal(at("2026-06-01", "09:00", "Asia/Kolkata"), "2026-06-01T03:30:00.000Z");
  assert.equal(at("2026-10-04", "09:00", "Australia/Sydney"), "2026-10-03T22:00:00.000Z");
  assert.equal(at("2026-12-24", "00:00", "Pacific/Kiritimati"), "2026-12-23T10:00:00.000Z");
  assert.equal(at("2026-12-24", "24:00", "UTC"), "2026-12-25T00:00:00.000Z");
});

test("every hour of a year survives the way there and back", () => {
  for (const zone of ["America/New_York", "Europe/Berlin", "Australia/Lord_Howe", "Asia/Dhaka"])
    for (let hour = 0; hour < 365 * 24; hour += 1) {
      const moment = new Date(Date.UTC(2026, 0, 1, hour));
      const local = localTime(moment, zone);
      const back = localTime(momentOf(local.day, local.minutes, zone), zone);
      assert.deepEqual(back, local, `${zone} ${moment.toISOString()}`);
    }
});

test("days and clocks", () => {
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.deepEqual([weekdayOf("2026-12-24"), weekdayOf("2026-12-27")], [4, 7]);
  assert.deepEqual([isDay("2026-02-30"), isDay("2026-02-28"), isDay("tomorrow")], [false, true, false]);
  assert.deepEqual([minutesOf("09:75"), minutesOf("25:00"), clockOf(570)], [null, null, "09:30"]);
});
