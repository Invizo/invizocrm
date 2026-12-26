import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import sharp from "sharp";
import type { CrmContext } from "@/lib/access/context";
import { closeDb, systemDb } from "@/lib/db";
import { finishUpload, processFile, UploadRefused } from "@/lib/files/upload";
import { ensureBuckets } from "@/lib/files/storage";
import { changeMatch, checkSend, listMatches, previewSend, sendMatches } from "@/lib/properties/matches";
import { runMatching } from "@/lib/properties/matching";
import { changePhoto, listPhotos, orderPhotos, removePhoto, startPhoto } from "@/lib/properties/photos";
import { readListing, sendEnquiry } from "@/lib/properties/public";
import { closeQueue, jobQueue } from "@/lib/queue/jobs";
import { setConsent } from "@/lib/records/consent";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord, deleteRecord, exportRecords, getRecord, listRecords, updateRecord } from "@/lib/records/engine";
import { previewImport, runImport } from "@/lib/records/import";
import { listNotifications } from "@/lib/records/notifications";
import { lastMailTo } from "@/tests/support/mail";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces, stamp } from "@/tests/support/people";

const { properties, requests, contacts, leads } = DEFINITIONS;
let workspace = "";
let boss: CrmContext;
let ann: CrmContext;
let bytes: Buffer;
const status = (wanted: number) => (error: unknown) => (error as { status?: number }).status === wanted;
const details = (error: unknown) => (error as { details?: { missing?: string[] } }).details;

before(async () => {
  await ensureBuckets();
  workspace = await makeWorkspace("Homes", { country: "US", currency: "USD" });
  const role = await makeRole(workspace, "Agent");
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada" }), workspace);
  ann = await contextOf(await makePerson(workspace, "REGULAR", { name: "Ann", roleIds: [role] }), workspace);
  bytes = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#7a8f6a" } })
    .jpeg()
    .toBuffer();
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeQueue();
  await closeDb();
});

async function photo(by: CrmContext, propertyId: string, content: Uint8Array = bytes, name = "front.jpg"): Promise<string> {
  const { id, fileId, uploadUrl } = await startPhoto(by, propertyId, { name, size: content.length });
  assert.equal((await fetch(uploadUrl, { method: "PUT", body: content as BodyInit })).status, 200);
  await finishUpload(workspace, fileId);
  await (await jobQueue().getJob(`file-${fileId}`))?.remove();
  await processFile(workspace, fileId);
  return id;
}
const facts = {
  type: "apartment",
  price: "400000",
  area: "Old Town",
  city: "Miami",
  bedrooms: "2",
  description: "Bright rooms.",
};
async function active(by: CrmContext, name: string, more: Record<string, unknown> = {}): Promise<string> {
  const id = await createRecord(by, properties, { name, ...facts, ...more });
  await photo(by, id);
  await updateRecord(by, properties, id, { status: "ACTIVE" });
  return id;
}

test("land has no rooms, and turning a home into land takes them out", async () => {
  const id = await createRecord(boss, properties, { name: "Plot 7", type: "land", bedrooms: "3", lotSize: "1,200" });
  let { values } = await getRecord(boss, properties, id);
  assert.deepEqual([values.bedrooms, values.lotSize, values.status, values.currency], [null, 1200, "DRAFT", "USD"]);
  const home = await createRecord(boss, properties, { name: "8 Pine Rd", type: "house", bedrooms: "3", interiorSize: "140" });
  await updateRecord(boss, properties, home, { type: "land" });
  ({ values } = await getRecord(boss, properties, home));
  assert.deepEqual([values.bedrooms, values.interiorSize], [null, null]);
  await assert.rejects(updateRecord(boss, properties, home, { lotSize: "-5" }), status(422));
});

test("publishing lists what is missing, and what visitors see cannot lose it", async () => {
  const id = await createRecord(boss, properties, { name: "1 Bay St", type: "apartment" });
  await assert.rejects(updateRecord(boss, properties, id, { status: "ACTIVE" }), (error) => {
    assert.deepEqual(details(error)?.missing, ["price", "description", "photo"]);
    return status(409)(error);
  });
  const first = await photo(boss, id);
  await updateRecord(boss, properties, id, { price: "500000", description: "Sea view", status: "ACTIVE" });
  await assert.rejects(updateRecord(boss, properties, id, { price: "" }), status(409));
  await assert.rejects(removePhoto(boss, first), status(409));
  await assert.rejects(changePhoto(boss, first, { floorPlan: true }), status(409));
  await updateRecord(boss, properties, id, { price: "450000" });
  await updateRecord(boss, properties, id, { status: "WITHDRAWN" });
  const log = await systemDb().propertyChange.findMany({ where: { propertyId: id }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(
    log.filter((entry) => entry.kind === "status").map((entry) => entry.to),
    ["DRAFT", "ACTIVE", "WITHDRAWN"],
  );
  assert.deepEqual(
    log.filter((entry) => entry.kind === "price").map((entry) => [entry.from, entry.to, entry.byName]),
    [
      [null, "500000", "Ada"],
      ["500000", "450000", "Ada"],
    ],
  );
});

test("one of ten photos is too large: nine are saved in the chosen order", async () => {
  const id = await createRecord(ann, properties, { name: "2 Bay St" });
  const names = Array.from({ length: 10 }, (_, index) => `${index}.jpg`);
  const results = await Promise.allSettled(
    names.map((name, index) =>
      index === 4 ? startPhoto(ann, id, { name, size: 26 * 1024 * 1024 }) : photo(ann, id, bytes, name),
    ),
  );
  const failed = results.filter((result) => result.status === "rejected");
  assert.equal(failed.length, 1);
  assert.ok(failed[0].reason instanceof UploadRefused && failed[0].reason.problem === "too_large");
  const photos = await listPhotos(ann, id);
  assert.equal(photos.length, 9);
  assert.ok(photos.every((entry) => entry.status === "READY" && entry.urls));
  const order = [...photos].reverse().map((entry) => entry.id);
  await orderPhotos(ann, id, order);
  assert.deepEqual(
    (await listPhotos(ann, id)).map((entry) => entry.id),
    order,
  );
  await changePhoto(ann, order[0], { description: "Kitchen", floorPlan: true });
  assert.deepEqual(
    (await listPhotos(ann, id)).slice(0, 1).map((entry) => [entry.description, entry.floorPlan]),
    [["Kitchen", true]],
  );
});

test("filters by range, and the cover is in the list", async () => {
  await active(boss, "3 Range Way", { price: "777000" });
  const { rows } = await listRecords(boss, properties, { filters: { priceMin: "776000", priceMax: "778000", status: "ACTIVE" } });
  assert.deepEqual(
    rows.map((row) => row.name),
    ["3 Range Way"],
  );
  assert.match(String(rows[0].photo), /^http.*webp$/);
  await assert.rejects(listRecords(boss, properties, { filters: { priceMin: "cheap" } }), status(422));
});

test("a hidden address appears nowhere on the public page", async () => {
  const id = await active(boss, "44 Secret Lane", {
    ...{ hideAddress: true, latitude: "25.7743", longitude: "-80.1937", postalCode: "33199" },
    description: "44  Secret Lane is quiet. A flat on secret lane, close to Secret\nLane market.",
    features: "Balcony, Secret Lane parking",
  });
  const { publicSlug } = await systemDb().property.findUniqueOrThrow({ where: { id } });
  const text = JSON.stringify(await readListing(publicSlug!));
  for (const secret of ["Secret", "25.77", "80.19", "33199"]) assert.ok(!text.includes(secret), secret);
  assert.ok(text.includes("Old Town"));
  assert.ok(text.includes("This address is quiet. A flat on this address"));
  await updateRecord(boss, properties, id, { hideAddress: false });
  assert.equal((await readListing(publicSlug!))?.facts.street, "44 Secret Lane");
  await updateRecord(boss, properties, id, { status: "DRAFT" });
  assert.equal(await readListing(publicSlug!), null);
  assert.equal(await readListing("no-such-home"), null);
});

test("an enquiry becomes a lead of the property's agent", async () => {
  const id = await active(ann, "5 Enquiry Rd");
  const { publicSlug } = await systemDb().property.findUniqueOrThrow({ where: { id } });
  const person = { name: "Eve Buyer", email: "eve@example.com", phone: "", message: "Is it free?", website: "" };
  await sendEnquiry(publicSlug!, person);
  await sendEnquiry(publicSlug!, { ...person, name: "Robot", website: "http://spam" });
  await assert.rejects(sendEnquiry(publicSlug!, { ...person, email: "" }), status(422));
  const found = await systemDb().lead.findMany({ where: { workspaceId: workspace, propertyId: id } });
  assert.deepEqual(
    found.map((lead) => [lead.name, lead.assignedToId, lead.wants]),
    [["Eve Buyer", ann.access.userId, "BUY"]],
  );
  assert.equal((await listRecords(ann, leads, { q: "Eve" })).rows[0].links?.propertyId[0].name, "5 Enquiry Rd");
  await updateRecord(ann, properties, id, { status: "SOLD" });
  await assert.rejects(sendEnquiry(publicSlug!, person), status(404));
  assert.equal((await readListing(publicSlug!))?.live, false);
});

test("matches: found, declined, back after a price change, gone when withdrawn", async () => {
  const email = `buyer-${stamp()}@example.com`;
  const contactId = await createRecord(ann, contacts, { name: "Bea Buyer", emails: email });
  const wish = { contactId, types: ["apartment"], areas: "Harbour", priceMax: "400000", mustHave: "parking" };
  const requestId = await createRecord(ann, requests, wish);
  assert.equal((await getRecord(ann, requests, requestId)).name, "Buy: apartment in Harbour");
  await assert.rejects(createRecord(ann, requests, { ...wish, priceMin: "500000" }), status(422));
  const id = await active(boss, "6 Match St", { area: "Harbour", price: "416000", features: "Parking, Garden" });
  await active(boss, "7 No Parking St", { area: "Harbour", price: "390000", features: "Garden" });
  await systemDb().property.updateMany({ where: { workspaceId: workspace, area: "Harbour" }, data: { teamIds: [] } });
  const [job] = (await jobQueue().getJobs(["waiting"])).filter((entry) => entry.data.propertyId === id);
  assert.ok(job, "becoming active starts a comparison");
  await runMatching(workspace, { propertyId: id });
  await runMatching(workspace, { propertyId: id });
  assert.equal((await listNotifications(ann)).items.filter((item) => item.kind === "match_new").length, 1);
  await runMatching(workspace, { requestId });
  const found = await listMatches(boss, "requests", requestId);
  assert.equal(found.length, 1);
  let [match] = found;
  assert.deepEqual([match.property.name, match.details[0]], ["6 Match St", { criterion: "price", fit: "close", off: 4 }]);
  await assert.rejects(changeMatch(boss, match.id, { state: "DECLINED", reason: "" }), status(422));
  await changeMatch(boss, match.id, { state: "DECLINED", reason: "Too expensive" });
  await runMatching(workspace, { propertyId: id });
  [match] = await listMatches(boss, "properties", id);
  assert.equal(match.state, "DECLINED", "nothing changed, so it stays declined");
  await updateRecord(boss, properties, id, { price: "395000" });
  await runMatching(workspace, { propertyId: id });
  [match] = await listMatches(boss, "requests", requestId);
  assert.deepEqual([match.state, match.score, match.returned], ["NEW", 100, { why: "price", before: "416000" }]);

  const input = { matchIds: [match.id], subject: "A home for you", message: "Hello Bea,\n\nhave a look." };
  assert.match((await previewSend(boss, requestId, input)).html, /6 Match St/);
  await sendMatches(boss, requestId, input);
  const mail = await lastMailTo(email);
  assert.match(mail.text, /6 Match St[^]*\$395,000[^]*\/homes\/apartment-miami-/);
  assert.equal((await listMatches(boss, "requests", requestId))[0].state, "SUGGESTED");
  await setConsent(boss, contacts, contactId, { channel: "EMAIL", allowed: false, source: "Phone call" });
  assert.equal((await checkSend(boss, requestId)).blocked, "no_consent");
  await assert.rejects(sendMatches(boss, requestId, input), status(409));

  const third = await active(boss, "8 Match St", { area: "Harbour", price: "300000", features: "Parking" });
  await runMatching(workspace, { propertyId: third });
  await updateRecord(boss, properties, third, { status: "WITHDRAWN" });
  await runMatching(workspace, { propertyId: third });
  assert.deepEqual(await listMatches(boss, "properties", third), []);
});

test("import brings properties in as drafts, export names the owners", async () => {
  const file = { name: "homes.csv", bytes: Buffer.from("Address,Type,Beds,Price,Status\n9 Csv St,House,4,250000,ACTIVE\n") };
  const preview = await previewImport(boss, properties, file, ["name", "type", "bedrooms", "price", null]);
  assert.deepEqual([preview.ready, preview.refusedTotal], [1, 0]);
  await runImport(boss, properties, file, ["name", "type", "bedrooms", "price", null], true);
  const [row] = (await listRecords(boss, properties, { q: "9 Csv" })).rows;
  assert.deepEqual([row.values.status, row.values.type, row.values.bedrooms, row.currency], ["DRAFT", "house", 4, "USD"]);
  const owner = await createRecord(boss, contacts, { name: "Olga Owner" });
  await updateRecord(boss, properties, row.id, { ownerIds: [owner] });
  assert.match(await exportRecords(boss, properties, { q: "9 Csv" }), /Olga Owner/);
  await assert.rejects(previewImport(boss, requests, file), status(404));
  await deleteRecord(boss, contacts, owner);
  assert.deepEqual((await getRecord(boss, properties, row.id)).values.ownerIds, []);
});
