import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createEvent, eventInput } from "@/lib/calendar/events";
import { prepareVisit, sameStreet } from "@/lib/calendar/preparation";
import { closeDb, systemDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { builtInPermissions } from "@/lib/support/permissions";
import { createTicket } from "@/lib/support/tickets";
import { makeHome } from "@/tests/support/homes";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";
import { makeWebsite } from "@/tests/support/support";

let workspace = "";
let boss: Awaited<ReturnType<typeof contextOf>>;
let nora: Awaited<ReturnType<typeof contextOf>>;
let pia: Awaited<ReturnType<typeof contextOf>>;
let sam = "";
let visit = "";
let sold = "";
let sale = "";
let before12 = "";
let owner = "";
let ticket = "";

const at = (days: number, hour = 10) => {
  const start = new Date(Date.UTC(2027, 0, 11 + days, hour));
  return { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3_600_000).toISOString() };
};

before(async () => {
  workspace = await makeWorkspace("Visit preparation", { country: "GB" });
  const db = systemDb();
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada Boss" }), workspace);
  const agent = await makeRole(workspace, "Agent");
  const ownOnly = await makeRole(workspace, "Own only", {
    records: Object.fromEntries(
      ["lead", "contact", "company", "property", "request", "deal", "offer", "event", "task", "call"].map((type) => [
        type,
        { create: true, read: "own", edit: "own", delete: "no", stream: "own" },
      ]),
    ) as never,
  });
  sam = await makePerson(workspace, "REGULAR", { name: "Sam Seller", roleIds: [agent] });
  // Nora values homes with the rights a new workspace gives its agents. Pia may read only what is hers.
  const noraId = await makePerson(workspace, "REGULAR", { name: "Nora North", roleIds: [agent], supportLevel: "junior" });
  const piaId = await makePerson(workspace, "REGULAR", { name: "Pia Own", roleIds: [ownOnly] });
  nora = await contextOf(noraId, workspace);
  pia = await contextOf(piaId, workspace);

  // What the agency did before: Sam sold 12 Elm Road for its owner, after valuing it.
  owner = (await db.contact.create({ data: { workspaceId: workspace, name: "Olga Owner", assignedToId: sam } })).id;
  const home = { assignedToId: sam, city: "Northbridge", postalCode: "NB1 4AA", publicSlug: null, publishedAt: null };
  sold = (
    await makeHome(workspace, "12 Elm Road", { ...home, status: "SOLD", closedOn: new Date("2025-03-14"), ownerIds: [owner] })
  ).id;
  await makeHome(workspace, "14 Elm Road", home);
  await makeHome(workspace, "12 Elm Road", { ...home, city: "Southport", postalCode: "SP2 1AB" });
  const pipeline = await db.pipeline.create({
    data: {
      ...{ workspaceId: workspace, name: "Sales", position: 0, checklist: [] },
      stages: { create: [{ workspaceId: workspace, name: "Won", probability: 100, outcome: "WON", position: 0 }] },
    },
    include: { stages: true },
  });
  sale = (
    await db.deal.create({
      data: {
        ...{ workspaceId: workspace, name: "Sale of 12 Elm Road", assignedToId: sam, stageId: pipeline.stages[0].id },
        ...{ propertyId: sold, currency: "USD", finalPrice: 310_000, closedOn: new Date("2025-03-14") },
      },
    })
  ).id;
  before12 = await createEvent(
    boss,
    eventInput.parse({ type: "VALUATION", name: "Valuation, 12 Elm Road", agentIds: [sam], timeZone: "UTC", ...at(-700) }),
  );
  await db.event.update({ where: { id: before12 }, data: { visit: { street: "12 elm road", place: "Northbridge" } } });

  // The new visit, booked from a conversation by an owner who said a few things.
  const tenant = await makeWebsite(workspace, "Harbour Homes");
  ticket = (await createTicket(tenant, { subject: "Selling my house", channel: "CHAT", requesterName: "Vera Owner" })).id;
  // A colleague has taken the conversation.
  await db.supportTicket.update({ where: { id: ticket }, data: { assigneeId: sam } });
  const lead = await db.lead.create({
    data: { workspaceId: workspace, name: "Vera Owner", assignedToId: noraId, source: "Website chat" },
  });
  visit = await createEvent(
    boss,
    eventInput.parse({
      ...{ type: "VALUATION", name: "Valuation, 12 Elm Road", agentIds: [noraId, piaId], timeZone: "UTC" },
      ...{ place: "12 Elm Road, NB1 4AA Northbridge", leadId: lead.id, ticketId: ticket, ...at(3) },
    }),
  );
  await db.event.update({
    where: { id: visit },
    data: {
      visit: {
        ...{ street: "12 Elm Road", place: "NB1 4AA Northbridge", type: "house", reason: "sell" },
        ...{ timeline: "before the summer", about: "Three bedrooms, new roof in 2024." },
      },
    },
  });
});
after(async () => {
  await removeWorkspaces(workspace);
  await Promise.all([closeQueue(), closeDb()]);
});

const kinds = (earlier: { kind: string; id: string }[]) => earlier.map((entry) => `${entry.kind}:${entry.id}`).sort();

test("two ways of writing one street are the same address, and a neighbour is not", () => {
  assert.ok(sameStreet("12 Elm Road", "12 elm road"));
  assert.ok(sameStreet("Flat 2, 12 Elm Road", "12 Elm Road"));
  assert.ok(sameStreet("12 Élm-Road", "12 elm road"));
  assert.ok(!sameStreet("14 Elm Road", "12 Elm Road"));
  assert.ok(!sameStreet("Elm Road", "12 Elm Road"), "without a number it could be any house");
  assert.ok(!sameStreet("12", "12 Elm Road"));
  assert.ok(!sameStreet("112 Elm Road", "12 Elm Road"));
});

test("the visit shows what the owner said, the lead and the conversation", async () => {
  const seen = await prepareVisit(boss, visit, builtInPermissions("manager"));
  assert.deepEqual(seen.address, { street: "12 Elm Road", place: "NB1 4AA Northbridge" });
  assert.deepEqual(seen.said, {
    ...{ type: "house", reason: "sell", timeline: "before the summer", about: "Three bedrooms, new roof in 2024." },
  });
  assert.equal(seen.lead?.name, "Vera Owner");
  assert.deepEqual(seen.conversation, { ticketId: ticket, subject: "Selling my house" });
});

test("an admin sees the earlier sale, the home, its owner and the earlier valuation at the same address", async () => {
  const { earlier } = await prepareVisit(boss, visit, builtInPermissions("manager"));
  assert.deepEqual(
    kinds(earlier),
    [`deal:${sale}`, `owner:${owner}`, `property:${sold}`, `visit:${before12}`].sort(),
    "not number 14, and not the same street in another town",
  );
  const deal = earlier.find((entry) => entry.kind === "deal");
  assert.deepEqual(deal?.kind === "deal" && [deal.outcome, deal.stage, deal.finalPrice, deal.closedOn], [
    ...["WON", "Won", "310000", "2025-03-14"],
  ]);
  const home = earlier.find((entry) => entry.kind === "property");
  assert.deepEqual(home?.kind === "property" && [home.status, home.closedOn], ["SOLD", "2025-03-14"]);
});

test("earlier contacts with the address appear only to people with the right to read them", async () => {
  // An agent reads every home of the agency, but deals, contacts and events of a colleague outside their team stay shut.
  const agent = await prepareVisit(nora, visit, builtInPermissions("junior"));
  assert.deepEqual(kinds(agent.earlier), [`property:${sold}`]);
  assert.equal(agent.lead?.name, "Vera Owner", "her own lead");
  assert.equal(agent.conversation, null, "a junior does not open a conversation a colleague has taken");

  // Someone who reads only what is theirs learns nothing of what a colleague did there.
  const own = await prepareVisit(pia, visit);
  assert.deepEqual(own.earlier, []);
  assert.equal(own.lead, null);
  assert.equal(own.conversation, null, "no support level, no conversation");
  assert.equal(own.said.about, "Three bedrooms, new roof in 2024.", "what the owner said belongs to the visit itself");

  // The conversation opens for the junior once it is theirs.
  await systemDb().supportTicket.update({ where: { id: ticket }, data: { assigneeId: nora.access.userId } });
  assert.equal((await prepareVisit(nora, visit, builtInPermissions("junior"))).conversation?.ticketId, ticket);

  // And a visit nobody may read is not prepared for them at all.
  await assert.rejects(
    () => prepareVisit(pia, before12),
    (error: { status?: number }) => error.status === 404,
  );
});
