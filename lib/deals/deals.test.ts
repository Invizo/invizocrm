import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { closeDb, systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { changeStep, readChecklist, startChecklist } from "@/lib/deals/checklist";
import { readCommission, saveCommission, commissionInput } from "@/lib/deals/commission";
import { board, createDeal, dealDetail, forecast, moveDeal, updateDeal } from "@/lib/deals/deals";
import {
  changeOffer,
  dealOffers,
  decideOffer,
  listOffers,
  makeOffer,
  offerInput,
  removeOffer,
  watchDeadlines,
} from "@/lib/deals/offers";
import {
  addPipeline,
  addStartingPipelines,
  archivePipeline,
  readPipelines,
  savePipeline,
  type PipelineInput,
  type PipelineRow,
} from "@/lib/deals/pipelines";
import { readHistory } from "@/lib/history/read";
import { DEFINITIONS } from "@/lib/records/definitions";
import { mergeContacts } from "@/lib/records/duplicates";
import { createRecord, deleteRecord, getRecord, listRecords } from "@/lib/records/engine";
import { ERASED_NAME, erasePerson } from "@/lib/records/erase";
import { convertLead } from "@/lib/records/leads";
import { readTimeline } from "@/lib/records/timeline";
import { closeQueue } from "@/lib/queue/jobs";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const { contacts, properties, leads, deals } = DEFINITIONS;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let workspace: string;
let boss: CrmContext;
let ana: CrmContext;
let ben: CrmContext;
let selling: PipelineRow;
let rentals: PipelineRow;

const code = (wanted: string) => (error: { code?: string }) => error.code === wanted;
const status = (wanted: number) => (error: { status?: number }) => error.status === wanted;
const field = (name: string, words?: RegExp) => (error: { details?: { fields?: Record<string, string> } }) => {
  assert.match(error.details?.fields?.[name] ?? "", words ?? /./);
  return true;
};

const stageOf = (name: string, pipeline = selling) => pipeline.stages.find((stage) => stage.name === name)!.id;
const offer = (input: object) => offerInput.parse({ offeredOn: "2026-12-01", ...input });
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const contact = (by: CrmContext, name: string) => createRecord(by, contacts, { name });
const home = (by: CrmContext, name: string, values: object = {}) =>
  createRecord(by, properties, { name, area: "Clifton", price: "400000", type: "house", ...values });
const inputOf = (pipeline: PipelineRow): PipelineInput => ({
  ...{ name: pipeline.name, checklist: pipeline.checklist, moves: {} },
  stages: pipeline.stages.map((stage) => ({ ...stage })),
});
const again = async (id: string) => (await readPipelines(workspaceDb(workspace))).find((entry) => entry.id === id)!;

before(async () => {
  workspace = await makeWorkspace("Deals agency", { currency: "GBP", country: "GB", timeZone: "Europe/London" });
  await workspaceTx(workspace, (db) => addStartingPipelines(db, workspace));
  const agent = await makeRole(workspace, "Agent");
  const person = async (name: string, kind: "ADMIN" | "REGULAR" = "REGULAR") =>
    contextOf(await makePerson(workspace, kind, { name, roleIds: kind === "ADMIN" ? [] : [agent] }), workspace);
  boss = await person("Boss", "ADMIN");
  ana = await person("Ana");
  ben = await person("Ben");
  const all = await readPipelines(workspaceDb(workspace));
  assert.deepEqual(
    all.map((pipeline) => pipeline.name),
    ["Selling", "Buying", "Rentals"],
  );
  [selling, , rentals] = all;
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeQueue();
  await closeDb();
});

test("a new deal starts in the first stage and takes the address or the contact as its name", async () => {
  const property = await home(ana, "1 First Street");
  const seller = await contact(ana, "Sam Seller");
  const id = await createDeal(ana, { propertyId: property, value: "400000", contacts: [{ contactId: seller, part: "seller" }] });
  const deal = await getRecord(ana, deals, id);
  assert.equal(deal.name, "1 First Street");
  assert.equal(deal.stage?.name, "Valuation booked");
  assert.equal(deal.currency, "GBP");
  assert.equal(deal.contactName, "Sam Seller");
  const detail = await dealDetail(ana, id);
  assert.deepEqual(
    detail.contacts.map(({ name, part }) => [name, part]),
    [["Sam Seller", "seller"]],
  );
  assert.equal(detail.property?.name, "1 First Street");

  const looking = await createDeal(ana, { contacts: [{ contactId: seller, part: "buyer" }], pipelineId: rentals.id });
  assert.equal((await getRecord(ana, deals, looking)).name, "Sam Seller");
  assert.equal((await dealDetail(ana, looking)).property, null, "a buyer without a home yet");
  await assert.rejects(createDeal(ana, {}), field("name"));
});

test("colleagues do not see a deal until they work on it, and contacts they cannot read stay out of it", async () => {
  const hidden = await contact(ana, "Private Person");
  const id = await createDeal(ana, { name: "Shared deal", contacts: [{ contactId: hidden, part: "buyer" }] });
  await assert.rejects(getRecord(ben, deals, id), status(404));
  await assert.rejects(dealDetail(ben, id), status(404));
  await assert.rejects(moveDeal(ben, id, { stageId: stageOf("Lost"), updateProperty: false }), status(404));
  await updateDeal(boss, id, { agentIds: [ben.access.userId] });
  assert.deepEqual((await dealDetail(ben, id)).contacts, []);
  assert.equal((await getRecord(ben, deals, id)).contactName, null);
  // Saving the people as Ben sees them does not remove the one he does not see.
  const own = await contact(ben, "Ben's lawyer");
  await updateDeal(ben, id, { contacts: [{ contactId: own, part: "lawyer" }] });
  assert.equal((await dealDetail(boss, id)).contacts.length, 2);
  await assert.rejects(updateDeal(ben, id, { contacts: [{ contactId: hidden, part: "tenant" }] }), status(404));
});

test("winning asks for a price and a day and marks the property sold, losing asks for a reason", async () => {
  const property = await home(ana, "2 Second Street");
  const id = await createDeal(ana, { propertyId: property, value: "400000" });
  await moveDeal(ana, id, { stageId: stageOf("On the market"), updateProperty: false });
  await assert.rejects(moveDeal(ana, id, { stageId: stageOf("Sold"), updateProperty: true }), field("finalPrice"));
  await assert.rejects(moveDeal(ana, id, { stageId: stageOf("Lost"), updateProperty: false }), field("lostReason"));
  await assert.rejects(
    moveDeal(ana, id, { stageId: stageOf("Lost"), lostReason: "Bad weather", updateProperty: false }),
    field("lostReason"),
  );
  await moveDeal(ana, id, { stageId: stageOf("Sold"), finalPrice: "395000", closedOn: "2026-12-20", updateProperty: true });
  const sold = await getRecord(ana, properties, property);
  assert.deepEqual([sold.values.status, sold.values.price], ["SOLD", "395000"]);
  assert.match(String(sold.values.closedOn), /^2026-12-20/);
  const deal = await getRecord(ana, deals, id);
  assert.deepEqual([deal.stage?.outcome, deal.values.finalPrice], ["WON", "395000"]);
  // Back to an open stage: nothing about the closing stays.
  await moveDeal(ana, id, { stageId: stageOf("Offer accepted"), updateProperty: false });
  assert.equal((await getRecord(ana, deals, id)).values.finalPrice, null);
  const flat = await home(ana, "2b Second Street", { purpose: "RENT", price: "1500" });
  const rent = await createDeal(ana, { propertyId: flat, pipelineId: rentals.id });
  const rented = stageOf("Rented", rentals);
  await moveDeal(ana, rent, { stageId: rented, finalPrice: "1450", closedOn: "2026-12-21", updateProperty: true });
  assert.equal((await getRecord(ana, properties, flat)).values.status, "RENTED");
});

test("a stage with deals is removed only when they have somewhere to go", async () => {
  const id = await addPipeline(boss, "Land");
  const first = await again(id);
  const [open, won, lost] = first.stages;
  const deal = await createDeal(boss, { name: "Field by the river", stageId: open.id });
  await savePipeline(boss, id, {
    ...inputOf(first),
    stages: [open, { name: "Searching", outcome: "OPEN", probability: 20, stuckAfterDays: 14 }, won, lost],
  });
  const { stages } = await again(id);
  const without = { ...inputOf(first), stages: stages.filter((stage) => stage.id !== open.id) };
  await assert.rejects(savePipeline(boss, id, without), (error: { code: string; details: { stages: object[] } }) => {
    assert.equal(error.code, "stage_in_use");
    assert.deepEqual(error.details.stages, [{ id: open.id, name: "New", outcome: "OPEN", deals: 1 }]);
    return true;
  });
  // Lost is not a place for an open deal, and neither is a stage that does not exist.
  await assert.rejects(savePipeline(boss, id, { ...without, moves: { [open.id]: lost.id } }), code("stage_in_use"));
  await assert.rejects(savePipeline(boss, id, { ...without, moves: { [open.id]: "nowhere" } }), code("stage_in_use"));
  assert.equal((await getRecord(boss, deals, deal)).stage?.name, "New", "a refused save changes nothing");
  await savePipeline(boss, id, { ...without, moves: { [open.id]: stages[1].id } });
  assert.equal((await getRecord(boss, deals, deal)).stage?.name, "Searching");
  assert.deepEqual(
    (await again(id)).stages.map((stage) => stage.name),
    ["Searching", "Won", "Lost"],
  );
  await assert.rejects(
    savePipeline(boss, id, { ...inputOf(await again(id)), stages: [stages[1], stages[2]] }),
    field("stages", /lost/),
  );
});

test("an archived pipeline takes no new deals, and one stays in use", async () => {
  const id = await addPipeline(boss, "Old ways");
  const [open] = (await again(id)).stages;
  await archivePipeline(boss, id, true);
  await assert.rejects(createDeal(boss, { name: "Too late", stageId: open.id }), status(404));
  await archivePipeline(boss, id, false);
  await createDeal(boss, { name: "In time", stageId: open.id });
});

test("stuck deals, totals per currency and the forecast", async () => {
  const id = await addPipeline(boss, "Forecast");
  const [open] = (await again(id)).stages;
  const make = (name: string, value: string, currency: string) => createDeal(boss, { name, value, currency, stageId: open.id });
  const old = await make("Old deal", "100000", "GBP");
  await make("New deal", "50000", "GBP");
  await make("Euro deal", "70000", "EUR");
  await make("No value yet", "", "USD");
  // The limit is 14 days: on the 15th day in the stage a deal counts as stuck, not a moment before.
  const since = (time: number) => systemDb().deal.update({ where: { id: old }, data: { stageSince: new Date(time) } });
  await since(Date.now() - 15 * DAY + 60_000);
  const filters = { pipelineId: id };
  const stuck = () => listRecords(boss, deals, { filters: { ...filters, stuck: "1" } });
  assert.equal((await stuck()).total, 0);
  await since(Date.now() - 15 * DAY);
  const { rows } = await stuck();
  assert.deepEqual(
    rows.map((row) => [row.name, row.stage?.days, row.stage?.stuck]),
    [["Old deal", 15, true]],
  );
  const { columns } = await board(boss, id, {});
  assert.deepEqual(columns[0].sums, [
    { currency: "EUR", total: "70000.00", weighted: "7000.00" },
    { currency: "GBP", total: "150000.00", weighted: "15000.00" },
  ]);
  assert.equal(columns[0].count, 4);
  assert.equal(columns[0].deals[0].name, "Old deal", "the longest in the stage is on top");
  assert.equal((await forecast(boss, { filters }))[0].sums.length, 2);
  assert.equal((await forecast(boss, { filters: { ...filters, assignedToId: "none" } })).length, 0);

  const won = (await again(id)).stages.find((stage) => stage.outcome === "WON")!;
  await moveDeal(boss, old, { stageId: won.id, finalPrice: "95000", closedOn: "2026-12-01", updateProperty: false });
  const sold = (await board(boss, id, {})).columns.find((column) => column.stage.id === won.id)!;
  assert.deepEqual(
    sold.sums,
    [{ currency: "GBP", total: "95000.00", weighted: "95000.00" }],
    "a won deal counts its final price",
  );
});

// ------------------------------------------------------------------------------------------------ Offers

test("offer, counter-offer, second counter-offer: three amounts in order with who made each", async () => {
  const property = await home(ana, "3 Third Street");
  const buyer = await contact(ana, "Bea Buyer");
  const id = await createDeal(ana, { propertyId: property, value: "400000", contacts: [{ contactId: buyer, part: "buyer" }] });
  const first = await makeOffer(ana, id, offer({ amount: "380,000", contactId: buyer }));
  const second = await makeOffer(ana, id, offer({ amount: "395000", answersId: first }));
  await assert.rejects(makeOffer(ana, id, offer({ amount: "385000", answersId: first })), code("offer_closed"));
  await makeOffer(ana, id, offer({ amount: "390000", answersId: second }));
  const { offers } = await dealOffers(ana, id);
  assert.deepEqual(
    offers.map(({ amount, side, status, createdBy }) => [amount, side, status, createdBy]),
    [
      ["380000", "buyer", "COUNTERED", "Ana"],
      ["395000", "seller", "COUNTERED", "Ana"],
      ["390000", "buyer", "SUBMITTED", "Ana"],
    ],
  );
  assert.equal(offers[2].contact?.name, "Bea Buyer", "the buyer stays the same along the chain");
  await assert.rejects(makeOffer(ana, id, offer({ amount: "0" })), field("amount"));
  await assert.rejects(makeOffer(ana, id, offer({ amount: "" })), field("amount"));
  await assert.rejects(makeOffer(ben, id, offer({ amount: "1" })), status(404));
  await assert.rejects(decideOffer(ben, first, { action: "accept", updateProperty: false }), status(404));
  const shown = await readTimeline(ana, contacts, buyer, undefined, "offer");
  assert.equal(shown.entries.length, 3);
  assert.equal((await readTimeline(ana, properties, property, undefined, "offer")).entries.length, 3);
});

test("a draft counter-offer answers nothing until it is sent", async () => {
  const id = await createDeal(ana, { name: "Draft deal" });
  const first = await makeOffer(ana, id, offer({ amount: "200000" }));
  const draft = await makeOffer(ana, id, offer({ amount: "210000", answersId: first, draft: true }));
  await changeOffer(ana, draft, { amount: "215000", side: "buyer" });
  const now = async () => (await dealOffers(ana, id)).offers.map((entry) => [entry.amount, entry.side, entry.status]);
  assert.deepEqual(await now(), [
    ["200000", "buyer", "SUBMITTED"],
    ["215000", "seller", "DRAFT"],
  ]);
  await decideOffer(ana, draft, { action: "submit", updateProperty: false });
  assert.deepEqual(
    (await now()).map((entry) => entry[2]),
    ["COUNTERED", "SUBMITTED"],
  );
  await assert.rejects(changeOffer(ana, draft, { amount: "1" }), code("offer_sent"));
  await assert.rejects(removeOffer(ana, draft), code("offer_sent"));
  const other = await makeOffer(ana, id, offer({ amount: "1000", draft: true }));
  await removeOffer(ana, other);
  assert.equal((await now()).length, 2);
});

test("an offer expires on its own, after one reminder a day before", async () => {
  const id = await createDeal(boss, { name: "Clock deal", assignedToId: ana.access.userId, agentIds: [ben.access.userId] });
  const long = await makeOffer(ana, id, offer({ amount: "300000", expiresAt: inHours(72) }));
  await makeOffer(ana, id, offer({ amount: "310000", expiresAt: inHours(5) }));
  await assert.rejects(makeOffer(ana, id, offer({ amount: "1", expiresAt: inHours(-1) })), field("expiresAt"));
  const told = async (kind: string) => systemDb().notification.count({ where: { recordId: id, kind } });
  const at = (hours: number) => watchDeadlines(new Date(Date.now() + hours * HOUR));
  const states = async () => (await dealOffers(ana, id)).offers.map((entry) => entry.status);

  await at(1);
  assert.equal(await told("offer_expiring"), 0, "whoever sets five hours needs no reminder of it");
  await at(6);
  assert.deepEqual(await states(), ["SUBMITTED", "EXPIRED"]);
  assert.equal(await told("offer_expired"), 2, "both agents of the deal");
  await at(47);
  assert.equal(await told("offer_expiring"), 0);
  await at(49);
  await at(50);
  assert.equal(await told("offer_expiring"), 2, "once, not every minute");
  await changeOffer(ana, long, { expiresAt: new Date(inHours(96)) });
  await at(73);
  assert.equal(await told("offer_expiring"), 4, "a new deadline has its own reminder");
  await at(97);
  assert.deepEqual(await states(), ["EXPIRED", "EXPIRED"]);
  await assert.rejects(decideOffer(ana, long, { action: "accept", updateProperty: false }), code("offer_closed"));
  await changeOffer(ana, long, { expiresAt: new Date(inHours(48)) });
  assert.deepEqual(await states(), ["SUBMITTED", "EXPIRED"], "extended, so it is open again");
  const { entries } = await readHistory(boss.db, boss.access, { recordType: "offer", recordId: long });
  assert.ok(entries.some((entry) => entry.byKind === "SYSTEM" && entry.changes.status?.to === "EXPIRED"));
});

test("accepting sets the value, reserves the property, lists the other offers and starts the checklist", async () => {
  const property = await home(ana, "4 Fourth Street", { description: "A house with a garden and four bedrooms." });
  await systemDb().property.update({ where: { id: property }, data: { status: "ACTIVE" } });
  const buyer = await contact(ana, "Olga Other");
  const id = await createDeal(ana, { propertyId: property, value: "400000" });
  const rival = await createDeal(ana, { name: "Rival deal", propertyId: property });
  const other = await makeOffer(ana, rival, offer({ amount: "370000", contactId: buyer }));
  const best = await makeOffer(ana, id, offer({ amount: "392500" }));
  await systemDb().property.update({ where: { id: property }, data: { status: "ACTIVE" } });
  const { others } = await decideOffer(ana, best, { action: "accept", updateProperty: false });
  assert.deepEqual(
    others.map(({ id: found, amount, contactName, deal }) => [found, amount, contactName, deal.name]),
    [[other, "370000", "Olga Other", "Rival deal"]],
  );
  assert.equal((await dealOffers(ana, rival)).offers[0].status, "SUBMITTED", "the other offer stays open");
  assert.equal((await getRecord(ana, deals, id)).values.value, "392500");
  const second = await makeOffer(ana, id, offer({ amount: "400000" }));
  await assert.rejects(decideOffer(ana, second, { action: "accept", updateProperty: false }), code("offer_accepted"));

  const { steps } = await readChecklist(ana, id);
  assert.equal(steps.length, selling.checklist.length);
  assert.deepEqual([steps[0].name, steps[0].assignedToId], ["Send the offer confirmation", ana.access.userId]);
  const [first, next] = steps.map((step) => new Date(step.dueAt!).getTime());
  assert.ok(first > Date.now() && first < Date.now() + 2 * DAY && next > first);
  assert.equal((await readTimeline(ana, deals, id, undefined, "task")).entries.length, 0, "the checklist has its own place");
  await assert.rejects(startChecklist(ana, id), code("no_checklist"));
  await changeStep(ana, id, steps[0].id, { done: true });
  assert.ok((await readChecklist(ana, id)).steps[0].doneAt);
  await assert.rejects(changeStep(ben, id, steps[1].id, { done: true }), status(404));
  await assert.rejects(changeStep(ana, rival, steps[1].id, { done: true }), status(404));

  await decideOffer(ana, best, { action: "withdraw", updateProperty: false });
  await decideOffer(ana, second, { action: "accept", updateProperty: false });
  assert.equal((await readChecklist(ana, id)).steps.length, selling.checklist.length, "still one checklist");
});

test("the offers list holds the offers of deals the person sees", async () => {
  const id = await createDeal(ben, { name: "Ben's deal" });
  await makeOffer(ben, id, offer({ amount: "5000", expiresAt: inHours(30) }));
  const mine = await listOffers(ben, { state: "all" });
  assert.ok(mine.some((entry) => entry.deal.name === "Ben's deal"));
  assert.ok(!(await listOffers(ana, { state: "all" })).some((entry) => entry.deal.name === "Ben's deal"));
  const open = await listOffers(boss, { state: "open" });
  assert.ok(open.every((entry) => ["DRAFT", "SUBMITTED"].includes(entry.status)));
  assert.equal((await listOffers(boss, { state: "all", mine: "1" })).length, 0);
});

// ------------------------------------------------------------------------------------------------ Commission

const split = (...shares: object[]) => commissionInput.parse({ rate: "2", shares });

test("a commission split of 95 percent is refused and says that 5 are missing", async () => {
  const id = await createDeal(boss, { name: "Split deal", value: "300000", agentIds: [ana.access.userId, ben.access.userId] });
  const agency = { kind: "agency", percent: "50" };
  const agent = (by: CrmContext, percent: string) => ({ kind: "agent", userId: by.access.userId, percent });
  await assert.rejects(
    saveCommission(boss, id, split(agency, agent(ana, "25"), agent(ben, "20"))),
    field("shares", /95 percent\. 5 percent is missing/),
  );
  await assert.rejects(saveCommission(boss, id, split(agency, agent(ana, "60"))), field("shares", /10 percent too much/));
  await saveCommission(boss, id, split(agency, agent(ana, "33.333"), { ...agent(ben, "16.667"), paidAmount: "500" }));
  const all = await readCommission(boss, id);
  assert.equal(all?.total, "6000.00");
  assert.deepEqual(
    all?.shares.map((share) => share.expected),
    ["3000.00", "1999.98", "1000.02"],
  );
  assert.equal(all?.shares[2].paidAmount, "500.00");

  // Ana works on the deal and reads her share, nothing else.
  const own = await readCommission(ana, id);
  assert.deepEqual(
    own?.shares.map((share) => [share.userId, share.expected]),
    [[ana.access.userId, "1999.98"]],
  );
  assert.deepEqual([own?.all, own?.total, own?.rate, own?.amount], [false, null, null, null]);
  assert.ok(!JSON.stringify(own).includes(ben.access.userId));
  await assert.rejects(saveCommission(ana, id, split({ kind: "agency", percent: "100" })), status(403));
  const { entries } = await readHistory(boss.db, ana.access, {});
  assert.ok(!entries.some((entry) => entry.recordType === "commission"), "the history does not tell either");
  assert.ok((await readHistory(boss.db, boss.access, {})).entries.some((entry) => entry.recordType === "commission"));
  const stranger = await createDeal(boss, { name: "Not Ana's" });
  await assert.rejects(readCommission(ana, stranger), status(404));
});

test("a percentage follows the final price, a fixed amount does not", async () => {
  const id = await createDeal(boss, { name: "Price deal", value: "200000" });
  await saveCommission(boss, id, split({ kind: "agency", percent: "100" }));
  assert.equal((await readCommission(boss, id))?.total, "4000.00");
  await moveDeal(boss, id, { stageId: stageOf("Sold"), finalPrice: "210000", closedOn: "2026-12-20", updateProperty: false });
  assert.equal((await readCommission(boss, id))?.total, "4200.00");
  const fixed = commissionInput.parse({ amount: "5000", shares: [{ kind: "partner", name: "Coast Agency", percent: 100 }] });
  await saveCommission(boss, id, fixed);
  assert.equal((await readCommission(boss, id))?.total, "5000.00");
  await assert.rejects(saveCommission(boss, id, { ...fixed, rate: "2" }), field("rate"));
});

// ------------------------------------------------------------------------------------------------ Leads and people

test("a lead becomes a contact, a request, a property and a deal with its details", async () => {
  const id = await createRecord(ana, leads, {
    ...{ name: "Lena Lead", email: "lena@example.com", wants: "SELL", budget: "250000", areas: ["Redland"] },
    ...{ message: "Two bedrooms, quiet street.", source: "website" },
  });
  const { contactId } = await convertLead(ana, id, {
    request: true,
    property: { name: "5 Fifth Street" },
    deal: { pipelineId: selling.id },
  });
  const lead = await getRecord(ana, leads, id);
  assert.deepEqual(
    lead.became?.map((entry) => entry.slug),
    ["requests", "properties", "deals"],
  );
  const [request, property, deal] = lead.became!;
  assert.equal((await getRecord(ana, DEFINITIONS.requests, request.id)).values.priceMax, "250000");
  const made = await getRecord(ana, properties, property.id);
  assert.deepEqual([made.values.area, made.values.ownerIds], ["Redland", [contactId]]);
  const view = await getRecord(ana, deals, deal.id);
  assert.deepEqual([view.name, view.values.value, view.values.source], ["5 Fifth Street", "250000", "website"]);
  assert.equal((await dealDetail(ana, deal.id)).contacts[0].part, "seller");
  assert.deepEqual((await getRecord(ben, leads, id).catch(() => null))?.became, undefined);
});

test("merging two contacts keeps one entry per deal and part, with the offers of both", async () => {
  const keep = await contact(ana, "Mia Merge");
  const gone = await contact(ana, "M. Merge");
  const parts = [
    { contactId: keep, part: "buyer" as const },
    { contactId: gone, part: "buyer" as const },
    { contactId: gone, part: "tenant" as const },
  ];
  const id = await createDeal(ana, { name: "Merge deal", contacts: parts });
  await makeOffer(ana, id, offer({ amount: "9000", contactId: gone }));
  await mergeContacts(ana, keep, gone, []);
  const { contacts: people } = await dealDetail(ana, id);
  assert.deepEqual(people.map((entry) => [entry.contactId, entry.part]).sort(), [
    [keep, "buyer"],
    [keep, "tenant"],
  ]);
  assert.equal((await dealOffers(ana, id)).offers[0].contact?.id, keep);
});

test("erasing a person leaves the deal's amounts and dates without their name", async () => {
  const person = await contact(ana, "Erik Erased");
  const id = await createDeal(ana, { value: "123000", contacts: [{ contactId: person, part: "buyer" }] });
  const made = await makeOffer(ana, id, offer({ amount: "120000", contactId: person, conditions: "Erik pays cash." }));
  await erasePerson(boss, contacts, person);
  const deal = await getRecord(ana, deals, id);
  assert.deepEqual([deal.name, deal.values.value], [ERASED_NAME, "123000"]);
  const [left] = (await dealOffers(ana, id)).offers;
  assert.deepEqual([left.id, left.amount, left.conditions], [made, "120000", null]);
  const history = await systemDb().changeEntry.findMany({ where: { workspaceId: workspace, recordId: { in: [id, made] } } });
  assert.ok(history.length > 0 && !JSON.stringify(history).includes("Erik"));
});

test("deleting a deal removes its offers and steps", async () => {
  const id = await createDeal(boss, { name: "Gone deal" });
  await makeOffer(boss, id, offer({ amount: "1000" }));
  await startChecklist(boss, id);
  await deleteRecord(boss, deals, id);
  assert.equal(await systemDb().offer.count({ where: { dealId: id } }), 0);
  assert.equal(await systemDb().task.count({ where: { recordId: id } }), 0);
});
