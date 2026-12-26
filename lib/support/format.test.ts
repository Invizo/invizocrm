import { test } from "node:test";
import assert from "node:assert/strict";
import { initials, relativeTime } from "@/lib/support/format";

const now = new Date("2026-12-01T12:00:00Z");

test("relative time", () => {
  assert.equal(relativeTime(new Date("2026-12-01T11:59:40Z"), now), "now");
  assert.equal(relativeTime(new Date("2026-12-01T11:15:00Z"), now), "45 min");
  assert.equal(relativeTime(new Date("2026-12-01T09:00:00Z"), now), "3 h");
  assert.equal(relativeTime(new Date("2026-11-30T09:00:00Z"), now), "Yesterday");
  assert.equal(relativeTime(new Date("2026-11-27T09:00:00Z"), now), "4 d");
});

test("initials", () => {
  assert.deepEqual([initials("Harbor Goods"), initials("kettle"), initials("  ")], ["HG", "K", "?"]);
});
