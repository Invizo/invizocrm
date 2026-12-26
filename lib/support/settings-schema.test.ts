import { test } from "node:test";
import assert from "node:assert/strict";
import { macroSchema, settingsSchema } from "@/lib/support/settings-schema";
import { DEFAULT_HOURS, DEFAULT_TARGETS } from "@/lib/support/targets";

const base = { firstReplyMinutes: DEFAULT_TARGETS, businessHours: DEFAULT_HOURS };

test("defaults are valid", () => {
  assert.equal(settingsSchema.safeParse(base).success, true);
});

test("rejects empty or reversed hours, bad timezone and zero targets", () => {
  const hours = (days: Record<string, unknown>, timezone = "UTC") => ({
    ...base,
    businessHours: { timezone, days: { ...DEFAULT_HOURS.days, ...days } },
  });
  assert.equal(settingsSchema.safeParse(hours({ mon: [600, 600] })).success, false);
  assert.equal(settingsSchema.safeParse(hours({ mon: [900, 540] })).success, false);
  assert.equal(settingsSchema.safeParse(hours({}, "Mars/Base")).success, false);
  assert.equal(settingsSchema.safeParse(hours({ sat: [600, 720] }, "Europe/Berlin")).success, true);
  assert.equal(settingsSchema.safeParse({ ...base, firstReplyMinutes: { ...DEFAULT_TARGETS, URGENT: 0 } }).success, false);
});

test("macros need a name and a body", () => {
  assert.equal(macroSchema.safeParse({ name: " ", body: "x" }).success, false);
  assert.equal(macroSchema.parse({ name: " Refund ", body: " Hi {{contact_name}} " }).name, "Refund");
});

test("time-to-solve targets take 1 minute to 30 days, whole minutes, for all four priorities", () => {
  const good = { LOW: 43_200, NORMAL: 2880, HIGH: 480, URGENT: 1 };
  assert.deepEqual(settingsSchema.parse({ ...base, resolutionMinutes: good }).resolutionMinutes, good);
  for (const bad of [
    { ...good, URGENT: 0 },
    { ...good, LOW: 43_201 },
    { ...good, HIGH: 90.5 },
    { LOW: 60, NORMAL: 60, HIGH: 60 },
  ]) {
    assert.equal(settingsSchema.safeParse({ ...base, resolutionMinutes: bad }).success, false);
  }
  // Left out (the card is locked on Free) and, for a website, null (follow the workspace) are both accepted.
  assert.equal(settingsSchema.parse(base).resolutionMinutes, undefined);
  assert.equal(settingsSchema.parse({ ...base, resolutionMinutes: null }).resolutionMinutes, null);
});
