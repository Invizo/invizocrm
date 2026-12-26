import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { carryOut, openSkills, Sources } from "@/lib/assistant/tools";
import { createEvent, eventInput } from "@/lib/calendar/events";
import { closeDb, workspaceDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { answerConfirm } from "@/lib/support-bot/actions/confirm";
import { answerQuestion } from "@/lib/support-bot/answer";
import { markTestPassed, saveProfile, setEnabled } from "@/lib/support-bot/profile";
import { createTextSource } from "@/lib/support-bot/sources";
import { sendChatMessage } from "@/lib/support/chat";
import { createLimiter } from "@/lib/support/rate-limit";
import { NO_ANSWER } from "@/lib/support/widget-strings";
import { giveProvider, standIn, type Turn } from "@/tests/support/ai";
import { makeHome, openAllWeek } from "@/tests/support/homes";
import { contextOf, makePerson, makeRole, stamp } from "@/tests/support/people";
import { supportWorld } from "@/tests/support/support";

let world: Awaited<ReturnType<typeof supportWorld>>;
let db: ReturnType<typeof workspaceDb>;
let boss: Awaited<ReturnType<typeof contextOf>>;
let agent = "";
let day = "";
const homes = { rental: "", dear: "", sale: "" };

before(async () => {
  world = await supportWorld("Homes in chat");
  db = workspaceDb(world.workspaceId);
  await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "GB", currency: "GBP", timeZone: "UTC" } });
  boss = await contextOf(await world.member("Ada Boss", "admin"), world.workspaceId);
  const roleIds = [await makeRole(world.workspaceId, "Agent")];
  agent = await makePerson(world.workspaceId, "REGULAR", { name: "Sam Agent", supportLevel: "agent", roleIds });
  await openAllWeek(boss, agent);
  const flat = { assignedToId: agent, purpose: "RENT", currency: "GBP" } as const;
  homes.rental = (await makeHome(world.workspaceId, "3 Platform Row", { ...flat, area: "Station Quarter", price: 1_400 })).id;
  homes.dear = (await makeHome(world.workspaceId, "9 Signal Street", { ...flat, area: "Station Quarter", price: 1_900 })).id;
  homes.sale = (await makeHome(world.workspaceId, "1 Station House", { ...flat, area: "Station Quarter", purpose: "SALE" })).id;
  await createTextSource(world.tenant, {
    title: "Office",
    content: "## Opening times\n\nThe office opens at nine and closes at six.",
  });
  await giveProvider(world.workspaceId);
  await saveProfile(world.tenant, {
    ...{ name: "Helper", greeting: "Hello", tone: "friendly", topics: [], sensitiveTopics: ["complaint"], minConfidence: 0.6 },
    ...{ accentColor: null, answerMode: "ai_first" },
  });
  await markTestPassed(world.tenant);
  await setEnabled(world.tenant, true);
});
after(async () => {
  await world.cleanup();
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});
// Every test books on a day of its own, so they do not take each other's time.
let days = 2;
beforeEach(() => {
  day = new Date(Date.now() + ++days * 86_400_000).toISOString().slice(0, 10);
});

const at = () => ({ day, time: "10:00" });
const moment = () => `${day}T10:00:00.000Z`;
/** The numbers of the sources a tool answered with. */
const numbers = (told: string[]) => [...told.join("\n").matchAll(/^\[(\d+)\]/gm)].map(([, n]) => Number(n));
const using = (answer: string) => (told: string[]) => ({ answer, used_sources: numbers(told) });

/** One visitor in one conversation. */
function visitor() {
  const visitorKey = `v:${stamp()}`;
  let ticketId: string | undefined;
  const limiter = createLimiter({ limit: 100, windowMs: 60_000 });
  return {
    visitorKey,
    get ticketId() {
      return ticketId!;
    },
    async says(message: string, turn: Turn | null, over: { noActions?: boolean } = {}) {
      const model = standIn(...(turn ? [turn] : []));
      const sent = await sendChatMessage(
        world.tenant,
        visitorKey,
        { message, ticketId },
        { limiter, bot: { call: model, limiter, ...over } },
      );
      ticketId = sent.ticketId;
      return { bot: sent.bot, seen: model.seen.at(-1) };
    },
    presses: (runId: string, yes: boolean) => answerConfirm(world.tenant, visitorKey, { ticketId: ticketId!, runId, yes }),
    ticket: () => db.supportTicket.findUniqueOrThrow({ where: { id: ticketId! } }),
    lines: () => db.supportMessage.findMany({ where: { ticketId: ticketId! }, orderBy: { createdAt: "asc" } }),
    viewings: () => db.event.findMany({ where: { ticketId: ticketId!, status: "PLANNED" }, include: { links: true } }),
  };
}
type Reply = Awaited<ReturnType<ReturnType<typeof visitor>["says"]>>["bot"];
function answered(reply: Reply) {
  assert.equal(reply?.kind, "answer", JSON.stringify(reply));
  return reply as Extract<Reply, { kind: "answer" }>;
}
/** The last message holds what the server said, in the words of the act it is about. */
const actOf = (line?: { attachments: unknown }) => (line?.attachments as { act?: { kind: string; state: string } } | null)?.act;

test("a rental search shows the homes that fit as cards", async () => {
  const one = visitor();
  const wish = { purpose: "RENT", places: ["station"], bedroomsMin: 2, priceMax: 1500 };
  const { bot, seen } = await one.says("Two bedroom flat near the station under 1500 a month", {
    use: [["search_homes", wish]],
    say: using("This one is close to the station."),
  });
  const reply = answered(bot);
  assert.deepEqual(
    reply.homes?.map((home) => home.name),
    ["3 Platform Row"],
  );
  assert.equal(Number(reply.homes?.[0].price), 1400);
  assert.match(seen!.told[0], /£1,400 a month/);
  assert.doesNotMatch(seen!.told[0], /9 Signal Street|1 Station House/, "a dearer home and one for sale do not fit");
  assert.deepEqual((await one.lines()).at(-1)?.propertyIds, [homes.rental], "the card stays in the conversation");

  // The next question narrows the search down: the homes shown before are known by their ids.
  const next = await one.says("Does it have a garden?", {
    use: [["get_home", { home: homes.rental }]],
    say: { kind: "cannot", answer: "I do not have that information." },
  });
  assert.match(next.seen!.user, new RegExp(homes.rental));
  assert.equal((await one.ticket()).propertyId, homes.rental, "the team sees which home it is about");
});

test("nothing fits: the closest homes come with their difference, and no figure is made up", async () => {
  const one = visitor();
  const wish = { purpose: "RENT", places: ["station"], bedroomsMin: 2, priceMax: 1000 };
  const { bot, seen } = await one.says("A two bedroom flat near the station, at most 1000", {
    use: [["search_homes", wish]],
    say: (told) => ({ answer: "Nothing fits that. This one is 1,400 a month.", used_sources: numbers(told).slice(0, 1) }),
  });
  assert.match(seen!.told[0], /^Nothing fits everything/);
  assert.match(seen!.told[0], /differs from what they asked: .*(price|above|more)/i);
  assert.equal(answered(bot).homes?.[0].name, "3 Platform Row");

  const invented = await one.says("And what about the deposit?", {
    say: { answer: "The deposit is £2,350.", used_sources: [1] },
  });
  assert.equal(answered(invented.bot).text, NO_ANSWER, "a figure that stands in no source is not shown");
});

test("a viewing is booked only after the visitor confirms", async () => {
  const one = visitor();
  const free = await one.says("Can I see it this week?", {
    use: [["find_times", { home: homes.rental, from: day, days: 1 }]],
    say: using("Which time suits you?"),
  });
  const { times } = answered(free.bot);
  assert.equal(times?.propertyId, homes.rental);
  assert.ok(times!.times.length > 2);
  for (const time of times!.times) assert.match(time, new RegExp(`^${day}T(09|1[0-6]):`), "the agent is open from 9 to 17");

  const missing = await one.says("The first one please", {
    use: [["book_viewing", { home: homes.rental, ...at() }]],
    say: { kind: "chat", answer: "What is your name?", used_sources: [] },
  });
  assert.match(missing.seen!.told[0], /Still missing: their name/);

  const asked = await one.says("Ann Lee, ann.lee@example.com", {
    use: [["book_viewing", { home: homes.rental, ...at(), name: "Ann Lee", email: "ann.lee@example.com", confirmed: true }]],
    say: "It is booked!",
  });
  const question = answered(asked.bot);
  assert.ok(question.confirm, "a yes nobody asked for is no yes");
  assert.match(question.text, /3 Platform Row/);
  assert.match(question.text, /Ann Lee/);
  assert.doesNotMatch(question.text, /booked/i, "the sentence is the server's, not the model's");
  assert.equal((await one.viewings()).length, 0);

  assert.deepEqual(await one.presses(question.confirm!, true), { status: "done" });
  const [viewing, ...others] = await one.viewings();
  assert.equal(others.length, 0);
  assert.equal(viewing.startsAt.toISOString(), moment());
  assert.equal(viewing.source, "chatbot");
  assert.deepEqual(viewing.agentIds, [agent]);
  const ticket = await one.ticket();
  assert.ok(ticket.leadId);
  assert.equal(viewing.leadId, ticket.leadId, "the lead is linked to the viewing");
  assert.equal(await db.notification.count({ where: { userId: agent, recordId: viewing.id } }), 1, "the agent is told");
  const lines = await one.lines();
  assert.deepEqual(actOf(lines.at(-1)), {
    ...{ kind: "viewing", state: "booked", home: "3 Platform Row, Station Quarter, Porto" },
    ...{ start: moment(), timeZone: "UTC", email: "ann.lee@example.com" },
  });
  assert.equal(lines.at(-2)?.body, "Yes", "what they pressed is part of the conversation");

  assert.deepEqual(await one.presses(question.confirm!, true), { status: "gone" }, "a second press books nothing");
  assert.equal((await one.viewings()).length, 1);
});

test("a typed yes books, and so does agreeing in other words to the same time only", async () => {
  const wants = (over: object = {}) => ({
    ...{ home: homes.rental, ...at(), name: "Bo Finn", phone: "07700 900321" },
    ...over,
  });
  const typed = visitor();
  answered((await typed.says("Book it for me", { use: [["book_viewing", wants()]] })).bot);
  assert.deepEqual((await typed.says("Yes please.", null)).bot, { kind: "thread" }, "no model is asked what yes means");
  assert.equal((await typed.viewings()).length, 1);
  await db.event.updateMany({ where: { ticketId: typed.ticketId }, data: { status: "CANCELLED" } });

  const worded = visitor();
  await worded.says("Book it for me", { use: [["book_viewing", wants()]] });
  const later = await worded.says("Fine, but half an hour later", {
    use: [["book_viewing", wants({ time: "10:30", confirmed: true })]],
  });
  assert.ok(answered(later.bot).confirm, "another time is asked again");
  assert.equal((await worded.viewings()).length, 0);
  const done = await worded.says("Yes that half past slot is what I want", {
    use: [["book_viewing", wants({ time: "10:30", confirmed: true })]],
    say: "ignored",
  });
  assert.equal(actOf({ attachments: answered(done.bot) })?.state, "booked");
  assert.equal((await worded.viewings())[0].startsAt.toISOString(), `${day}T10:30:00.000Z`);

  const refusing = visitor();
  await refusing.says("Book it for me", { use: [["book_viewing", wants()]] });
  await refusing.says("no", null);
  assert.equal((await refusing.viewings()).length, 0);
});

test("a time that is gone when they confirm is not booked twice", async () => {
  const one = visitor();
  const { bot } = await one.says("Book it for me", {
    use: [["book_viewing", { home: homes.rental, ...at(), name: "Cy Moe", email: "cy.moe@example.com" }]],
  });
  await createEvent(
    boss,
    eventInput.parse({
      ...{ type: "MEETING", name: "Team meeting", startsAt: moment(), agentIds: [agent] },
      endsAt: new Date(Date.parse(moment()) + 1_800_000).toISOString(),
    }),
  );
  assert.deepEqual(await one.presses(answered(bot).confirm!, true), { status: "failed" });
  assert.equal((await one.viewings()).length, 0);
  const last = (await one.lines()).at(-1);
  assert.equal(actOf(last)?.state, "taken");
  const others = (last!.attachments as { times: { times: string[] } }).times.times;
  assert.ok(others.length && !others.includes(moment()), "other free times are offered");
});

test("a lead is saved with what they said, and a refusal is not asked again", async () => {
  const one = visitor();
  const first = await one.says("I want to rent near the station", {
    use: [["save_contact", { wants: "RENT", areas: ["Station Quarter"], name: "Di Noor" }]],
    say: { kind: "chat", answer: "How can we reach you?", used_sources: [] },
  });
  assert.match(first.seen!.told[0], /Still missing: an email address or a phone number/);
  assert.equal((await one.ticket()).leadId, null);
  await one.says("di.noor@example.com, by June", {
    use: [
      [
        "save_contact",
        {
          name: "Di Noor",
          email: "di.noor@example.com",
          wants: "RENT",
          budget: 1500,
          areas: ["Station Quarter"],
          timeline: "by June",
        },
      ],
    ],
  });
  const lead = await db.lead.findFirstOrThrow({ where: { email: "di.noor@example.com" } });
  assert.deepEqual(
    [lead.name, lead.wants, Number(lead.budget), lead.areas, lead.timeline, lead.source],
    [...["Di Noor", "RENT", 1500, ["Station Quarter"], "by June"], "Website chat"],
  );
  assert.equal((await one.ticket()).leadId, lead.id);

  const shy = visitor();
  await shy.says("I would rather not say who I am", {
    say: { kind: "chat", answer: "That is fine.", used_sources: [], declined_contact: true },
  });
  const next = await shy.says("Any flats near the station?", {
    use: [["search_homes", { places: ["station"], purpose: "RENT" }]],
    say: (told) => ({ ...using("These are.")(told), declined_contact: true }),
  });
  assert.match(next.seen!.user, /rather not leave contact details: do not ask for any/);
  assert.equal((await shy.lines()).filter((line) => line.authorType === "NOTE" && /prefers not/.test(line.body)).length, 1);
});

test("a callback is asked for once the number is confirmed", async () => {
  const one = visitor();
  const { bot } = await one.says("Can someone call me on 07700 900777 tomorrow morning?", {
    use: [["request_callback", { phone: "07700 900777", wanted: "tomorrow morning", reason: "a flat to rent" }]],
  });
  const reply = answered(bot);
  assert.match(reply.text, /\+44 ?7700 ?900777/);
  assert.equal(await db.callbackRequest.count({ where: { ticketId: one.ticketId } }), 0);
  await one.says("yes", null);
  const request = await db.callbackRequest.findFirstOrThrow({ where: { ticketId: one.ticketId } });
  assert.deepEqual([request.phone, request.wanted, request.consentText], ["+447700900777", "tomorrow morning", reply.text]);
});

test("an offer goes to a person with a summary and without a comment on the amount", async () => {
  const one = visitor();
  const { bot } = await one.says("Would the owner take 1200?", {
    use: [["pass_to_team", { reason: "offer_or_price", summary: "They offer 1,200 a month for 3 Platform Row." }]],
    say: "1,200 sounds fair, I think they will take it.",
  });
  assert.equal(bot?.kind, "handoff");
  assert.doesNotMatch((bot as { text: string }).text, /1,200|fair/);
  const lines = await one.lines();
  assert.ok(lines.some((line) => line.authorType === "NOTE" && /An offer or the price\.[\s\S]*1,200 a month/.test(line.body)));
  assert.ok(!lines.some((line) => line.authorType === "SYSTEM" && /fair/.test(line.body)));
});

test("an emailed link looks things up but books and saves nothing", async () => {
  const one = visitor();
  const { bot } = await one.says("Book it for me", {
    use: [["book_viewing", { home: homes.rental, ...at(), name: "Ed Ray", email: "ed.ray@example.com" }]],
  });
  assert.ok(answered(bot).confirm);
  const linked = await one.says(
    "yes",
    {
      use: [["book_viewing", { home: homes.rental, ...at(), confirmed: true }]],
      say: { kind: "chat", answer: "Hello.", used_sources: [] },
    },
    { noActions: true },
  );
  assert.deepEqual(linked.seen!.offered, ["search_homes", "get_home", "find_times", "pass_to_team"]);
  assert.deepEqual(linked.seen!.told, ["There is no such tool."]);
  assert.equal((await one.viewings()).length, 0);
});

test("a provider that fails half way leaves what was done and never shows an error", async () => {
  const one = visitor();
  const lost = await one.says("I am Flo Park, flo.park@example.com", {
    use: [["save_contact", { name: "Flo Park", email: "flo.park@example.com" }]],
    fail: true,
  });
  assert.deepEqual(lost.bot, { kind: "fallback" });
  assert.equal(await db.lead.count({ where: { email: "flo.park@example.com" } }), 1);
  const offered = await one.says("When can I see it?", {
    use: [["find_times", { home: homes.rental, from: day, days: 1 }]],
    fail: true,
  });
  assert.ok(answered(offered.bot).times?.times.length, "the times it found are still offered");
  assert.match(answered(offered.bot).text, /3 Platform Row/);
  const asked = await one.says("The first one", { use: [["book_viewing", { home: homes.rental, ...at() }]], fail: true });
  assert.ok(answered(asked.bot).confirm);
});

test("a test of the chatbot looks up real homes and changes nothing", async () => {
  const before = await Promise.all([db.lead.count(), db.event.count(), db.callbackRequest.count(), db.supportTicket.count()]);
  const model = standIn({
    use: [
      ["search_homes", { purpose: "RENT", places: ["station"], priceMax: 1500 }],
      ["save_contact", { name: "Gus Hall", email: "gus.hall@example.com" }],
      ["book_viewing", { home: homes.rental, ...at(), name: "Gus Hall", email: "gus.hall@example.com" }],
      ["request_callback", { phone: "07700 900888" }],
      ["pass_to_team", { reason: "asked", summary: "" }],
    ],
    say: using("This one fits."),
  });
  const result = await answerQuestion(
    world.tenant,
    { question: "A flat near the station", test: true, skills: (sources) => openSkills(world.tenant, sources, { talk: null }) },
    { call: model },
  );
  assert.equal(result.outcome, "ANSWERED");
  assert.ok(result.outcome === "ANSWERED" && result.sources.some((source) => source.heading.includes("3 Platform Row")));
  const after = await Promise.all([db.lead.count(), db.event.count(), db.callbackRequest.count(), db.supportTicket.count()]);
  assert.deepEqual(after, before);
});

test("the time and the home of a booking come from the question that was asked, not from later words", async () => {
  const one = visitor();
  const talk = { ...world.tenant, channel: "chat" as const, ticketId: "", visitorKey: one.visitorKey };
  await one.says("Hello", { say: { kind: "chat", answer: "Hello.", used_sources: [] } });
  talk.ticketId = one.ticketId;
  const skills = await openSkills(world.tenant, new Sources(), {
    talk,
    waiting: {
      ...{ id: `run-${stamp()}`, key: "book_viewing", consentText: "Shall I book it?" },
      values: { propertyId: homes.rental, start: moment(), name: "Hal Iris", email: "hal.iris@example.com" },
    },
  });
  await skills.tools.run("book_viewing", {
    ...{ home: homes.rental, ...at(), name: "Someone Else", email: "someone.else@example.com", confirmed: true },
  });
  assert.equal(skills.outcome.act?.kind, "viewing");
  assert.equal((await one.viewings()).length, 1);
  assert.equal(await db.lead.count({ where: { email: "someone.else@example.com" } }), 0);
  const again = await carryOut(
    talk,
    { key: "book_viewing", values: { propertyId: "missing", start: moment(), name: "Hal Iris" } },
    { consentText: "", requestKey: `run-${stamp()}` },
  );
  assert.equal(again.ok, false);
});
