import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "@/lib/properties/matching";

type Wanted = Parameters<typeof compare>[0];
type Offered = Parameters<typeof compare>[1];
const wanted = (part: Partial<Wanted> = {}): Wanted => ({
  ...{ purpose: "SALE", types: [], areas: [], priceMin: null, priceMax: null, sizeMin: null, sizeMax: null },
  ...{ bedroomsMin: null, bathroomsMin: null, mustHave: [] },
  ...part,
});
const home = (part: Partial<Offered> = {}): Offered => ({
  ...{ purpose: "SALE", type: "apartment", area: "Old Town", city: "Miami", postalCode: "33101" },
  ...{ price: 400_000 as never, interiorSize: 90, bedrooms: 2, bathrooms: 1, features: ["Covered parking", "Balcony"] },
  ...part,
});
const money = (value: number) => value as never;
const fit = (request: Partial<Wanted>, property: Partial<Offered> = {}) =>
  compare(wanted(request), home(property))?.details.map((detail) => [detail.criterion, detail.fit, detail.off]);

test("a missing must-have excludes, whatever else fits", () => {
  const request = { priceMax: money(500_000), areas: ["old town"], mustHave: ["parking"] };
  assert.equal(compare(wanted(request), home())?.score, 100);
  assert.equal(compare(wanted(request), home({ features: ["Balcony"] })), null);
  assert.equal(compare(wanted({ mustHave: ["pool"] }), home({ features: ["Carpool lane"] })), null, "whole words only");
});

test("an open range has no lowest price", () => {
  assert.deepEqual(fit({ priceMax: money(500_000) }, { price: money(1_000) }), [["price", "yes", undefined]]);
  assert.deepEqual(fit({ priceMin: money(300_000) }, { price: money(9_000_000) }), [["price", "yes", undefined]]);
});

test("4 percent over is close with the difference, far over is no match", () => {
  const request = { priceMax: money(400_000), areas: ["Miami"] };
  const found = compare(wanted(request), home({ price: money(416_000) }));
  assert.deepEqual(found?.details[0], { criterion: "price", fit: "close", off: 4 });
  assert.ok(found!.score < 100 && found!.score >= 60);
  assert.equal(compare(wanted(request), home({ price: money(480_000) })), null);
  assert.deepEqual(fit({ priceMin: money(400_000) }, { price: money(380_000) }), [["price", "close", -5]]);
});

test("what nobody wrote down is unknown, not wrong", () => {
  const request = { areas: ["Old Town"], sizeMin: 80, bedroomsMin: 2, mustHave: ["parking"] };
  const found = compare(wanted(request), home({ interiorSize: null, bedrooms: null, features: [] }));
  assert.deepEqual(
    found?.details.map((detail) => [detail.criterion, detail.fit]),
    [
      ["area", "yes"],
      ["bedrooms", "unknown"],
      ["size", "unknown"],
      ["mustHave", "unknown"],
    ],
  );
  assert.deepEqual(found?.details[3].names, ["parking"]);
});

test("purpose, area, type and rooms", () => {
  assert.equal(compare(wanted({ purpose: "RENT" }), home()), null);
  assert.equal(compare(wanted({ areas: ["Beach"] }), home()), null);
  assert.deepEqual(fit({ areas: ["33101"] }), [["area", "yes", undefined]]);
  assert.deepEqual(fit({ areas: ["Miami"], bedroomsMin: 3 }), [
    ["area", "yes", undefined],
    ["bedrooms", "close", -1],
  ]);
  assert.equal(compare(wanted({ types: ["house"] }), home()), null, "nothing else asked and the type is wrong");
  assert.equal(compare(wanted({ types: ["house"], areas: ["Miami"], priceMax: money(400_000) }), home())?.score, 80);
});
