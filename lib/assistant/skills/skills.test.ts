import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { handOver } from "@/lib/assistant/skills/hand-over";
import { getProperty, searchProperties } from "@/lib/assistant/skills/homes";
import { blockNumber, requestCallback, saveLead } from "@/lib/assistant/skills/people";
import type { Talk } from "@/lib/assistant/skills/talk";
import { bookViewing, listFreeTimes, MOST_VIEWINGS } from "@/lib/assistant/skills/viewings";
import { closeDb, workspaceDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { createTicket } from "@/lib/support/tickets";
import { readToday } from "@/lib/today/today";
import { makeHome, openAllWeek } from "@/tests/support/homes";
import { contextOf, makePerson, makeRole, stamp } from "@/tests/support/people";
import { supportWorld } from "@/tests/support/support";

let world: Awaited<ReturnType<typeof supportWorld>>;
let db: ReturnType<typeof workspaceDb>;
let agent = "";

before(async () => {
  world = await supportWorld("Skills");
  db = workspaceDb(world.workspaceId);
  await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "GB", currency: "USD" } });
  const boss = await contextOf(await world.member("Ada Boss", "admin"), world.workspaceId);
  const roleIds = [await makeRole(world.workspaceId, "Agent")];
  agent = await makePerson(world.workspaceId, "REGULAR", { name: "Sam Agent", supportLevel: "agent", roleIds });
  await openAllWeek(boss, agent);
});
after(async () => {
  await world.cleanup();
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

const NOW = new Date("2027-03-01T08:00:00Z");
async function talk(over: { propertyId?: string; name?: string; email?: string; phone?: string } = {}): Promise<Talk> {
  const visitorKey = `v:${stamp()}`;
  const ticket = await createTicket(world.tenant, {
    ...{ subject: "Hello", channel: "CHAT", visitorKey, propertyId: over.propertyId },
    ...{ requesterName: over.name, requesterEmail: over.email, requesterPhone: over.phone },
    firstMessage: { authorType: "VISITOR", body: "Hello" },
  });
  return { ...world.tenant, channel: "chat", ticketId: ticket.id, visitorKey, now: NOW };
}
const home = (name: string, over: Parameters<typeof makeHome>[2] = {}) =>
  makeHome(world.workspaceId, name, { assignedToId: agent, ...over });
const ticketOf = (one: Talk) => db.supportTicket.findUniqueOrThrow({ where: { id: one.ticketId } });

test("no skill returns a private fact of a home", async () => {
  const owner = await db.contact.create({
    data: {
      workspaceId: world.workspaceId,
      name: "Olga Private",
      emails: ["olga.private@example.com"],
      phones: ["+447700900111"],
    },
  });
  const secret = await home("99 Hidden Lane", {
    ...{ area: "Foz", postalCode: "ZZ9 9ZZ", latitude: 41.150001, longitude: -8.670002, hideAddress: true },
    ...{ ownerIds: [owner.id], tags: ["secret-tag"], custom: { minimumPrice: 271_828, alarm: "secret-code" } },
    description: "A calm flat on 99 Hidden Lane with a garden.",
    features: ["Garden", "Door on Hidden Lane"],
  });
  await db.note.create({
    data: { workspaceId: world.workspaceId, recordType: "property", recordId: secret.id, authorName: "Sam", text: "secret-note" },
  });
  await home("3 Draft Road", { area: "Foz", status: "DRAFT", publishedAt: null });
  const one = await talk({ propertyId: secret.id, name: "Ann", email: "ann.skills@example.com" });
  const start = "2027-03-03T10:00:00Z";
  const said = JSON.stringify([
    await getProperty(world.workspaceId, secret.id),
    await searchProperties(world.workspaceId, { places: ["Foz"] }),
    await searchProperties(world.workspaceId, { places: ["Hidden Lane"], features: ["secret-tag"] }),
    await searchProperties(world.workspaceId, { places: ["ZZ9 9ZZ"] }),
    await listFreeTimes(world.workspaceId, { propertyId: secret.id }, NOW),
    await saveLead(one, { wants: "BUY" }),
    await bookViewing(one, { propertyId: secret.id, start: start as never }),
    await requestCallback(one, { phone: "07700 900123" }, { consentText: "They agreed." }),
    await handOver(one, { reason: "offer_or_price", summary: "Wants to offer." }),
  ]);
  for (const word of [
    ...["Hidden", "ZZ9", "41.15", "8.67", "Olga", "olga", "900111", "secret", "271828", "minimum", "Draft"],
    ...[owner.id, "ownerIds", "assignedToId", agent, `"custom":{`, "publishedAt"],
  ])
    assert.ok(
      !said.includes(word),
      `${word} came out: ${said.slice(Math.max(0, said.indexOf(word) - 80), said.indexOf(word) + 40)}`,
    );
  assert.match(said, /Foz/);
  // Asking for the hidden street does not say that it exists there: the answer is "nothing exact".
  assert.equal((await searchProperties(world.workspaceId, { places: ["Hidden Lane"] })).exact, false);
});

test("a search answers with what fits, else with the closest homes and what differs", async () => {
  const rent = { purpose: "RENT" as const, area: "Bonfim", type: "apartment" };
  const near = await home("Rua A 1", { ...rent, price: 1_400, description: "Two minutes from the station." });
  const dear = await home("Rua B 2", { ...rent, price: 1_650, description: "Next to the station, with a lift." });
  const small = await home("Rua C 3", { ...rent, price: 900, bedrooms: 1, area: "Boavista" });
  const asked = { purpose: "RENT" as const, places: ["near the station"], priceMax: 1_500, bedroomsMin: 2 };

  const found = await searchProperties(world.workspaceId, asked);
  assert.deepEqual([found.exact, found.total, found.homes.map((entry) => entry.home.id)], [true, 1, [near.id]]);

  const more = await searchProperties(world.workspaceId, { ...asked, except: [near.id] });
  assert.equal(more.exact, false);
  assert.equal(more.homes[0].home.id, dear.id);
  assert.deepEqual(more.homes[0].differs, ["$150 over the highest price"]);
  const other = more.homes.find((entry) => entry.home.id === small.id);
  assert.deepEqual(other?.differs, ["1 bedroom fewer", "it is in Boavista"]);

  // What a model leaves open arrives as null.
  const open = await searchProperties(world.workspaceId, { purpose: "RENT", priceMin: null, priceMax: null, bedroomsMin: null });
  assert.equal(open.total, 3);
});

test("a viewing booked twice is one viewing, another time moves it, and a taken time offers others", async () => {
  const flat = await home("Rua D 4", { area: "Lapa" });
  const one = await talk({ propertyId: flat.id });
  const start = new Date("2027-03-02T10:00:00Z");
  assert.deepEqual(await bookViewing(one, { propertyId: flat.id, start }), { done: false, needs: ["name"] });
  assert.deepEqual(await bookViewing(one, { propertyId: flat.id, start, name: "Ben" }), { done: false, needs: ["contact"] });
  const given = { propertyId: flat.id, start, name: "Ben Hale", email: "ben.skills@example.com" };
  const [first, again] = await Promise.all([bookViewing(one, given), bookViewing(one, given)]);
  assert.ok(first.done && again.done);
  const events = () => db.event.findMany({ where: { propertyId: flat.id, status: "PLANNED" } });
  assert.equal((await events()).length, 1);
  assert.equal(await db.lead.count({ where: { email: given.email } }), 1);
  const ticket = await ticketOf(one);
  const [event] = await events();
  assert.deepEqual([event.agentIds, event.leadId, event.source], [[agent], ticket.leadId, "chatbot"]);
  assert.equal(await db.notification.count({ where: { userId: agent, recordType: "event", recordId: event.id } }), 1);
  const wants = async (id: string | null) => (await db.lead.findUniqueOrThrow({ where: { id: id! } })).wants;
  const purpose = (await db.property.findUniqueOrThrow({ where: { id: flat.id } })).purpose;
  assert.equal(await wants(ticket.leadId), purpose === "RENT" ? "RENT" : "BUY", "whoever views a home wants one");
  await db.lead.update({ where: { id: ticket.leadId! }, data: { wants: "SELL" } });

  const other = await talk({ name: "Cleo", phone: "07700 900456" });
  const taken = await bookViewing(other, { propertyId: flat.id, start });
  assert.ok(!taken.done && "reason" in taken && taken.reason === "taken" && taken.times.length > 0);

  const moved = await bookViewing(one, { ...given, start: new Date("2027-03-02T11:00:00Z") });
  assert.ok(moved.done && moved.moved);
  assert.deepEqual(
    (await events()).map((entry) => entry.startsAt.toISOString()),
    ["2027-03-02T11:00:00.000Z"],
  );

  // A time that was cancelled can be booked again in the same conversation.
  await db.event.update({ where: { id: event.id }, data: { status: "CANCELLED" } });
  const back = await bookViewing(one, { ...given, start: new Date("2027-03-02T11:00:00Z") });
  assert.ok(back.done && !back.moved);
  assert.equal((await events()).length, 1);
  assert.equal(await wants(ticket.leadId), "SELL", "what was said before is not guessed again");
});

test("times come from the agent's hours, within sixty days, and one conversation cannot fill the calendar", async () => {
  const homes = await Promise.all([1, 2, 3, 4].map((number) => home(`Rua E ${number}`, { area: "Miragaia" })));
  const free = await listFreeTimes(world.workspaceId, { propertyId: homes[0].id, from: "2027-03-08", days: 2 }, NOW);
  assert.ok(free.found);
  assert.deepEqual(free.times.length, 8);
  assert.equal(free.times[0].toISOString(), "2027-03-08T09:00:00.000Z");
  const far = { propertyId: homes[0].id, name: "Dan", email: "dan.skills@example.com", start: new Date("2028-01-04T10:00:00Z") };
  const one = await talk();
  const late = await bookViewing(one, far);
  assert.ok(!late.done && "reason" in late && late.reason === "taken");
  for (const [index, { id }] of homes.entries()) {
    const result = await bookViewing(one, { ...far, propertyId: id, start: new Date(`2027-03-1${index}T10:00:00Z`) });
    if (index < MOST_VIEWINGS) assert.ok(result.done);
    else assert.deepEqual(result, { done: false, reason: "too_many" });
  }
  const orphan = await home("Rua F 1", { assignedToId: null });
  assert.deepEqual(await listFreeTimes(world.workspaceId, { propertyId: orphan.id }, NOW), { found: false, reason: "no_agent" });
  assert.deepEqual(await bookViewing(one, { ...far, propertyId: "nope" }), { done: false, reason: "not_available" });
});

test("one conversation has one lead, what is known stays, and a lead an agent works with is not rewritten", async () => {
  const one = await talk({ name: "Eve", email: "eve.skills@example.com" });
  await saveLead(one, { wants: "BUY", budget: 400_000, areas: ["Foz"], timeline: "before summer" });
  await saveLead(one, { name: "Mallory", email: "mallory@example.com", phone: "07700 900321", budget: 450_000 });
  const leadId = (await ticketOf(one)).leadId!;
  const lead = await db.lead.findUniqueOrThrow({ where: { id: leadId } });
  assert.deepEqual(
    [lead.name, lead.email, lead.phone, lead.wants, Number(lead.budget), lead.areas, lead.timeline, lead.source],
    ["Eve", "eve.skills@example.com", "+447700900321", "BUY", 450_000, ["Foz"], "before summer", "Website chat"],
  );
  await db.lead.update({ where: { id: leadId }, data: { status: "QUALIFIED" } });
  await saveLead(one, { budget: 1 });
  assert.equal(Number((await db.lead.findUniqueOrThrow({ where: { id: leadId } })).budget), 450_000);
  assert.equal(await db.lead.count({ where: { email: "eve.skills@example.com" } }), 1);
  assert.deepEqual(await saveLead(await talk({ name: "Finn" }), { phone: "12" }), {
    ...{ done: false, needs: ["phone"], wrong: "phone" },
  });
});

test("the skills reach only the conversation the server names", async () => {
  const mine = await talk({ name: "Gil", email: "gil.skills@example.com" });
  const theirs = await talk({ name: "Hal", email: "hal.skills@example.com" });
  await assert.rejects(() => saveLead({ ...mine, ticketId: theirs.ticketId }, { wants: "BUY" }));
  await assert.rejects(() => blockNumber({ ...mine, ticketId: theirs.ticketId }, { phone: "07700 900500" }));
  assert.equal((await ticketOf(theirs)).leadId, null);
});

test('a requested call waits on Today with the wording, and "do not call me" ends it', async () => {
  const flat = await home("Rua G 7");
  const one = await talk({ propertyId: flat.id });
  assert.deepEqual(await requestCallback(one, { wanted: "after five" }, { consentText: "I agree" }), {
    done: false,
    needs: ["phone"],
  });
  const phone = "+447700900654";
  const ask = () =>
    requestCallback(one, { phone: "07700 900654", wanted: "after five", reason: "The garden" }, { consentText: "I agree" });
  assert.deepEqual(await Promise.all([ask(), ask()]), [
    { done: true, phone },
    { done: true, phone },
  ]);
  const requests = await db.callbackRequest.findMany({ where: { phone } });
  assert.deepEqual(
    requests.map((entry) => [entry.consentText, entry.wanted, entry.assignedToId, entry.ticketId, entry.propertyId]),
    [["I agree", "after five", agent, one.ticketId, flat.id]],
  );
  const consent = await db.consent.findFirstOrThrow({
    where: { recordType: "lead", recordId: requests[0].leadId!, channel: "CALL" },
  });
  assert.deepEqual([consent.allowed, consent.wording], [true, "I agree"]);
  const call = async () =>
    (await readToday(await contextOf(agent, world.workspaceId))).waiting.some((entry) => entry.taskId === requests[0].taskId);
  assert.equal(await call(), true);

  assert.deepEqual(await blockNumber(one), { done: true, phone });
  assert.equal(await call(), false);
  assert.ok((await db.callbackRequest.findFirstOrThrow({ where: { phone } })).cancelledAt);
  assert.deepEqual((await db.blockedAddress.findMany({ where: { value: phone } })).map((entry) => entry.channel).sort(), [
    "AI_CALL",
    "CALL",
  ]);
});

test("handing over gives the conversation to the home's agent with a summary", async () => {
  const flat = await home("Rua H 8");
  const open = async (hours: [number, number] | null) => {
    const days = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((day) => [day, hours]));
    const data = { businessHours: { timezone: "UTC", days } };
    const { workspaceId } = world;
    await db.supportWorkspaceSettings.upsert({ where: { workspaceId }, create: { workspaceId, ...data }, update: data });
  };
  await world.online(agent);
  await open(null);
  assert.deepEqual(await handOver(await talk({ propertyId: flat.id }), {}), { done: false, needs: ["email"] });
  const closed = await talk({ propertyId: flat.id });
  const later = await handOver(closed, { reason: "complaint", email: "ivy.skills@example.com" });
  assert.ok(later.done && later.handoff.mode === "email");
  const told = { userId: agent, ticketId: closed.ticketId, kind: "PROPERTY" as const };
  assert.equal(await db.supportNotificationState.count({ where: told }), 1);

  await open([0, 1440]);
  const one = await talk({ propertyId: flat.id, email: "ivy.skills@example.com" });
  const result = await handOver(one, { reason: "offer_or_price", summary: "Ivy wants to offer 280,000 for the flat." });
  assert.ok(result.done);
  const ticket = await db.supportTicket.findUniqueOrThrow({ where: { id: one.ticketId }, include: { messages: true } });
  assert.equal(ticket.assigneeId, agent);
  const note = ticket.messages.find((message) => message.authorType === "NOTE" && message.body.includes("280,000"));
  assert.ok(note);
});
