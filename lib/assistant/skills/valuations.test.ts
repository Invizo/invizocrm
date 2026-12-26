import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import type { Talk } from "@/lib/assistant/skills/talk";
import {
  bookValuation,
  cancelValuation,
  listValuationTimes,
  MOST_VALUATIONS,
  moveValuation,
  ownValuation,
  saveValuationWish,
} from "@/lib/assistant/skills/valuations";
import { carryOut, openSkills, Sources } from "@/lib/assistant/tools";
import { cancelAppointment, moveAppointment, readAppointment } from "@/lib/calendar/appointment";
import { createEvent } from "@/lib/calendar/events";
import { mailEvent } from "@/lib/calendar/mail";
import { saveSchedule } from "@/lib/calendar/schedule";
import { saveValuers } from "@/lib/calendar/valuers";
import { closeDb, workspaceDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { listNotifications } from "@/lib/records/notifications";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { createTicket } from "@/lib/support/tickets";
import { lastMailTo } from "@/tests/support/mail";
import { contextOf, makePerson, makeRole, stamp } from "@/tests/support/people";
import { supportWorld } from "@/tests/support/support";

let world: Awaited<ReturnType<typeof supportWorld>>;
let db: ReturnType<typeof workspaceDb>;
let boss: CrmContext;
let ann = "";
let bob = "";

// A Monday morning some weeks ahead, so the reminders and the mails of a real run see a visit that is still to come.
const NOW = (() => {
  const day = new Date(Date.now() + 21 * 86_400_000);
  day.setUTCDate(day.getUTCDate() + ((8 - day.getUTCDay()) % 7));
  day.setUTCHours(6, 0, 0, 0);
  return day;
})();
const at = (days: number, hour: number, minute = 0) =>
  new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate() + days, hour, minute));
const HOME = { street: "12 Rua das Flores", place: "4050-262 Ribeira, Porto" };

/** Nine to five every day, visits of an hour with half an hour to travel on each side. */
const open = (userId: string) =>
  saveSchedule(boss, userId, {
    timeZone: "UTC",
    hours: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((day) => [day, [["09:00", "17:00"]]])) as never,
    ...{ bufferMinutes: 30, viewingMinutes: 30, valuationMinutes: 60, noticeMinutes: 0 },
  });

before(async () => {
  world = await supportWorld("Valuations");
  db = workspaceDb(world.workspaceId);
  await db.workspace.update({ where: { id: world.workspaceId }, data: { country: "PT", currency: "EUR", timeZone: "UTC" } });
  boss = await contextOf(await world.member("Ada Boss", "admin"), world.workspaceId);
  const roleIds = [await makeRole(world.workspaceId, "Agent")];
  ann = await makePerson(world.workspaceId, "REGULAR", { name: "Ann Valuer", roleIds });
  bob = await makePerson(world.workspaceId, "REGULAR", { name: "Bob Valuer", roleIds });
  for (const person of [ann, bob]) await open(person);
});
beforeEach(async () => {
  await db.event.deleteMany();
  await db.notification.deleteMany();
  await saveValuers(boss, {
    valuers: [
      { userId: ann, areas: ["Ribeira"], types: [] },
      { userId: bob, areas: ["ribeira", "4400"], types: [] },
    ],
  });
});
after(async () => {
  await world.cleanup();
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

async function talk(over: { name?: string; email?: string; phone?: string } = {}): Promise<Talk> {
  const visitorKey = `v:${stamp()}`;
  const ticket = await createTicket(world.tenant, {
    ...{ subject: "Hello", channel: "CHAT", visitorKey },
    ...{ requesterName: over.name, requesterEmail: over.email, requesterPhone: over.phone },
    firstMessage: { authorType: "VISITOR", body: "Hello" },
  });
  return { ...world.tenant, channel: "chat", ticketId: ticket.id, visitorKey, now: NOW };
}
const mail = () => `owner-${stamp()}@example.com`;
const visits = () => db.event.findMany({ where: { type: "VALUATION" }, orderBy: { createdAt: "asc" } });

test("the free times of everyone who values homes at the address are offered, with time to travel around a visit", async () => {
  // Ann is at a meeting from 10:00 to 11:00; Bob is free.
  await createEvent(await contextOf(ann, world.workspaceId), {
    ...{ type: "MEETING", name: "Team", startsAt: at(1, 10), endsAt: at(1, 11), force: true },
  });
  const both = await listValuationTimes(world.workspaceId, HOME, { from: at(1, 0).toISOString().slice(0, 10), days: 1 }, NOW);
  assert.ok(both.found);
  // Bob can start at any half hour, so the whole day is on offer although Ann is busy.
  await saveValuers(boss, { valuers: [{ userId: ann, areas: ["Ribeira"], types: [] }] });
  const hers = await listValuationTimes(world.workspaceId, HOME, { from: at(1, 0).toISOString().slice(0, 10), days: 14 }, NOW);
  assert.ok(hers.found);
  const taken = hers.times.filter((time) => +time > +at(1, 8) && +time < +at(1, 11, 30));
  assert.deepEqual(taken, [], "an hour's visit with half an hour before and after does not fit around her meeting");

  const full = await bookValuation(await talk({ name: "Olga Owner", email: mail() }), { ...HOME, start: at(1, 10) });
  assert.deepEqual([full.done, "reason" in full && full.reason], [false, "taken"], "she is the only one, and she is busy");
});

test("a confirmed valuation stands in the diary of the valuer with a seller lead, and the owner gets the confirmation", async () => {
  const email = mail();
  const one = await talk();
  const start = at(3, 10);
  const booked = await bookValuation(one, {
    ...{
      ...HOME,
      type: "apartment",
      reason: "sell",
      about: "Third floor, two bedrooms, new kitchen.",
      timeline: "Before the summer",
    },
    ...{ name: "Olga Owner", email, start },
  });
  assert.ok(booked.done);
  assert.deepEqual(
    [booked.address, +booked.start, booked.name, booked.email, booked.moved],
    ["12 Rua das Flores, 4050-262 Ribeira, Porto", +start, "Olga Owner", email, false],
  );
  const [visit] = await visits();
  assert.deepEqual(
    [visit.type, visit.status, visit.source, visit.place, visit.ticketId, visit.agentIds.length],
    ["VALUATION", "PLANNED", "chatbot", "12 Rua das Flores, 4050-262 Ribeira, Porto", one.ticketId, 1],
  );
  assert.equal(+visit.endsAt - +visit.startsAt, 3_600_000, "as long as a valuation visit, not as a viewing");
  assert.deepEqual(visit.visit, {
    ...{ ...HOME, type: "apartment", reason: "sell", about: "Third floor, two bedrooms, new kitchen." },
    timeline: "Before the summer",
  });
  const lead = await db.lead.findUniqueOrThrow({ where: { id: visit.leadId! } });
  assert.deepEqual([lead.name, lead.email, lead.wants, lead.timeline], ["Olga Owner", email, "SELL", "Before the summer"]);
  assert.match(lead.message ?? "", /Asks for a valuation of 12 Rua das Flores/);

  // The valuer is told in the app, and the owner by email with a link to change it.
  const told = await listNotifications(await contextOf(visit.agentIds[0], world.workspaceId));
  assert.deepEqual(
    told.items.map(({ kind }) => kind),
    ["event_booked"],
  );
  assert.equal(
    await mailEvent({ workspaceId: world.workspaceId, eventId: visit.id, guest: `lead:${lead.id}`, kind: "booked" }),
    true,
  );
  const sent = await lastMailTo(email);
  assert.match(sent.subject, /^Valuation is booked/);
  assert.match(sent.text, /Where: 12 Rua das Flores, 4050-262 Ribeira, Porto\./);
  assert.match(sent.text, /appointment\?token=/);

  // Someone who wants to let is a landlord lead.
  const other = await bookValuation(await talk(), {
    ...{
      street: "3 Rua Nova",
      place: "Ribeira",
      reason: "let",
      name: "Lars Landlord",
      phone: "+351 912 345 678",
      start: at(4, 10),
    },
  });
  assert.ok(other.done);
  const second = (await visits())[1];
  assert.equal((await db.lead.findUniqueOrThrow({ where: { id: second.leadId! } })).wants, "LET");
  assert.notEqual(second.agentIds[0], visit.agentIds[0], "the next valuation goes to the other person");

  // Whoever goes there reads the lead: nobody's lead becomes theirs, a colleague's lead stays and they read along.
  assert.deepEqual([lead.assignedToId, lead.collaboratorIds], [visit.agentIds[0], []]);
  const third = await talk();
  await bookValuation(third, { ...HOME, street: "5 Rua Nova", name: "Petra Prior", email: mail(), start: at(20, 4) });
  const { leadId } = await db.supportTicket.findUniqueOrThrow({ where: { id: third.ticketId } });
  const colleague = visit.agentIds[0] === ann ? bob : ann;
  await db.lead.update({ where: { id: leadId! }, data: { assignedToId: colleague } });
  assert.ok((await bookValuation(third, { ...HOME, street: "5 Rua Nova", name: "Petra Prior", start: at(5, 10) })).done);
  const kept = await db.lead.findUniqueOrThrow({ where: { id: leadId! } });
  const goes = (await visits()).find((event) => event.leadId === leadId)!.agentIds[0];
  assert.equal(kept.assignedToId, colleague);
  assert.deepEqual(kept.collaboratorIds, goes === colleague ? [] : [goes]);
});

test("new valuations are shared evenly, and a time that one of them cannot do goes to the other", async () => {
  const got: string[] = [];
  for (let day = 2; day < 8; day += 1) {
    const booked = await bookValuation(await talk(), {
      ...HOME,
      street: `${day} Rua Nova`,
      name: "Owner",
      email: mail(),
      start: at(day, 14),
    });
    assert.ok(booked.done);
    got.push((await visits()).at(-1)!.agentIds[0]);
  }
  assert.deepEqual([got.filter((id) => id === ann).length, got.filter((id) => id === bob).length], [3, 3]);

  // It is Ann's turn again, but she is busy then.
  await createEvent(await contextOf(ann, world.workspaceId), {
    ...{ type: "MEETING", name: "Team", startsAt: at(9, 9), endsAt: at(9, 17), force: true },
  });
  const booked = await bookValuation(await talk(), {
    ...HOME,
    street: "40 Rua Nova",
    name: "Owner",
    email: mail(),
    start: at(9, 11),
  });
  assert.ok(booked.done);
  assert.equal((await visits()).at(-1)!.agentIds[0], bob);
});

test("when the time was taken meanwhile nothing is booked and other times are offered", async () => {
  const start = at(2, 10);
  // Two owners choose the same time while two people could come: both get it. The third finds it gone.
  const [first, second] = await Promise.all([
    bookValuation(await talk(), { ...HOME, street: "1 Rua A", name: "First", email: mail(), start }),
    bookValuation(await talk(), { ...HOME, street: "2 Rua B", name: "Second", email: mail(), start }),
  ]);
  assert.deepEqual([first.done, second.done], [true, true]);
  assert.deepEqual(
    (await visits()).map((visit) => visit.agentIds[0]).sort(),
    [ann, bob].sort(),
    "one each, never both in one diary",
  );

  const third = await talk();
  const late = await bookValuation(third, { ...HOME, street: "3 Rua C", name: "Third", email: mail(), start });
  assert.ok(!late.done && "reason" in late && late.reason === "taken");
  assert.equal((await visits()).length, 2);
  assert.ok(late.times.length > 0);
  assert.ok(
    late.times.every((time) => +time >= +at(2, 11, 30) || +time <= +at(2, 8, 30)),
    "with time to travel around the visits",
  );
  // The lead is kept, so the team sees who asked.
  assert.equal(await db.lead.count({ where: { name: "Third" } }), 1);
});

test("one conversation has one coming valuation per address: the same time again changes nothing, another time moves it", async () => {
  const one = await talk({ name: "Olga Owner", email: mail() });
  const first = await bookValuation(one, { ...HOME, start: at(2, 10) });
  const again = await bookValuation(one, { ...HOME, street: "12 rua das flores", start: at(2, 10) });
  assert.ok(first.done && again.done && !again.moved);
  assert.equal((await visits()).length, 1);
  const moved = await bookValuation(one, { ...HOME, start: at(3, 15) });
  assert.ok(moved.done && moved.moved);
  const [visit] = await visits();
  assert.equal(+visit.startsAt, +at(3, 15));
  assert.equal((await visits()).length, 1);

  for (let home = 1; home < MOST_VALUATIONS; home += 1)
    assert.ok((await bookValuation(one, { street: `${home} Rua Nova`, place: "Ribeira", start: at(4, 9 + home * 2) })).done);
  const more = await bookValuation(one, { street: "99 Rua Nova", place: "Ribeira", start: at(5, 10) });
  assert.deepEqual([more.done, "reason" in more && more.reason], [false, "too_many"]);
});

test("for an address outside every area no time is offered, the wish is saved as a lead and a person is told", async () => {
  const far = { street: "5 Rua do Sol", place: "1100-001 Lisboa", reason: "sell" as const, about: "A house with a garden." };
  assert.deepEqual(await listValuationTimes(world.workspaceId, far, {}, NOW), { found: false, reason: "outside" });

  const one = await talk();
  assert.deepEqual(await saveValuationWish(one, far), { done: false, needs: ["name"] }, "nothing is saved without a name");
  assert.equal(await db.lead.count(), await db.lead.count({ where: { NOT: { name: "Sofia Seller" } } }));
  const email = mail();
  assert.deepEqual(await saveValuationWish(one, { ...far, name: "Sofia Seller", email }), { done: true, reason: "outside" });
  const lead = await db.lead.findFirstOrThrow({ where: { email } });
  assert.deepEqual([lead.name, lead.wants, lead.source], ["Sofia Seller", "SELL", "Website chat"]);
  assert.match(
    lead.message ?? "",
    /Asks for a valuation of 5 Rua do Sol, 1100-001 Lisboa\.\nWants to sell\.\nA house with a garden\./,
  );
  const note = await db.note.findFirstOrThrow({ where: { recordType: "lead", recordId: lead.id } });
  assert.match(note.text, /No visit was booked\. The address is outside every area/);
  assert.equal((await visits()).length, 0);
  // Nobody has the lead, so everyone who values homes is told.
  for (const person of [ann, bob]) {
    const told = await listNotifications(await contextOf(person, world.workspaceId));
    assert.deepEqual(
      told.items.map(({ kind, recordLabel }) => [kind, recordLabel]),
      [["valuation_wish", "Sofia Seller"]],
    );
  }

  // Booking by another way ends the same: no visit, the wish and a notice.
  const booked = await bookValuation(await talk(), { ...far, name: "Pedro Late", email: mail(), start: at(2, 10) });
  assert.deepEqual([booked.done, "reason" in booked && booked.reason], [false, "outside"]);
  assert.equal((await visits()).length, 0);
  assert.equal(await db.lead.count({ where: { name: "Pedro Late" } }), 1);
  // An address that can be booked is not turned into a wish.
  assert.deepEqual(await saveValuationWish(await talk(), { ...HOME, name: "Near", email: mail() }), {
    done: false,
    reason: "bookable",
  });
});

// ------------------------------------------------------------------------------------------------ Through the tools

const skills = (one: Talk | null, waiting: Parameters<typeof openSkills>[2]["waiting"] = null) =>
  openSkills(world.tenant, new Sources(), { talk: one, waiting, now: NOW });
const day = (days: number) => at(days, 0).toISOString().slice(0, 10);

test("the assistant offers times as buttons and books nothing without the yes", async () => {
  const one = await talk();
  const first = await skills(one);
  assert.deepEqual(
    first.tools.list.map(({ name }) => name).filter((name) => name.includes("valuation")),
    ["find_valuation_times", "book_valuation", "change_valuation"],
  );
  const offered = await first.tools.run("find_valuation_times", { ...HOME, from: day(2), days: 2 });
  assert.match(offered, /^\[1\] Free times for a valuation visit at 12 Rua das Flores, 4050-262 Ribeira, Porto/);
  assert.equal(first.outcome.times?.visit, "valuation");
  assert.ok(first.outcome.times!.times.includes(at(2, 9).toISOString()), "a few times a day, the first one in the morning");

  // A day and a time, but nobody knows who is asking.
  const second = await skills(one);
  assert.match(await second.tools.run("book_valuation", { ...HOME, day: day(2), time: "10:00" }), /Still missing: their name/);
  assert.equal(second.outcome.ask, undefined);

  const email = mail();
  const third = await skills(one);
  const said = await third.tools.run("book_valuation", {
    ...{ ...HOME, reason: "sell", day: day(2), time: "10:00", name: "Olga Owner", email },
  });
  assert.match(said, /The system now asks the owner to confirm the address, the time and their details/);
  const { ask } = third.outcome;
  assert.equal(ask?.key, "book_valuation");
  assert.deepEqual(ask?.act, {
    ...{ kind: "valuation", state: "ask", address: "12 Rua das Flores, 4050-262 Ribeira, Porto" },
    ...{ start: at(2, 10).toISOString(), timeZone: "UTC", name: "Olga Owner", contact: email },
  });
  assert.equal((await visits()).length, 0, "the question alone books nothing");
  assert.equal(await db.lead.count({ where: { email } }), 0, "and saves nobody");

  // The yes carries out exactly what was asked.
  const done = await carryOut(one, ask!, { consentText: "Shall I book it?", requestKey: "run-1" });
  assert.equal(done.ok, true);
  assert.deepEqual(done.act, {
    ...{ kind: "valuation", state: "booked", address: "12 Rua das Flores, 4050-262 Ribeira, Porto" },
    ...{ start: at(2, 10).toISOString(), timeZone: "UTC", email },
  });
  assert.equal((await visits()).length, 1);

  // Someone took the time between the question and the yes.
  const [late, later] = [await talk(), await talk()];
  for (const other of [late, later])
    await carryOut(
      other,
      {
        key: "book_valuation",
        values: { ...HOME, street: `${stamp()} Rua X`, start: at(2, 10).toISOString(), name: "N", email: mail() },
      },
      { consentText: "", requestKey: "" },
    );
  const gone = await carryOut(
    await talk(),
    {
      key: "book_valuation",
      values: { ...HOME, street: "8 Rua Y", start: at(2, 10).toISOString(), name: "Too Late", email: mail() },
    },
    { consentText: "", requestKey: "" },
  );
  assert.deepEqual([gone.ok, gone.act], [false, { kind: "valuation", state: "taken", others: true }]);
  assert.equal(gone.times?.visit, "valuation");
  assert.equal((await visits()).length, 2, "two people, two visits at that time, and no third");
});

test("the assistant saves the wish for an address outside every area and says so in the system's words", async () => {
  const one = await talk();
  const first = await skills(one);
  assert.match(await first.tools.run("find_valuation_times", { street: "5 Rua do Sol", place: "Lisboa" }), /outside the areas/);
  assert.equal(first.outcome.times, undefined);
  assert.match(await first.tools.run("book_valuation", { street: "5 Rua do Sol", place: "Lisboa" }), /Still missing: their name/);
  const email = mail();
  const second = await skills(one);
  const said = await second.tools.run("book_valuation", { street: "5 Rua do Sol", place: "Lisboa", name: "Sofia Seller", email });
  assert.match(said, /No visit was booked\. Their wish is saved and a colleague was told/);
  assert.deepEqual(second.outcome.act, { kind: "valuation", state: "outside" });
  assert.equal(await db.lead.count({ where: { email } }), 1);
  assert.equal((await visits()).length, 0);
});

test("without anyone who values homes the assistant has no valuation tools, and a test of the chatbot books nothing", async () => {
  const tried = await skills(null);
  const said = await tried.tools.run("book_valuation", { ...HOME, day: day(2), time: "10:00", name: "T", email: mail() });
  assert.match(said, /This is a test of the chatbot/);
  assert.equal((await visits()).length, 0);

  await saveValuers(boss, { valuers: [] });
  const none = await skills(await talk());
  assert.deepEqual(
    none.tools.list.map(({ name }) => name).filter((name) => name.includes("valuation")),
    [],
  );
  assert.equal(await none.tools.run("find_valuation_times", HOME), "There is no such tool.");
});

// ------------------------------------------------------------------------------------------------ Moving and cancelling

async function bookedFor(email: string, start = at(3, 10)) {
  const one = await talk();
  const booked = await bookValuation(one, { ...HOME, name: "Olga Owner", email, phone: "+351 912 000 111", start });
  assert.ok(booked.done);
  return { one, visit: (await visits()).at(-1)! };
}

test("a valuation is moved and cancelled through the link in the confirmation", async () => {
  const email = mail();
  const { visit } = await bookedFor(email);
  await mailEvent({ workspaceId: world.workspaceId, eventId: visit.id, guest: `lead:${visit.leadId}`, kind: "booked" });
  const token = /appointment\?token=([\w-]+)/.exec((await lastMailTo(email)).text)![1];
  const shown = await readAppointment(token);
  assert.deepEqual([shown.name, shown.place], ["Valuation, 12 Rua das Flores, 4050-262 Ribeira, Porto", visit.place]);
  assert.ok(shown.times.length > 0);
  await moveAppointment(token, new Date(shown.times[0]));
  const moved = await db.event.findUniqueOrThrow({ where: { id: visit.id } });
  assert.equal(moved.startsAt.toISOString(), shown.times[0]);
  assert.equal(+moved.endsAt - +moved.startsAt, 3_600_000, "it keeps its length");
  assert.deepEqual(moved.agentIds, visit.agentIds);
  await cancelAppointment(token);
  assert.equal((await db.event.findUniqueOrThrow({ where: { id: visit.id } })).status, "CANCELLED");
});

test("only the conversation that booked it, or someone with the booking's email or phone, reaches a valuation", async () => {
  const email = mail();
  const { one, visit } = await bookedFor(email);
  const mine = await ownValuation(one);
  assert.deepEqual(mine.found && [mine.eventId, mine.address], [visit.id, visit.place]);

  const stranger = await talk();
  assert.deepEqual(await ownValuation(stranger), { found: false, reason: "needs_detail" });
  assert.deepEqual(await ownValuation(stranger, { email: "someone.else@example.com" }), { found: false, reason: "no_match" });
  assert.deepEqual(await ownValuation(stranger, { phone: "+351 912 999 999" }), { found: false, reason: "no_match" });
  const byMail = await ownValuation(stranger, { email: email.toUpperCase() });
  assert.equal(byMail.found && byMail.eventId, visit.id);
  const byPhone = await ownValuation(await talk(), { phone: "912 000 111" });
  assert.equal(byPhone.found && byPhone.eventId, visit.id, "the number as people write it at home");

  // Someone who keeps guessing is not told when a guess was right.
  const guesser = await talk();
  for (let guess = 0; guess < 5; guess += 1)
    assert.deepEqual(await ownValuation(guesser, { email: `guess-${guess}@example.com` }), { found: false, reason: "no_match" });
  assert.deepEqual(await ownValuation(guesser, { email }), { found: false, reason: "no_match" });
});

test("a person who cannot confirm the contact detail of the booking is refused, and nothing changes", async () => {
  const email = mail();
  const { visit } = await bookedFor(email);
  const stranger = await talk({ name: "Olga Owner" });
  const first = await skills(stranger);
  assert.match(await first.tools.run("change_valuation", { action: "cancel" }), /Ask for the email address or the phone number/);
  assert.deepEqual([first.outcome.ask, first.outcome.act], [undefined, undefined]);

  for (const attempt of [
    { action: "cancel", email: "olga.owner@example.com" },
    { action: "move", phone: "+351 913 333 333", day: day(5), time: "11:00" },
    { action: "cancel", email: "olga.owner@example.com", confirmed: true },
  ]) {
    const tried = await skills(stranger, {
      id: "run-9",
      key: "cancel_valuation",
      values: { eventId: visit.id },
      consentText: "",
    });
    const said = await tried.tools.run("change_valuation", attempt);
    assert.match(said, /could not be confirmed that the booking is theirs\. Nothing was changed/);
    assert.doesNotMatch(said, /Rua das Flores|10:00/, "nothing about the visit is given away");
    assert.deepEqual(tried.outcome.act, { kind: "valuation", state: "refused" });
    assert.equal(tried.outcome.ask, undefined);
  }
  const after = await db.event.findUniqueOrThrow({ where: { id: visit.id } });
  assert.deepEqual([after.status, +after.startsAt], ["PLANNED", +visit.startsAt]);
  // The offer that follows is a message for the valuer, which a person passes on.
  assert.ok(first.tools.list.some(({ name }) => name === "pass_to_team"));
});

test("with the right detail the assistant moves a valuation after a yes, and cancels it after a yes", async () => {
  const email = mail();
  const { visit } = await bookedFor(email);
  const owner = await talk();
  const [agentId] = visit.agentIds;

  // No time yet: the free times of the person who has the visit are offered.
  const first = await skills(owner);
  const offered = await first.tools.run("change_valuation", { action: "move", email });
  assert.match(offered, /Their visit at 12 Rua das Flores.* is booked for .*10:00/);
  assert.equal(first.outcome.times?.visit, "valuation");
  assert.ok(!first.outcome.times!.times.includes(visit.startsAt.toISOString()));

  // A time when that person is busy is not asked about.
  await createEvent(await contextOf(agentId, world.workspaceId), {
    ...{ type: "MEETING", name: "Team", startsAt: at(5, 9), endsAt: at(5, 12), force: true },
  });
  const second = await skills(owner);
  assert.match(
    await second.tools.run("change_valuation", { action: "move", email, day: day(5), time: "10:00" }),
    /^That time is not free/,
  );
  assert.equal(second.outcome.ask, undefined);

  const third = await skills(owner);
  await third.tools.run("change_valuation", { action: "move", email, day: day(5), time: "14:00" });
  const { ask } = third.outcome;
  assert.deepEqual(ask?.act, {
    ...{ kind: "valuation", state: "moveAsk", address: visit.place, start: at(5, 14).toISOString(), timeZone: "UTC" },
  });
  assert.equal(+(await db.event.findUniqueOrThrow({ where: { id: visit.id } })).startsAt, +visit.startsAt, "not before the yes");
  const moved = await carryOut(owner, ask!, { consentText: "", requestKey: "run-2" });
  assert.deepEqual([moved.ok, moved.act.kind === "valuation" && moved.act.state], [true, "moved"]);
  const after = await db.event.findUniqueOrThrow({ where: { id: visit.id } });
  assert.deepEqual([+after.startsAt, after.agentIds], [+at(5, 14), [agentId]]);

  // A yes in their own words is carried out by the tool itself.
  const fourth = await skills(owner);
  await fourth.tools.run("change_valuation", { action: "cancel", email });
  assert.equal(fourth.outcome.ask?.key, "cancel_valuation");
  const waiting = { id: "run-3", key: "cancel_valuation", values: fourth.outcome.ask!.values, consentText: "Shall I cancel it?" };
  const fifth = await skills(owner, waiting);
  assert.match(await fifth.tools.run("change_valuation", { action: "cancel", email, confirmed: true }), /^It is done/);
  assert.deepEqual(fifth.outcome.act, {
    ...{ kind: "valuation", state: "cancelled", address: visit.place, start: at(5, 14).toISOString(), timeZone: "UTC" },
  });
  const gone = await db.event.findUniqueOrThrow({ where: { id: visit.id } });
  assert.deepEqual([gone.status, gone.cancelledBy], ["CANCELLED", "Chatbot"]);
  // A visit that is gone cannot be changed again.
  assert.deepEqual(await moveValuation(owner, visit.id, at(6, 10)), { done: false, reason: "gone" });
  assert.deepEqual(await cancelValuation(owner, visit.id), { done: false, reason: "gone" });
});
