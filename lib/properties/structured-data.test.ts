import assert from "node:assert/strict";
import { test } from "node:test";
import type { Property } from "@prisma/client";
import { publicFacts, type PublicListing } from "@/lib/properties/public";
import { jsonForScript, structuredData } from "@/lib/properties/structured-data";

const property = {
  name: "14 Harbour Street",
  area: "Old Town",
  city: "Bristol",
  postalCode: "BS1 4QA",
  latitude: 51.4501,
  longitude: -2.5983,
  status: "ACTIVE",
  purpose: "SALE",
  type: "apartment",
  price: "485000",
  currency: "GBP",
  bedrooms: 2,
  bathrooms: null,
  interiorSize: 820,
  lotSize: null,
  floor: 1,
  yearBuilt: 1998,
  energyRating: "C",
  features: ["Balcony"],
  description: "Bright flat at 14 Harbour Street. </script><script>alert(1)</script>",
  listingNumber: "H-1",
  hideAddress: false,
} as unknown as Property;

const listing = (hideAddress: boolean, status = "ACTIVE"): PublicListing => ({
  slug: "apartment-bristol-1",
  live: status === "ACTIVE",
  facts: publicFacts({ ...property, hideAddress, status } as Property),
  photos: [],
  agent: null,
  agency: { name: "Harbour Homes", areaUnit: "sqft", postalCodeFirst: false, languages: ["en"] },
  publishedAt: "2026-12-01T10:00:00.000Z",
  chatKey: null,
  credit: null,
});
const url = "https://crm.example.test/homes/apartment-bristol-1";

test("search engines get address, position, size and price", () => {
  const data = structuredData(listing(false), url, "14 Harbour Street");
  assert.equal(data.mainEntity.address.streetAddress, "14 Harbour Street");
  assert.equal(data.mainEntity.geo?.latitude, 51.4501);
  assert.equal(data.offers?.price, "485000");
  assert.match(data.offers!.availability, /InStock$/);
  assert.match(structuredData(listing(false, "SOLD"), url, "x").offers!.availability, /SoldOut$/);
});

test("a hidden address is in none of it", () => {
  const text = jsonForScript(structuredData(listing(true), url, "Apartment in Old Town, Bristol"));
  for (const secret of ["Harbour Street", "BS1", "51.45", "2.598"]) assert.ok(!text.includes(secret), secret);
  assert.ok(text.includes("Old Town") || text.includes("Bristol"));
});

test("a description cannot close the script element", () => {
  assert.ok(!jsonForScript(structuredData(listing(false), url, "x")).includes("</script>"));
});
