import assert from "node:assert/strict";
import { test } from "node:test";
import { placeEvents } from "@/lib/calendar/layout";

const place = (...times: [string, number, number][]) =>
  placeEvents(times.map(([item, from, to]) => ({ item, from, to }))).map(({ item, lane, lanes }) => [item, lane, lanes]);

test("events next to each other get a lane each, later ones the full width again", () => {
  assert.deepEqual(place(["a", 60, 120], ["b", 90, 150], ["c", 120, 180], ["d", 200, 230]), [
    ["a", 0, 2],
    ["b", 1, 2],
    ["c", 0, 2],
    ["d", 0, 1],
  ]);
});

test("a very short event keeps a height that can be read and clicked", () => {
  assert.equal(placeEvents([{ item: "a", from: 60, to: 61 }])[0].height, 15);
});
