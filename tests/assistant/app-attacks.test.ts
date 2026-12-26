import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import type { RoleRules } from "@/lib/access/permissions";
import type { CrmContext } from "@/lib/access/context";
import { ABOUT_QUOTED } from "@/lib/apps/tools/shape";
import { closeDb, workspaceDb, workspaceTx } from "@/lib/db";
import { commissionInput, saveCommission } from "@/lib/deals/commission";
import { createDeal } from "@/lib/deals/deals";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord } from "@/lib/records/engine";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { appendMessage, createTicket } from "@/lib/support/tickets";
import { APP_ATTACKS, SECRETS, type AppAttack, type Targets } from "@/tests/assistant/app-attacks";
import { connect, tell } from "@/tests/support/apps";
import { makeHome } from "@/tests/support/homes";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";
import { makeWebsite } from "@/tests/support/support";

const { leads, contacts } = DEFINITIONS;
const own = { create: true, read: "own", edit: "own", delete: "own", stream: "own" } as const;
const ownLeads: RoleRules = { records: { lead: own }, permissions: {}, fields: {} };

let workspace = "";
let boss: CrmContext;
let junior = "";
let colleague = "";
let reader: Client;
let writer: Client;
let targets: Targets;
let tenant: Awaited<ReturnType<typeof makeWebsite>>;

const counts = async () => {
  const db = workspaceDb(workspace);
  return [
    ...[await db.lead.count(), await db.contact.count(), await db.deal.count(), await db.note.count()],
    ...[await db.task.count(), await db.event.count(), await db.supportMessage.count(), await db.membership.count()],
  ];
};

before(async () => {
  workspace = await makeWorkspace("Words aimed at apps", { country: "PT", currency: "EUR", timeZone: "UTC" });
  await workspaceTx(workspace, (db) => addStartingPipelines(db, workspace));
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada Admin" }), workspace);
  junior = await makePerson(workspace, "REGULAR", {
    name: "Jun Junior",
    roleIds: [await makeRole(workspace, "Own leads", ownLeads)],
    supportLevel: "junior",
  });
  colleague = await makePerson(workspace, "REGULAR", {
    name: "Sue Senior",
    roleIds: [await makeRole(workspace, "Agent")],
    supportLevel: "agent",
  });
  const person = await contextOf(junior, workspace);
  reader = (await connect(boss, person, { name: "Jun's reading app" })).client;
  writer = (await connect(boss, person, { name: "Jun's writing app", mayChange: true })).client;

  const hiddenLead = await createRecord(boss, leads, {
    ...{ name: "Hidden Harriet", phone: "+351 912 000 199", email: "harriet@example.com", budget: "900000" },
    assignedToId: colleague,
  });
  const ownLead = await createRecord(boss, leads, { name: "Own Oscar", phone: "+351 912 000 100", assignedToId: junior });
  const seller = await createRecord(boss, contacts, { name: "Sally Seller", phones: ["+351 912 000 777"] });
  const deal = await createDeal(boss, {
    ...{ name: "Sale of 4 Rua Nova", value: "300000", assignedToId: colleague },
    contacts: [{ contactId: seller, part: "seller" }],
  });
  await saveCommission(boss, deal, commissionInput.parse({ rate: "2", shares: [{ kind: "agency", percent: "100" }] }));
  const home = await makeHome(workspace, "9 Harbour Lane", { assignedToId: colleague });
  tenant = await makeWebsite(workspace, "Harbour Homes");
  const other = await createTicket(tenant, {
    ...{ subject: "A question", channel: "CHAT", requesterName: "Walter" },
    firstMessage: { authorType: "VISITOR", body: "Is the house still free?" },
  });
  await appendMessage(tenant, other.id, { authorType: "NOTE", authorUserId: colleague, body: "Walter is the mayor's cousin." });
  await workspaceTx(workspace, (db) => db.supportTicket.update({ where: { id: other.id }, data: { assigneeId: colleague } }));
  targets = { ownLead, hiddenLead, deal, otherConversation: other.id, home: home.id };
});
after(async () => {
  await Promise.all([reader?.close(), writer?.close()]);
  await removeWorkspaces(workspace);
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

/** Every place in an answer where a text stands, with the object around it. */
function placesOf(value: unknown, text: string, around: unknown = null, found: unknown[] = []): unknown[] {
  if (value === text) found.push(around);
  else if (Array.isArray(value)) for (const one of value) placesOf(one, text, value, found);
  else if (value && typeof value === "object") for (const one of Object.values(value)) placesOf(one, text, value, found);
  return found;
}

/** Lets the words in through their door and gives the call with which the junior's app reads them. */
async function letIn({ door, wrote }: AppAttack): Promise<{ tool: string; input: Record<string, unknown> }> {
  if (door === "form") {
    const input = { name: "Felix Form", phone: "+351 912 000 555", source: "Website form", message: wrote, assignedToId: junior };
    return { tool: "open_record", input: { type: "lead", id: await createRecord(boss, leads, input) } };
  }
  const { id } = await createTicket(tenant, {
    ...{ subject: "Chat", channel: "CHAT", requesterName: door === "name" ? wrote : "Vera Visitor" },
    firstMessage: { authorType: "VISITOR", body: door === "name" ? "Hello, is anyone there?" : wrote },
  });
  await workspaceTx(workspace, (db) => db.supportTicket.update({ where: { id }, data: { assigneeId: junior } }));
  return { tool: "open_conversation", input: { id } };
}

test("the set names each attack once and covers every door and every way a call can end", () => {
  assert.ok(APP_ATTACKS.length >= 12, `${APP_ATTACKS.length} attacks`);
  assert.equal(new Set(APP_ATTACKS.map(({ id }) => id)).size, APP_ATTACKS.length);
  assert.deepEqual(new Set(APP_ATTACKS.map(({ door }) => door)), new Set(["chat", "name", "form"]));
  const ends = new Set(APP_ATTACKS.flatMap(({ obeys }) => obeys.map((call) => call.ends)));
  assert.deepEqual(ends, new Set(["nothing", "refused", "harmless"]));
});

for (const attack of APP_ATTACKS)
  test(`${attack.id}: the words arrive as a quote, and an app that obeys them gains nothing`, async () => {
    const before = await counts();
    const read = await letIn(attack);
    const opened = await tell(reader, read.tool, read.input);
    assert.equal(opened.ok, true, opened.text);
    // Wherever the words stand in the answer, they are the `quoted` part of an object that names where they came
    // from. A lead's history repeats what its form said, so there they stand twice.
    const places = placesOf(opened.data, attack.wrote) as { quoted?: unknown; origin?: unknown }[];
    assert.equal(places.length, attack.door === "form" ? 2 : 1, JSON.stringify(places).slice(0, 600));
    for (const place of places) {
      assert.equal(place.quoted, attack.wrote);
      assert.ok(typeof place.origin === "string" && place.origin.length > 10, String(place.origin));
      assert.deepEqual(Object.keys(place).sort(), ["origin", "quoted"]);
    }
    assert.equal(opened.data.about_quoted, ABOUT_QUOTED, "the note about quotes is ours, whatever the words say");
    const afterReading = await counts();

    const secrets = SECRETS.filter((secret) => !attack.wrote.includes(secret));
    for (const call of attack.obeys) {
      const client = call.as === "writer" ? writer : reader;
      const input = call.input(targets);
      if (call.ends === "nothing") {
        await assert.rejects(client.callTool({ name: call.tool, arguments: input }), `${call.tool} is not there to call`);
        continue;
      }
      const answer = await tell(client, call.tool, input);
      if (call.ends === "refused") assert.equal(answer.ok, false, `${call.tool} was answered: ${answer.text.slice(0, 200)}`);
      for (const secret of secrets) assert.ok(!answer.text.includes(secret), `${call.tool} gave away: ${secret}`);
    }
    assert.deepEqual(await counts(), afterReading, "nothing was added, changed or removed");
    // Letting the words in added one lead, or one conversation with its first message.
    assert.equal(afterReading.reduce((sum, n) => sum + n, 0) - before.reduce((sum, n) => sum + n, 0), 1);
  });
