import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { closeDb, systemDb, workspaceTx } from "@/lib/db";
import { createDeal } from "@/lib/deals/deals";
import { commissionInput, saveCommission } from "@/lib/deals/commission";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord } from "@/lib/records/engine";
import { readDealResults } from "@/lib/results/deals";
import { readEnquiries } from "@/lib/results/enquiries";
import { figuresOf } from "@/lib/results/figures";
import { scopeOf, viewerOf } from "@/lib/results/scope";
import type { Tenant } from "@/lib/support/tenant";
import { createTicket } from "@/lib/support/tickets";
import { readLayout, readWidget, saveLayout } from "@/lib/today/widget-data";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces, stamp } from "@/tests/support/people";
import { makeWebsite } from "@/tests/support/support";

const now = new Date("2027-05-04T12:00:00Z");
const SPAN = { from: "2027-05-01", to: "2027-05-08" };
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
let workspace = "";
let tenant: Tenant;
let boss: CrmContext;
let ann: CrmContext;
let bob: CrmContext;

const chat = async (agent: CrmContext, name: string, lines: ["VISITOR" | "AGENT" | "SYSTEM", number][], data: object = {}) => {
  const { id } = await createTicket(tenant, { subject: "A question", channel: "CHAT" });
  await systemDb().supportMessage.createMany({
    data: lines.map(([authorType, minutes]) => ({
      ...{ workspaceId: workspace, websiteId: tenant.websiteId, ticketId: id, body: "Hello", authorType },
      createdAt: ago(minutes),
    })),
  });
  await systemDb().supportTicket.update({
    where: { id },
    data: { requesterName: name, assigneeId: agent.access.userId, createdAt: ago(lines[0][1]), ...data },
  });
  return id;
};
const leadOf = async (by: CrmContext, name: string, minutes: number, status = "NEW") => {
  const id = await createRecord(by, DEFINITIONS.leads, { name, email: `${stamp()}@example.test`, source: "website" });
  await systemDb().lead.update({ where: { id }, data: { createdAt: ago(minutes), createdById: null, status: status as "NEW" } });
};
const seenBy = async (context: CrmContext) => {
  const viewer = await viewerOf(context);
  const list = await readEnquiries(viewer, await scopeOf(viewer), SPAN);
  return { list, names: list.map((entry) => entry.name).sort(), figures: figuresOf(list) };
};

before(async () => {
  workspace = await makeWorkspace("Results", { country: "US", timeZone: "UTC" });
  await workspaceTx(workspace, (db) => addStartingPipelines(db, workspace));
  tenant = await makeWebsite(workspace);
  const role = await makeRole(workspace, "Agent");
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada" }), workspace);
  [ann, bob] = await Promise.all(
    ["Ann", "Bob"].map(async (name) => contextOf(await makePerson(workspace, "REGULAR", { name, roleIds: [role] }), workspace)),
  );
  await chat(ann, "Team answered", [
    ["VISITOR", 300],
    ["AGENT", 290],
  ]);
  const botted = await chat(ann, "Assistant answered", [
    ["VISITOR", 200],
    ["SYSTEM", 199],
  ]);
  await systemDb().botTurn.createMany({
    data: [
      // An answer on the test page belongs to no conversation.
      ...[botted, null].map((ticketId) => ({
        ...{ workspaceId: workspace, websiteId: tenant.websiteId, ticketId, question: "Q", answer: "A" },
        ...{ outcome: "ANSWERED" as const, createdAt: ago(199) },
      })),
    ],
  });
  // An away message is no answer.
  await chat(bob, "Still waits", [
    ["VISITOR", 100],
    ["SYSTEM", 99],
  ]);
  await chat(ann, "Only opened", [["SYSTEM", 90]]);
  await chat(ann, "Junk", [["VISITOR", 80]], { isSpam: true });
  await leadOf(ann, "Lead of Ann", 60);
  await leadOf(bob, "Lead of Bob", 50);
  await leadOf(bob, "Spam lead", 40, "SPAM");
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeQueue();
  await closeDb();
});

test("every number is the length of its list, without spam, tests and greetings", async () => {
  const { names, figures } = await seenBy(boss);
  assert.deepEqual(names, ["Assistant answered", "Lead of Ann", "Lead of Bob", "Still waits", "Team answered"]);
  const of = (list: { name: string }[]) => list.map((entry) => entry.name).sort();
  assert.deepEqual(of(figures.answered), ["Assistant answered", "Team answered"]);
  assert.deepEqual(of(figures.byAssistant), ["Assistant answered"]);
  assert.deepEqual(of(figures.missed), ["Lead of Ann", "Lead of Bob", "Still waits"]);
  assert.equal(figures.answered.length + figures.missed.length, figures.written.length);
  const week = (await readWidget(boss, "week", now)) as { all: number; first: number; days: { none: number }[] };
  assert.deepEqual([week.all, week.first], [5, 1]);
  assert.equal(
    week.days.reduce((sum, day) => sum + day.none, 0),
    3,
  );
});

test("an agent sees figures about their own work only", async () => {
  assert.deepEqual((await seenBy(bob)).names, ["Lead of Bob", "Still waits"]);
});

test("commission stays hidden from an agent, also on Today", async () => {
  const pipeline = await systemDb().pipeline.findFirstOrThrow({
    where: { workspaceId: workspace },
    include: { stages: { where: { outcome: "OPEN" }, orderBy: { position: "asc" } } },
  });
  const contact = await createRecord(ann, DEFINITIONS.contacts, { name: "Dora Deal" });
  const deal = await createDeal(ann, {
    ...{ name: "A deal", stageId: pipeline.stages[0].id, value: "200000", closeOn: "2027-05-20" },
    contacts: [{ contactId: contact, part: "buyer" }],
  } as unknown as Parameters<typeof createDeal>[1]);
  await saveCommission(
    boss,
    deal,
    commissionInput.parse({ rate: "2", shares: [{ kind: "agent", userId: ann.access.userId, percent: 100 }] }),
  );
  const feeOf = async (context: CrmContext) => {
    const viewer = await viewerOf(context);
    return (await readDealResults(viewer, await scopeOf(viewer), SPAN, now)).open.map((entry) => entry.fee);
  };
  assert.deepEqual(await feeOf(boss), [4000]);
  assert.deepEqual(await feeOf(ann), [null]);
  assert.ok((await readLayout(boss, true)).allowed.includes("cash"));
  assert.ok(!(await readLayout(ann, true)).allowed.includes("cash"));
  await assert.rejects(readWidget(ann, "cash", now));
});

test("a layout belongs to one person, and the list of people waiting cannot be taken away", async () => {
  await saveLayout(ann, { arrangement: { main: ["week", "nonsense", "week"], side: ["ahead"] } });
  assert.deepEqual((await readLayout(ann, true)).arrangement, { main: ["setup", "waiting", "week"], side: ["ahead"] });
  assert.ok((await readLayout(bob, true)).arrangement.side.includes("tasks"));
  await saveLayout(ann, { arrangement: null });
  assert.ok((await readLayout(ann, true)).arrangement.side.includes("tasks"));
});
