import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Prisma } from "@prisma/client";
import { closeDb, workspaceDb, type WorkspaceDb } from "@/lib/db";
import { cardPrice } from "@/lib/properties/card-words";
import { checkCards, propertyCards, propertyOfPage, searchCards } from "@/lib/properties/cards";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

let workspaceId = "";
let elsewhere = "";
let ana = "";
let db: WorkspaceDb;
const homes: Record<string, string> = {};

const home = async (key: string, data: Partial<Prisma.PropertyUncheckedCreateInput>) => {
  const row = await db.property.create({
    data: {
      ...{ workspaceId, name: `${key} Quay Street`, area: "Old Town", city: "Leith" },
      ...{ currency: "GBP", price: 450000, bedrooms: 3, status: "ACTIVE", assignedToId: ana },
      ...{ publicSlug: `house-leith-${key}aaaaaaaaaa`, publishedAt: new Date("2026-05-01T09:00:00Z") },
      ...data,
    },
  });
  homes[key] = row.id;
};

before(async () => {
  workspaceId = await makeWorkspace("Cards", { areaUnit: "m2", currency: "GBP" });
  elsewhere = await makeWorkspace("Cards elsewhere", {});
  const role = await makeRole(workspaceId, "Agent");
  ana = await makePerson(workspaceId, "REGULAR", { name: "Ana", roleIds: [role] });
  db = workspaceDb(workspaceId);
  await home("1", { custom: { lowestPrice: 400000 } });
  await home("2", { hideAddress: true, area: "Harbour" });
  await home("3", { status: "SOLD" });
  await home("4", { status: "DRAFT", publicSlug: null, publishedAt: null });
  await home("5", { status: "UNDER_OFFER" });
  await home("6", { status: "WITHDRAWN" });
});

after(async () => {
  await removeWorkspaces(workspaceId, elsewhere);
  await closeDb();
});

test("a card carries published facts and a link, and never a hidden street or the lowest price", async () => {
  const cards = await propertyCards(db, [homes["1"]!, homes["2"]!, homes["5"]!]);
  const open = cards.get(homes["1"]!)!;
  assert.equal(open.name, "1 Quay Street");
  assert.equal(open.place, "Old Town, Leith");
  assert.equal(Number(open.price), 450000);
  assert.match(open.url!, /\/homes\/house-leith-1a+$/);
  const hidden = cards.get(homes["2"]!)!;
  assert.equal(hidden.name, "Harbour, Leith");
  assert.equal(cards.get(homes["5"]!)!.underOffer, true);
  const words = JSON.stringify([...cards.values()]);
  assert.ok(!words.includes("2 Quay Street") && !words.includes("400000") && !words.includes(homes["1"]!));
});

test("a home that left the market loses its price and link, and one that was never public shows nothing", async () => {
  const cards = await propertyCards(db, [homes["3"]!, homes["4"]!, homes["6"]!, "gone"]);
  const sold = cards.get(homes["3"]!)!;
  assert.deepEqual([sold.live, sold.name, sold.price, sold.url], [false, "3 Quay Street", null, null]);
  assert.equal(cards.get(homes["6"]!)!.live, false);
  for (const id of [homes["4"]!, "gone"]) assert.deepEqual([cards.get(id)!.live, cards.get(id)!.name], [false, null]);
});

test("only homes on the market that the person can open are found and sent", async () => {
  const { access } = await contextOf(ana, workspaceId);
  const found = await searchCards(db, access, "quay old");
  assert.deepEqual(found.map((choice) => choice.name).sort(), ["1 Quay Street", "5 Quay Street"]);
  assert.deepEqual(
    (await searchCards(db, access, "2 quay")).map((choice) => choice.addressHidden),
    [true],
  );
  assert.deepEqual(await checkCards(db, access, [homes["1"]!, homes["1"]!, homes["2"]!]), [homes["1"]!, homes["2"]!]);
  await assert.rejects(checkCards(db, access, [homes["1"]!, homes["3"]!]), /no longer on the market/);
  await assert.rejects(checkCards(db, access, ["a", "b", "c", "d", "e", "f"]), /up to 5/);
  const outside = workspaceDb(elsewhere);
  assert.equal((await propertyCards(outside, [homes["1"]!])).get(homes["1"]!)!.name, null);
});

test("a person who may not read a home can neither find nor send it", async () => {
  const none = await makeRole(workspaceId, "No homes", { records: {} });
  const cy = await makePerson(workspaceId, "REGULAR", { name: "Cy", roleIds: [none] });
  const { access } = await contextOf(cy, workspaceId);
  assert.deepEqual(await searchCards(db, access, ""), []);
  await assert.rejects(checkCards(db, access, [homes["1"]!]), /no longer on the market/);
});

test("the address of a listing page names its home, and nothing else does", async () => {
  assert.equal(await propertyOfPage(db, "/homes/house-leith-1aaaaaaaaaa"), homes["1"]);
  assert.equal(await propertyOfPage(db, "/homes/house-leith-1aaaaaaaaaa/"), homes["1"]);
  assert.equal(await propertyOfPage(workspaceDb(elsewhere), "/homes/house-leith-1aaaaaaaaaa"), null);
  for (const path of ["/homes/house-leith-9aaaaaaaaaa", "/homes", "/", "", null, `/homes/${homes["1"]}`]) {
    assert.equal(await propertyOfPage(db, path), null);
  }
});

test("a rent says it is a month, in the reader's own number format", () => {
  const rent = { price: "1250", currency: "EUR", purpose: "RENT" } as const;
  assert.equal(cardPrice(rent, "en", "{price} a month"), "€1,250 a month");
  assert.match(cardPrice(rent, "de", "{price} pro Monat"), /^1\.250\s€ pro Monat$/);
  assert.equal(cardPrice({ ...rent, purpose: "SALE", price: "250000" }, "en", "{price} a month"), "€250,000");
  assert.equal(cardPrice({ ...rent, price: null }, "en", "{price} a month"), "");
});
