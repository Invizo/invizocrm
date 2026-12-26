import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createEvent, eventInput } from "@/lib/calendar/events";
import { addDays, localTime, momentOf } from "@/lib/calendar/time";
import { closeDb, systemDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import * as pub from "@/lib/support/public-chat";
import type { Tenant } from "@/lib/support/tenant";
import { ensureWidget, saveWidget } from "@/lib/support/widget";
import { FLOW_ASK_CONTACT, FLOW_ASK_NAME, FLOW_NO_HOMES, FLOW_NO_TIMES } from "@/lib/support/widget-strings";
import { makeHome, openAllWeek } from "@/tests/support/homes";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";
import { makeWebsite } from "@/tests/support/support";
import { flowCounts } from "./counts";
import type { Definition, Step } from "./definition";
import * as store from "./store";

const say = (id: string, text: string): Step => ({ id, type: "message", text });
const end = (id = "over"): Step => ({ id, type: "end" });
const homes = (filter: object): Step => ({ id: "shown", type: "homes", text: "These may suit you.", ...filter });
const viewing: Step = { id: "view", type: "viewing", text: "When would you like to see it?" };
const starts = (...steps: Step[]): Definition => ({
  trigger: { type: "new" },
  steps: [
    {
      id: "pick",
      type: "buttons",
      text: "What brings you here?",
      options: [
        { id: "buy", label: "Buying", steps },
        { id: "other", label: "Something else", steps: [{ id: "who", type: "person" }] },
      ],
    },
  ],
});

let workspace = "";
let agent = "";
let boss: Awaited<ReturnType<typeof contextOf>>;
let harbour = "";
let quayside = "";
let t: Tenant;
let key = "";
let flow = "";

before(async () => {
  workspace = await makeWorkspace("Flow viewings", { country: "GB" });
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada Boss" }), workspace);
  agent = await makePerson(workspace, "REGULAR", { name: "Ann Agent", roleIds: [await makeRole(workspace, "Agent")] });
  await openAllWeek(boss, agent);
  const own = { assignedToId: agent };
  harbour = (await makeHome(workspace, "14 Harbour Street", own)).id;
  quayside = (await makeHome(workspace, "22 Quayside Walk", { ...own, bedrooms: 3 })).id;
  await makeHome(workspace, "9 Mill Lane", { ...own, price: 900_000 });
  await makeHome(workspace, "3 Station Road", { ...own, purpose: "RENT", price: 1_200 });
  await makeHome(workspace, "5 Hill Close", { ...own, status: "SOLD" });
});
beforeEach(async () => {
  // A website of its own for every test, so that one flow never starts in another test.
  t = await makeWebsite(workspace, "Harbour Homes");
  key = (await ensureWidget(t)).key;
  await saveWidget(t, {
    ...{ allowedDomains: ["homes.example.com"], prechatFields: [], autoMessages: {}, quickReplies: [] },
    ...{ autoCloseDays: null, botFirst: false, offlineMode: "bot" },
  });
  await systemDb().event.deleteMany({ where: { workspaceId: workspace } });
});
after(async () => {
  await removeWorkspaces(workspace);
  await Promise.all([closeQueue(), closeRateLimit(), closeDb()]);
});

const publish = async (definition: Definition, id?: string) => {
  flow = id ?? (await store.createFlow(t, "Welcome")).id;
  await store.saveFlow(t, flow, { draft: definition });
  await store.publishFlow(t, flow);
};
const code = (wanted: string) => (error: { code?: string }) => error.code === wanted;

/** One visitor of the website, who presses and writes. */
async function visitor(path = "/") {
  const origin = "https://homes.example.com";
  const ctx = await pub.authenticatePublic(key, (await pub.openSession(key, { origin })).token);
  const { opening } = await pub.publicOpening(ctx, path);
  let ticketId: string | null = null;
  const kept = <T extends { ticketId: string }>(result: T) => {
    ticketId = result.ticketId;
    return result;
  };
  return {
    opening,
    press: async (stepId: string, optionId: string, lang?: string) =>
      kept(
        await pub.publicChoose(ctx, {
          ...{ ticketId, flowId: opening?.flowId, versionId: opening?.versionId, stepId, optionId, path, lang },
        }),
      ),
    write: async (message: string) => kept(await pub.publicSend(ctx, { message, ticketId, path })),
    ticket: () =>
      systemDb().supportTicket.findUniqueOrThrow({
        where: { id: ticketId! },
        include: { flowRun: true, messages: { orderBy: { createdAt: "asc" } } },
      }),
  };
}
const last = (result: { messages?: { body: string }[] }) => result.messages?.at(-1)?.body;
/** A moment of the day after tomorrow, when every agent of these tests is free from nine to five. */
const dayAfterTomorrow = (minutes: number) =>
  momentOf(addDays(localTime(new Date(), "UTC").day, 2), minutes, "UTC").toISOString();

test("a flow shows the homes that fit, books a viewing after a yes and saves the lead, without an AI service", async () => {
  await publish(
    starts(
      homes({ purpose: "SALE", area: "Porto", bedrooms: 2, maxPrice: 400_000 }),
      viewing,
      say("bye", "See you there."),
      end(),
    ),
  );
  const ines = await visitor();
  assert.equal(ines.opening?.waiting?.kind, "buttons");
  const shown = await ines.press("pick", "buy");
  const cards = shown.messages.find((message) => message.homes)!;
  assert.equal(cards.body, "These may suit you.");
  assert.equal(cards.homes!.length, 2, "for sale, not too expensive and not sold");
  assert.equal(shown.flow?.stepId, "view");
  assert.deepEqual(
    shown.flow?.kind === "buttons" && shown.flow.options.map((option) => option.id).sort(),
    [harbour, quayside].sort(),
  );

  const offered = await ines.press("view", harbour);
  assert.equal(offered.flow?.kind, "times");
  assert.equal(offered.flow?.kind === "times" && offered.flow.timeZone, "UTC");
  await assert.rejects(() => ines.press("view", quayside), code("flow_changed"), "the home is chosen");
  await assert.rejects(() => ines.press("view", "yes"), code("flow_changed"), "nothing was asked yet");

  // Four in the morning is on no list; what is free is offered again.
  const early = await ines.press("view", dayAfterTomorrow(4 * 60));
  assert.equal(early.flow?.kind, "times");
  const start = dayAfterTomorrow(11 * 60);
  const named = await ines.press("view", start);
  assert.equal(last(named), FLOW_ASK_NAME);
  const aside = await ines.write("Is there parking nearby?");
  assert.deepEqual(aside.flow, { stepId: "view", kind: "ask", detail: "name" }, "a question leaves the step open");
  assert.equal(last(await ines.write("Ines Duarte")), FLOW_ASK_CONTACT);
  await assert.rejects(() => ines.write("rather not"), code("invalid_contact"));
  const asked = await ines.write("Ines@Example.com");
  assert.equal(asked.flow?.kind, "confirm");
  assert.match(last(asked)!, /Shall I book a viewing .*Ines Duarte.*ines@example\.com/);
  assert.equal(await systemDb().event.count({ where: { workspaceId: workspace } }), 0, "nothing is booked before the yes");

  const booked = await ines.press("view", "yes");
  assert.equal(booked.flow, null);
  assert.equal(last(booked), "See you there.");
  const ticket = await ines.ticket();
  const event = await systemDb().event.findFirstOrThrow({ where: { workspaceId: workspace } });
  assert.deepEqual(
    [event.type, event.source, event.propertyId, event.agentIds, event.startsAt.toISOString(), event.ticketId, event.leadId],
    ["VIEWING", "chatbot", harbour, [agent], start, ticket.id, ticket.leadId],
  );
  const lead = await systemDb().lead.findUniqueOrThrow({ where: { id: ticket.leadId! } });
  assert.deepEqual([lead.name, lead.email, lead.source], ["Ines Duarte", "ines@example.com", "Website chat"]);
  assert.equal(ticket.propertyId, harbour, "the team sees which home it is about");
  assert.equal(ticket.flowRun?.status, "FINISHED");
  const counts = (await flowCounts(t, 7))[flow];
  assert.deepEqual([counts.finished, counts.leads, counts.viewings], [1, 1, 1]);
  await assert.rejects(() => ines.press("view", "yes"), code("flow_changed"), "a second yes books nothing");
  assert.equal(await systemDb().event.count({ where: { workspaceId: workspace } }), 1);
});

test("a published change does not affect a running conversation, up to and including its viewing", async () => {
  const filter = { purpose: "SALE", bedrooms: 3 };
  await publish(starts(homes(filter), viewing, say("bye", "First version."), end()));
  const inside = await visitor();
  const fresh = await visitor();
  const waiting = await inside.press("pick", "buy");
  assert.equal(waiting.flow?.kind, "times", "one home: nothing to choose");

  await publish(starts(homes({ purpose: "RENT" }), say("bye", "Second version."), end()), flow);
  await assert.rejects(() => fresh.press("pick", "buy"), code("flow_changed"), "whoever has only looked starts on the new one");
  const start = dayAfterTomorrow(14 * 60);
  await inside.press("view", start);
  await inside.write("Omar Haddad");
  const asked = await inside.write("020 7946 0018");
  assert.equal(asked.flow?.kind, "confirm");
  const booked = await inside.write("yes please");
  assert.equal(last(booked), "First version.");
  const event = await systemDb().event.findFirstOrThrow({ where: { workspaceId: workspace } });
  assert.deepEqual([event.propertyId, event.startsAt.toISOString()], [quayside, start]);
  assert.equal((await inside.ticket()).requesterPhone, "+442079460018");

  const next = await visitor();
  const said = await next.press("pick", "buy");
  assert.deepEqual(
    said.messages.map((message) => message.body),
    ["What brings you here?", "Buying", "These may suit you.", "Second version."],
  );
  const versions = await systemDb().supportFlowRun.findMany({
    where: { flowId: flow },
    orderBy: { startedAt: "asc" },
    select: { version: { select: { number: true } }, status: true },
  });
  assert.deepEqual(versions, [
    { version: { number: 1 }, status: "FINISHED" },
    { version: { number: 2 }, status: "FINISHED" },
  ]);
});

test("a time that went, a no, and nothing to show each lead somewhere", async () => {
  await publish(starts(homes({ bedrooms: 3, purpose: "SALE" }), viewing, end()));
  const start = dayAfterTomorrow(10 * 60);
  const bo = await visitor();
  await bo.press("pick", "buy");
  const [startsAt, endsAt] = [start, dayAfterTomorrow(11 * 60)];
  await createEvent(boss, eventInput.parse({ type: "MEETING", name: "Office", startsAt, endsAt, agentIds: [agent] }));
  const gone = await bo.press("view", start);
  assert.equal(gone.flow?.kind, "times");
  assert.ok(gone.flow?.kind === "times" && !gone.flow.times.includes(start), "the taken time is not offered again");
  const later = dayAfterTomorrow(12 * 60);
  await bo.press("view", later);
  await bo.write("Bo Lind");
  await bo.write("bo@example.com");
  const no = await bo.press("view", "no");
  assert.equal(no.flow?.kind, "times", "a no keeps the choice open");
  assert.equal(await systemDb().event.count({ where: { type: "VIEWING", workspaceId: workspace } }), 0);
  // The name and address are known now, so a new time leads straight to the question.
  assert.equal((await bo.press("view", later)).flow?.kind, "confirm");

  await publish(starts(homes({ area: "Lisbon" }), viewing, end()), flow);
  const cy = await visitor();
  const nothing = await cy.press("pick", "buy");
  assert.deepEqual(
    nothing.messages.slice(-2).map((message) => message.body),
    [FLOW_NO_HOMES, FLOW_NO_TIMES],
  );
  assert.equal((await cy.ticket()).flowRun?.status, "HANDED", "a person takes over rather than a dead end");
});

test("the valuation page starts its own flow, whose answers make a lead", async () => {
  const definition: Definition = {
    trigger: { type: "pages", values: ["/valuation"] },
    steps: [
      { id: "where", type: "ask", text: "What is the address?", detail: "answer" },
      { id: "name", type: "ask", text: "What is your name?", detail: "name" },
      { id: "phone", type: "ask", text: "What is your phone number?", detail: "phone" },
      { id: "hand", type: "person", tag: "valuation" },
    ],
  };
  await publish(definition);
  assert.equal((await visitor("/")).opening, null);
  const dee = await visitor("/valuation");
  assert.equal(dee.opening?.says[0].text, "What is the address?");
  assert.equal((await dee.write("8 Church Lane, York")).flow?.stepId, "name");
  assert.equal((await dee.write("Dee Moor")).flow?.stepId, "phone");
  await assert.rejects(() => dee.write("12"), code("invalid_phone"));
  await dee.write("020 7946 0123");
  const ticket = await dee.ticket();
  assert.equal(ticket.flowRun?.status, "HANDED");
  assert.ok(ticket.tags.includes("valuation"));
  const lead = await systemDb().lead.findUniqueOrThrow({ where: { id: ticket.leadId! } });
  assert.deepEqual([lead.name, lead.phone], ["Dee Moor", "+442079460123"]);
  assert.match(lead.message ?? "", /What is the address\? 8 Church Lane, York/);

  // Left at the phone number: counted there, and no lead without a way to reach them.
  const eli = await visitor("/valuation");
  await eli.write("1 High Street");
  await eli.write("Eli North");
  const left = await eli.ticket();
  assert.equal(left.leadId, null);
  const counts = (await flowCounts(t, 7, new Date(Date.now() + 2 * 86_400_000)))[flow];
  assert.deepEqual([counts.handed, counts.leads, counts.left, counts.stops], [1, 1, 1, { phone: 1 }]);
});

test("asking for a person works at every step, by button and in words", async () => {
  await publish(starts(homes({ bedrooms: 3 }), viewing, end()));
  const handed = async (words: string, ...before: ((who: Awaited<ReturnType<typeof visitor>>) => Promise<unknown>)[]) => {
    const who = await visitor();
    for (const step of before) await step(who);
    const result = words === "person:ask" ? await who.press(before.length ? "view" : "pick", words) : await who.write(words);
    assert.equal(result.flow, null);
    const { flowRun, requesterName } = await who.ticket();
    assert.deepEqual([flowRun?.status, requesterName], ["HANDED", null], `${words} after ${before.length} steps`);
  };
  const buy = (who: Awaited<ReturnType<typeof visitor>>) => who.press("pick", "buy");
  const time = (who: Awaited<ReturnType<typeof visitor>>) => who.press("view", dayAfterTomorrow(15 * 60));
  for (const steps of [[], [buy], [buy, time]])
    for (const words of ["person:ask", "Can I talk to a real person", "Mit einer Person sprechen"]) await handed(words, ...steps);
});
