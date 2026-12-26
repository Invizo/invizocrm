import assert from "node:assert/strict";
import { test } from "node:test";
import { whenKind } from "@/lib/history/words";

test("a stored date in the history is told as a day or a moment, and other text is left alone", () => {
  assert.equal(whenKind("closedOn", "2026-12-25T00:00:00.000Z"), "day");
  assert.equal(whenKind("moveDate", "2026-12-25T00:00:00.000Z"), "day");
  assert.equal(whenKind("custom.keys", "2026-12-25"), "day");
  assert.equal(whenKind("startsAt", "2026-12-25T00:00:00.000Z"), "moment");
  for (const other of ["2026", "2026-12-25 at noon", 20261225, null, ["2026-12-25"]]) assert.equal(whenKind("name", other), null);
});
