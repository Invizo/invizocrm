import assert from "node:assert/strict";
import { test } from "node:test";
import { groupSpots } from "@/lib/properties/map-groups";

test("places that would cover each other share a group, others stand alone", () => {
  const spots = [
    { id: "a", x: 10, y: 10 },
    { id: "b", x: 40, y: 20 },
    { id: "c", x: 71, y: 10 },
    { id: "d", x: 500, y: 10 },
  ];
  assert.deepEqual(groupSpots(spots, 60), [["a", "b"], ["c"], ["d"]]);
});

test("neighbours across a cell border and left of the screen are found", () => {
  const spots = [
    { id: "a", x: 59, y: 59 },
    { id: "b", x: 61, y: 61 },
    { id: "c", x: -5, y: -5 },
    { id: "d", x: -20, y: -8 },
  ];
  assert.deepEqual(groupSpots(spots, 60), [
    ["a", "b"],
    ["c", "d"],
  ]);
});

test("a thousand places in one house are one group", () => {
  const spots = Array.from({ length: 1000 }, (_, index) => ({ id: String(index), x: 5, y: 5 }));
  assert.equal(groupSpots(spots, 60).length, 1);
});
