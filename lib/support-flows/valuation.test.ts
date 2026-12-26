import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { addDays, localTime, momentOf } from "@/lib/calendar/time";
import { saveValuers } from "@/lib/calendar/valuers";
import { closeDb, systemDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import * as pub from "@/lib/support/public-chat";
import type { Tenant } from "@/lib/support/tenant";
import { ensureWidget, saveWidget } from "@/lib/support/widget";
import {
  CONFIRM_DECLINED,
  FLOW_ASK_PLACE,
  FLOW_ASK_STREET,
  FLOW_VISIT_CONTACT,
  FLOW_VISIT_ELSEWHERE,
  FLOW_VISIT_NAME,
  FLOW_WISH_CONTACT,
  FLOW_WISH_NAME,
  FLOW_WISH_SAVED,
  WIDGET_STRINGS,
} from "@/lib/support/widget-strings";
import { openAllWeek } from "@/tests/support/homes";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";
import { makeWebsite } from "@/tests/support/support";
import { flowCounts } from "./counts";
import type { Definition, Step } from "./definition";
import { previewBooked, previewStart } from "./preview";
import * as store from "./store";

const valuation: Step = { id: "value", type: "valuation", text: "We come to your home and tell you what it could bring." };
const flowOf = (...then: Step[]): Definition => ({
  trigger: { type: "new" },
  steps: [
    {
      id: "pick",
      type: "buttons",
      text: "What brings you here?",
      options: [
        { id: "sell", label: "Selling", steps: [valuation, ...then] },
        { id: "other", label: "Something else", steps: [{ id: "who", type: "person" }] },
      ],
    },
  ],
});
const thanks: Step[] = [
  { id: "bye", type: "message", text: "See you then." },
  { id: "over", type: "end" },
];

let workspace = "";
let north = "";
let boss: Awaited<ReturnType<typeof contextOf>>;
let t: Tenant;
let key = "";
let flow = "";

before(async () => {
  workspace = await makeWorkspace("Flow valuations", { country: "GB" });
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada Boss" }), workspace);
  north = await makePerson(workspace, "REGULAR", { name: "Nora North", roleIds: [await makeRole(workspace, "Agent")] });
  await openAllWeek(boss, north);
});
beforeEach(async () => {
  t = await makeWebsite(workspace, "Harbour Homes");
  key = (await ensureWidget(t)).key;
  await saveWidget(t, {
    ...{ allowedDomains: ["homes.example.com"], prechatFields: [], autoMessages: {}, quickReplies: [] },
    ...{ autoCloseDays: null, botFirst: false, offlineMode: "bot" },
  });
  await saveValuers(boss, { valuers: [{ userId: north, areas: ["Northbridge"], types: [] }] });
  await systemDb().event.deleteMany({ where: { workspaceId: workspace } });
  await systemDb().notification.deleteMany({ where: { workspaceId: workspace } });
});
after(async () => {
  await removeWorkspaces(workspace);
  await Promise.all([closeQueue(), closeRateLimit(), closeDb()]);
});

const publish = async (definition: Definition) => {
  flow = (await store.createFlow(t, "Welcome")).id;
  await store.saveFlow(t, flow, { draft: definition });
  await store.publishFlow(t, flow);
};
const code = (wanted: string) => (error: { code?: string }) => error.code === wanted;

async function visitor() {
  const origin = "https://homes.example.com";
  const path = "/";
  const ctx = await pub.authenticatePublic(key, (await pub.openSession(key, { origin })).token);
  const { opening } = await pub.publicOpening(ctx, path);
  let ticketId: string | null = null;
  const kept = <T extends { ticketId: string }>(result: T) => {
    ticketId = result.ticketId;
    return result;
  };
  return {
    press: async (stepId: string, optionId: string) =>
      kept(
        await pub.publicChoose(ctx, {
          ...{ ticketId, flowId: opening?.flowId, versionId: opening?.versionId, stepId, optionId, path },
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
const dayAfterTomorrow = (minutes: number) =>
  momentOf(addDays(localTime(new Date(), "UTC").day, 2), minutes, "UTC").toISOString();
const events = () => systemDb().event.count({ where: { workspaceId: workspace } });

test("a flow asks where the home is, books a valuation visit after a yes and saves the lead, without an AI service", async () => {
  await publish(flowOf(...thanks));
  const vera = await visitor();
  const asked = await vera.press("pick", "sell");
  assert.deepEqual(
    asked.messages.slice(-2).map((message) => message.body),
    ["We come to your home and tell you what it could bring.", FLOW_ASK_STREET],
  );
  assert.deepEqual(asked.flow, { stepId: "value", kind: "ask", detail: "answer" });

  const aside = await vera.write("Does the visit cost anything?");
  assert.deepEqual(aside.flow, { stepId: "value", kind: "ask", detail: "answer" }, "a question leaves the step open");
  assert.equal(last(await vera.write("12 Elm Road")), FLOW_ASK_PLACE);
  const offered = await vera.write("NB1 4AA Northbridge");
  assert.equal(offered.flow?.kind, "times");
  assert.equal(last(offered), "These times are free for a valuation visit at 12 Elm Road, NB1 4AA Northbridge.");
  await assert.rejects(() => vera.press("value", "yes"), code("flow_changed"), "nothing was asked yet");

  // Four in the morning is on no list; what is free is offered again.
  assert.equal((await vera.press("value", dayAfterTomorrow(4 * 60))).flow?.kind, "times");
  const start = dayAfterTomorrow(11 * 60);
  assert.equal(last(await vera.press("value", start)), FLOW_VISIT_NAME);
  assert.equal(last(await vera.write("Vera Owner")), FLOW_VISIT_CONTACT);
  await assert.rejects(() => vera.write("rather not"), code("invalid_contact"));
  const sure = await vera.write("Vera@Example.com");
  assert.equal(sure.flow?.kind, "confirm");
  assert.match(last(sure)!, /Shall I book a valuation visit at 12 Elm Road, NB1 4AA Northbridge .*Vera Owner.*vera@example\.com/);
  assert.equal(await events(), 0, "nothing is booked before the yes");

  // A no books nothing and offers the times again.
  const declined = await vera.press("value", "no");
  assert.equal(declined.flow?.kind, "times");
  assert.equal(declined.messages.at(-2)?.body, CONFIRM_DECLINED);
  assert.equal(await events(), 0);
  assert.equal((await vera.press("value", start)).flow?.kind, "confirm", "the name and the address are known by now");

  const booked = await vera.write("yes please");
  assert.equal(booked.flow, null);
  assert.equal(last(booked), "See you then.");
  const ticket = await vera.ticket();
  const event = await systemDb().event.findFirstOrThrow({ where: { workspaceId: workspace } });
  assert.deepEqual(
    [event.type, event.source, event.agentIds, event.startsAt.toISOString(), event.ticketId, event.leadId, event.place],
    ["VALUATION", "chatbot", [north], start, ticket.id, ticket.leadId, "12 Elm Road, NB1 4AA Northbridge"],
  );
  assert.deepEqual(event.visit, { street: "12 Elm Road", place: "NB1 4AA Northbridge" });
  const lead = await systemDb().lead.findUniqueOrThrow({ where: { id: ticket.leadId! } });
  assert.deepEqual([lead.name, lead.email, lead.source], ["Vera Owner", "vera@example.com", "Website chat"]);
  assert.equal(ticket.flowRun?.status, "FINISHED");
  const counts = (await flowCounts(t, 7))[flow];
  assert.deepEqual([counts.finished, counts.leads, counts.viewings], [1, 1, 1]);
  await assert.rejects(() => vera.press("value", "yes"), code("flow_changed"), "a second yes books nothing");
  assert.equal(await events(), 1);
});

test("for an address nobody visits, the flow offers no time, saves the wish and hands to a person", async () => {
  await publish(flowOf(...thanks));
  const omar = await visitor();
  await omar.press("pick", "sell");
  await omar.write("4 Quay Street");
  const elsewhere = await omar.write("Southport SP2");
  assert.deepEqual(
    elsewhere.messages?.slice(-2).map((message) => message.body),
    [FLOW_VISIT_ELSEWHERE, FLOW_WISH_NAME],
  );
  assert.deepEqual(elsewhere.flow, { stepId: "value", kind: "ask", detail: "name" });
  assert.equal(last(await omar.write("Omar Haddad")), FLOW_WISH_CONTACT);
  const saved = await omar.write("omar@example.com");
  assert.equal(saved.flow, null);
  assert.equal(last(saved), FLOW_WISH_SAVED);

  assert.equal(await events(), 0, "no time was offered and nothing is booked");
  const ticket = await omar.ticket();
  assert.equal(ticket.flowRun?.status, "HANDED");
  const lead = await systemDb().lead.findUniqueOrThrow({ where: { id: ticket.leadId! } });
  assert.deepEqual([lead.name, lead.email], ["Omar Haddad", "omar@example.com"]);
  const told = await systemDb().notification.findMany({ where: { workspaceId: workspace, kind: "valuation_wish" } });
  assert.deepEqual(
    told.map((notice) => notice.userId),
    [north],
    "the people who value homes hear of it",
  );
  const note = await systemDb().note.findFirst({ where: { workspaceId: workspace, recordId: lead.id } });
  assert.match(note?.text ?? "", /4 Quay Street, Southport SP2/);
});

test("with nobody who values homes the step goes straight to a person, and a time taken meanwhile is offered again", async () => {
  await publish(flowOf(...thanks));
  await saveValuers(boss, { valuers: [] });
  const early = await visitor();
  const none = await early.press("pick", "sell");
  assert.equal(none.flow, null);
  assert.equal(last(none), WIDGET_STRINGS.en.valNone);
  assert.ok(!none.messages.some((message) => message.body === FLOW_ASK_STREET), "no address is asked for nothing");
  assert.equal((await early.ticket()).flowRun?.status, "HANDED");

  await saveValuers(boss, { valuers: [{ userId: north, areas: [], types: [] }] });
  const [one, two] = [await visitor(), await visitor()];
  const start = dayAfterTomorrow(10 * 60);
  for (const [person, name] of [
    [one, "Ines Duarte"],
    [two, "Luis Prado"],
  ] as const) {
    await person.press("pick", "sell");
    await person.write("7 Hill Close");
    await person.write("Northbridge");
    await person.press("value", start);
    await person.write(name);
    assert.equal((await person.write(`${name.split(" ")[0].toLowerCase()}@example.com`)).flow?.kind, "confirm");
  }
  assert.equal((await one.press("value", "yes")).flow, null);
  const late = await two.press("value", "yes");
  assert.equal(late.flow?.kind, "times", "the other times are offered");
  assert.equal(late.flow?.kind === "times" && late.flow.times.includes(start), false);
  assert.equal(last(late), WIDGET_STRINGS.en.viewTaken);
  assert.equal(await events(), 1);
});

test("the try-out steps past the valuation visit without booking", () => {
  const inside: Definition = { trigger: { type: "new" }, steps: [valuation, ...thanks] };
  const waiting = previewStart(inside, {});
  assert.equal(waiting.at?.type, "valuation");
  assert.match(waiting.lines.at(-1)!.text, /ask where the home is/);
  const booked = previewBooked(inside, waiting, {});
  assert.equal(booked.at, null);
  assert.deepEqual(
    booked.lines.slice(-3).map((line) => line.text),
    ["The valuation visit is booked.", "See you then.", "The flow finishes here."],
  );
});
