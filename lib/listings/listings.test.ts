import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, workspaceDb } from "@/lib/db";
import type { CrmContext } from "@/lib/access/context";
import { putObject } from "@/lib/files/storage";
import { readFile } from "@/lib/listings/read";
import { readHome } from "@/lib/listings/formats";
import { runSource, uploadKey } from "@/lib/listings/run";
import { FeedError, type Format, type Mapping } from "@/lib/listings/shape";
import {
  actOnSource,
  giveBack,
  listSources,
  readOrigin,
  readSource,
  saveMapping,
  saveSource,
  sourceInput,
} from "@/lib/listings/sources";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { DEFINITIONS } from "@/lib/records/definitions";
import { change, checked, findReadable, type Row } from "@/lib/records/engine";
import { workspaceTx } from "@/lib/db";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "../../tests/support/people";

const none: Mapping = { fields: {}, values: {}, always: {} };
const bytes = (text: string) => new TextEncoder().encode(text);
const homesOf = (text: string, format: Format, mapping = none) =>
  readFile({ name: "file", bytes: bytes(text) }, format, mapping).entries.map((raw) =>
    readHome(format, raw, { mapping, areaUnit: "sqm", currency: "EUR" }),
  );

const BLM = [
  "#HEADER#\nVersion : 3\nEOF : '^'\nEOR : '~'\n#DEFINITION#",
  "AGENT_REF^ADDRESS_1^ADDRESS_2^TOWN^POSTCODE1^POSTCODE2^PRICE^TRANS_TYPE_ID^LET_RENT_FREQUENCY^STATUS_ID^PROP_SUB_ID^BEDROOMS^DESCRIPTION^MEDIA_IMAGE_00^PUBLISHED_FLAG^~",
  "#DATA#",
  "A1^14^Harbour Street^Porto^4000^123^250000^1^^0^8^2^Bright^a1.jpg^1^~",
  "A2^3^Mill Lane^Porto^4000^124^300^2^0^0^4^3^Quiet^^1^~\n#END#",
].join("\n");
const OPENIMMO = `<?xml version="1.0" encoding="UTF-8"?><openimmo><uebertragung umfang="VOLL"/><anbieter><firma>Office One</firma>
<immobilie><objektkategorie><vermarktungsart KAUF="true" MIETE_PACHT="false"/><objektart><wohnung wohnungtyp="ETAGE"/></objektart></objektkategorie>
<geo><plz>10115</plz><ort>Berlin</ort><strasse>Lindenweg</strasse><hausnummer>5</hausnummer></geo>
<preise><kaufpreis>420000.00</kaufpreis><waehrung iso_waehrung="EUR"/></preise><flaechen><wohnflaeche>82.5</wohnflaeche><anzahl_schlafzimmer>2</anzahl_schlafzimmer></flaechen>
<verwaltung_objekt><objektadresse_freigeben>false</objektadresse_freigeben></verwaltung_objekt>
<verwaltung_techn><objektnr_extern>W-5</objektnr_extern><openimmo_obid>OB5</openimmo_obid></verwaltung_techn></immobilie></anbieter></openimmo>`;
const REAXML = `<?xml version="1.0"?><propertyList><rental modTime="2026-01-02" status="current"><uniqueID>R7</uniqueID><category name="Unit"/>
<rent period="week">500</rent><address display="no"><streetNumber>9</streetNumber><street>Bay Road</street><suburb>Seaside</suburb><postcode>4217</postcode></address>
<features><bedrooms>2</bedrooms></features><images><img id="b" url="https://p.example/b.jpg"/><img id="m" url="https://p.example/m.jpg"/></images></rental>
<residential status="withdrawn"><uniqueID>R8</uniqueID></residential></propertyList>`;
const KYERO = `<?xml version="1.0"?><root><kyero><feed_version>3</feed_version></kyero><property><id>K1</id><ref>REF-1</ref><price>185000</price><currency>EUR</currency>
<price_freq>sale</price_freq><type>villa</type><town>Alicante</town><beds>3</beds><baths>2</baths><surface_area><built>140</built><plot>600</plot></surface_area>
<desc><en>Sea view</en></desc><images><image id="1"><url>https://p.example/k.jpg</url></image></images></property></root>`;

test("each format is understood", () => {
  const [sale, rent] = homesOf(BLM, "blm");
  assert.deepEqual(
    [sale.id, sale.values.name, sale.values.price, sale.values.purpose, sale.values.type],
    ["A1", "14 Harbour Street", 250000, "SALE", "apartment"],
  );
  assert.equal(sale.photos[0].name, "a1.jpg");
  assert.equal(rent.values.purpose, "RENT");
  assert.equal(rent.values.price, 1300);
  const [flat] = homesOf(OPENIMMO, "openimmo");
  assert.deepEqual(
    [flat.id, flat.values.name, flat.values.price, flat.values.type, flat.values.hideAddress],
    ["OB5", "Lindenweg 5", 420000, "apartment", true],
  );
  assert.equal(flat.office, "Office One");
  const homes = homesOf(REAXML, "reaxml");
  const let7 = homes.find((home) => home.id === "R7")!;
  assert.deepEqual(
    [let7.values.purpose, let7.values.type, let7.values.hideAddress, let7.photos[0].url],
    ["RENT", "apartment", true, "https://p.example/m.jpg"],
  );
  assert.equal(let7.values.price, 2166.67);
  assert.equal(homes.find((home) => home.id === "R8")!.gone, true);
  const [villa] = homesOf(KYERO, "kyero");
  assert.deepEqual(
    [villa.id, villa.values.city, villa.values.type, villa.values.price, villa.problems],
    ["K1", "Alicante", "villa", 185000, []],
  );
});

test("a file that breaks off is refused, and so is one that brings its own entities", () => {
  for (const [text, format] of [
    [BLM.slice(0, -20), "blm"],
    [OPENIMMO.slice(0, 700), "openimmo"],
    [REAXML.slice(0, 500), "reaxml"],
    [KYERO.slice(0, 300), "kyero"],
  ] as const)
    assert.throws(() => homesOf(text, format), FeedError, format);
  assert.throws(() => homesOf(`<!DOCTYPE a [<!ENTITY b "c">]><root><kyero/></root>`, "kyero"), FeedError);
});

const FIELDS = ["ref", "street", "town", "price", "beds", "state", "about"] as const;
const mapping: Mapping = {
  id: "ref",
  fields: {
    name: "street",
    city: "town",
    price: "price",
    bedrooms: "beds",
    status: "state",
    description: "about",
    listingNumber: "ref",
  },
  values: { status: { off: "gone" } },
  always: { purpose: "SALE", type: "house" },
};
type Line = Partial<Record<(typeof FIELDS)[number], string>>;
const table = (lines: Line[]) =>
  [FIELDS, ...lines.map((line) => FIELDS.map((field) => line[field] ?? ""))].map((cells) => cells.join(",")).join("\n");
const lineOf = (i: number, more: Line = {}): Line => ({
  ref: `H${i}`,
  street: `${i} Mill Lane`,
  town: "Porto",
  price: "200000",
  beds: "3",
  state: "active",
  about: "Quiet",
  ...more,
});
const twelve = Array.from({ length: 12 }, (_, i) => lineOf(i + 1));

let [workspaceId, otherId] = ["", ""];
let boss: CrmContext;
let stranger: CrmContext;
let member: CrmContext;
let id = "";
const db = () => workspaceDb(workspaceId);
const byName = "Test";
async function bring(text: string, more: { force?: boolean } = {}) {
  await putObject("PRIVATE", uploadKey(id), bytes(text), "text/csv");
  await runSource({ workspaceId, sourceId: id, byName, ...more });
  return db().listingRun.findFirstOrThrow({ where: { sourceId: id }, orderBy: { startedAt: "desc" } });
}
const homeOf = async (ref: string) => {
  const item = await db().listingItem.findFirstOrThrow({ where: { sourceId: id, externalId: ref }, include: { property: true } });
  return item.property!;
};

before(async () => {
  [workspaceId, otherId] = [await makeWorkspace("Feeds"), await makeWorkspace("Other")];
  boss = await contextOf(await makePerson(workspaceId, "ADMIN"), workspaceId);
  member = await contextOf(await makePerson(workspaceId), workspaceId);
  stranger = await contextOf(await makePerson(otherId, "ADMIN"), otherId);
  const input = sourceInput.parse({ name: "Export", kind: "upload", format: "custom", rules: {} });
  id = (await saveSource(boss, null, input)).id;
  await saveMapping(boss, id, mapping);
});
after(async () => {
  await removeWorkspaces(workspaceId, otherId);
  await Promise.all([closeQueue(), closeRateLimit()]);
  await closeDb();
});

test("nothing is added while a feed is tried out", async () => {
  const run = await bring(table([...twelve, lineOf(13, { state: "strange" })]));
  assert.equal(run.status, "DONE", run.error ?? "");
  assert.equal(await db().property.count(), 0);
  const view = await readSource(boss, id);
  assert.equal(view.homes, 12);
  assert.deepEqual(view.unknown, [{ field: "status", value: "strange", homes: 1 }]);
});

test("only admins of the same agency reach a feed", async () => {
  await assert.rejects(readSource(stranger, id), /not found|no longer|does not exist/i);
  await assert.rejects(actOnSource(stranger, id, { action: "end", homes: "withdraw" }));
  await assert.rejects(readSource(member, id));
  assert.deepEqual(await listSources(stranger), []);
});

test("after the start the homes are properties, and a second run changes nothing", async () => {
  await actOnSource(boss, id, { action: "start" });
  await bring(table(twelve));
  assert.equal(await db().property.count(), 12);
  const again = await bring(table(twelve));
  assert.equal((again.counts as Record<string, number>).same, 12);
  assert.equal(await db().property.count(), 12);
});

test("a value changed here stays, until it is given back", async () => {
  const home = await homeOf("H1");
  const definition = DEFINITIONS.properties;
  const by = { ...boss, defaultTeamId: null };
  await workspaceTx(workspaceId, async (tx) => {
    const row = (await findReadable(tx, boss.access, definition, home.id)) as Row;
    await change(tx, by, definition, row, checked(by, definition, { price: 210000 }, true), {});
  });
  await bring(table([lineOf(1, { price: "190000", beds: "4" }), ...twelve.slice(1)]));
  const kept = await homeOf("H1");
  assert.deepEqual([Number(kept.price), kept.bedrooms], [210000, 4]);
  const { origin } = await readOrigin(by, home.id);
  assert.deepEqual(
    origin!.own.map((entry) => entry.field),
    ["price"],
  );
  await giveBack(by, home.id, "price");
  assert.equal(Number((await homeOf("H1")).price), 190000);
});

test("a broken, empty or half file changes nothing", async () => {
  const states = async () =>
    (await db().property.findMany({ orderBy: { id: "asc" } })).map((home) => [home.id, home.status, String(home.price)]);
  const before = await states();
  const whole = table(twelve);
  assert.equal((await bring(whole.slice(0, -20))).status, "FAILED");
  assert.equal((await bring(FIELDS.join(","))).status, "FAILED");
  const half = await bring(table(twelve.slice(0, 1)));
  assert.match(half.error ?? "", /^many_gone/);
  assert.deepEqual(await states(), before);
});

test("homes that are gone are withdrawn, by a word or by being missing", async () => {
  await bring(table([lineOf(1), lineOf(2, { state: "off" }), ...twelve.slice(3)]));
  assert.equal((await homeOf("H2")).status, "WITHDRAWN");
  assert.equal((await homeOf("H3")).status, "WITHDRAWN");
});

test("kept homes stay as they are when a feed ends", async () => {
  const home = await homeOf("H5");
  await db().property.update({ where: { id: home.id }, data: { publicSlug: "mill-lane-feed-test", publishedAt: new Date() } });
  const before = await db().property.findUniqueOrThrow({ where: { id: home.id } });
  await actOnSource(boss, id, { action: "end", homes: "keep" });
  const after = await db().property.findUniqueOrThrow({ where: { id: home.id } });
  assert.deepEqual([after.publicSlug, after.status, after.publishedAt], [before.publicSlug, before.status, before.publishedAt]);
  assert.equal(await db().listingItem.count(), 0);
  assert.deepEqual(await readOrigin({ ...boss, defaultTeamId: null }, home.id), { origin: null });
});

test("a file with 5,000 homes is read", { timeout: 300_000 }, async () => {
  const input = sourceInput.parse({ name: "Large", kind: "upload", format: "custom", rules: {} });
  id = (await saveSource(boss, null, input)).id;
  await saveMapping(boss, id, mapping);
  const run = await bring(table(Array.from({ length: 5000 }, (_, i) => lineOf(i + 1, { ref: `L${i + 1}` }))));
  assert.equal(run.status, "DONE", run.error ?? "");
  assert.equal((run.counts as Record<string, number>).found, 5000);
});
