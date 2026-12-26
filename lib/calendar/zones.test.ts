import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalZone, zoneOptions } from "@/lib/calendar/zones";

test("legacy zone names show as their current names", () => {
  assert.equal(canonicalZone("Africa/Asmera"), "Africa/Asmara");
  assert.equal(canonicalZone("Asia/Calcutta"), "Asia/Kolkata");
  assert.equal(canonicalZone("Europe/Berlin"), "Europe/Berlin");
});

test("the option list has UTC first, current names only, no duplicates", () => {
  const options = zoneOptions(["Europe/Kiev", "Africa/Asmera", "Africa/Asmara", "UTC", "Europe/Berlin"]);
  assert.deepEqual(options, ["UTC", "Africa/Asmara", "Europe/Berlin", "Europe/Kyiv"]);
  assert.equal(options.includes("Africa/Asmera"), false);
});
