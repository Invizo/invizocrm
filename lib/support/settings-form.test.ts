import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hoursErrors,
  hoursForm,
  hoursSummary,
  targetErrors,
  targetsForm,
  targetsSummary,
  targetsValue,
  translationSummary,
} from "@/lib/support/settings-form";
import { DEFAULT_HOURS, DEFAULT_TARGETS } from "@/lib/support/targets";

test("targets are typed in hours and saved in minutes", () => {
  const form = targetsForm(DEFAULT_TARGETS);
  assert.equal(form.HIGH, "2");
  assert.deepEqual(targetsValue(form), DEFAULT_TARGETS);
  assert.deepEqual(targetErrors(form), {});
  assert.deepEqual(Object.keys(targetErrors({ ...form, LOW: "", HIGH: "400" })).sort(), ["HIGH", "LOW"]);
});

test("a day that closes before it opens is refused", () => {
  assert.deepEqual(hoursErrors(hoursForm(DEFAULT_HOURS)), {});
  assert.deepEqual(Object.keys(hoursErrors({ ...DEFAULT_HOURS, days: { ...DEFAULT_HOURS.days, tue: [600, 540] } })), ["tue"]);
});

test("the workspace values read as one line", () => {
  assert.match(hoursSummary(DEFAULT_HOURS), /, Mon to Fri 09:00 to 17:00$/);
  assert.match(
    hoursSummary({ ...DEFAULT_HOURS, days: { ...DEFAULT_HOURS.days, wed: null, sun: [0, 1440] } }),
    /, Mon to Tue 09:00 to 17:00, Thu to Fri 09:00 to 17:00, Sun 00:00 to 24:00$/,
  );
  assert.match(
    hoursSummary({ timezone: "UTC", days: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null } }),
    /closed every day$/,
  );
  assert.equal(targetsSummary(DEFAULT_TARGETS), "Urgent 1 h, High 2 h, Normal 8 h, Low 24 h");
  assert.equal(translationSummary({ enabled: true, teamLanguage: "en", review: true, mark: true }), "on, team language English");
  assert.equal(translationSummary({ enabled: false, teamLanguage: "en", review: true, mark: true }), "off");
});
