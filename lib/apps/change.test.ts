/**
 * What an AI app may change: only with a connection that may change, with the person's rights, named in the history
 * with the person and the app. And what no connection can do, because there is no function for it.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import type { CrmContext } from "@/lib/access/context";
import { listCalls } from "@/lib/apps/connections";
import { TOOLS } from "@/lib/apps/server";
import { closeDb, workspaceDb, workspaceTx } from "@/lib/db";
import { createDeal } from "@/lib/deals/deals";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { readHistory } from "@/lib/history/read";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord, getRecord } from "@/lib/records/engine";
import { readTimeline } from "@/lib/records/timeline";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { connect, tell, type Told } from "@/tests/support/apps";
import { makeHome, openAllWeek } from "@/tests/support/homes";
import { contextOf, makePerson, makeRole, makeTeam, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const { leads, contacts, deals } = DEFINITIONS;
let workspace = "";
let boss: CrmContext;
let dan: CrmContext;
let eve: CrmContext;
let reader: Client;
let writer: Client;
let readerId = "";
let lead = "";
let deal = "";
let home = "";
let buyer = "";
let bossLead = "";

const refused = (answer: Told, words: RegExp) => {
  assert.equal(answer.ok, false, answer.text);
  assert.match(answer.text, words);
};
const counts = async () => {
  const db = workspaceDb(workspace);
  return {
    ...{ leads: await db.lead.count(), contacts: await db.contact.count(), deals: await db.deal.count() },
    ...{ notes: await db.note.count(), tasks: await db.task.count(), events: await db.event.count() },
    ...{ properties: await db.property.count(), messages: await db.supportMessage.count(), files: await db.file.count() },
  };
};
const lastChange = async (recordType: string, recordId: string) =>
  (await readHistory(boss.db, boss.access, { recordType, recordId })).entries[0];

before(async () => {
  workspace = await makeWorkspace("Apps that change", { country: "PT", currency: "EUR", timeZone: "UTC" });
  await workspaceTx(workspace, (db) => addStartingPipelines(db, workspace));
  const agent = await makeRole(workspace, "Agent");
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada Boss" }), workspace);
  const danId = await makePerson(workspace, "REGULAR", { name: "Dan Agent", roleIds: [agent] });
  const eveId = await makePerson(workspace, "REGULAR", { name: "Eve Agent", roleIds: [agent] });
  await makeTeam(workspace, "Sales", [danId, eveId]);
  dan = await contextOf(danId, workspace);
  eve = await contextOf(eveId, workspace);
  for (const person of [danId, eveId, boss.user.id]) await openAllWeek(boss, person);
  ({ client: reader, id: readerId } = await connect(boss, dan, { name: "Reading app" }));
  ({ client: writer } = await connect(boss, dan, { name: "Claude Desktop", mayChange: true }));
  lead = await createRecord(dan, leads, { name: "Lena Lead", phone: "+351 912 000 300" });
  bossLead = await createRecord(boss, leads, { name: "Boss's lead", phone: "+351 912 000 301" });
  buyer = await createRecord(dan, contacts, { name: "Bea Buyer", emails: ["bea@example.com"] });
  deal = await createDeal(dan, {
    name: "Sale of 9 Rua do Sol",
    value: "250000",
    contacts: [{ contactId: buyer, part: "buyer" }],
  });
  home = (await makeHome(workspace, "9 Rua do Sol", { assignedToId: danId })).id;
});
after(async () => {
  await Promise.all([reader.close(), writer.close()]);
  await removeWorkspaces(workspace);
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("a connection that may only read is refused with the reason, and nothing changes", async () => {
  const before = await counts();
  const tries: [string, Record<string, unknown>][] = [
    ["add_note", { type: "lead", id: lead, text: "Hello" }],
    ["add_task", { name: "Call Lena" }],
    ["add_lead", { name: "New person", phone: "+351 912 000 999" }],
    ["move_deal", { id: deal, stage: "On the market" }],
    ["book_visit", { kind: "viewing", start: new Date(Date.now() + 86_400_000).toISOString(), property_id: home }],
  ];
  assert.deepEqual(
    tries.map(([name]) => name),
    TOOLS.filter((tool) => tool.changes).map((tool) => tool.name),
    "every changing function is tried",
  );
  for (const [name, input] of tries) refused(await tell(reader, name, input), /may only read.*Developers, MCP/);
  assert.deepEqual(await counts(), before);
  assert.equal((await getRecord(dan, deals, deal)).stage?.name, "Valuation booked");
  const noted = (await listCalls(dan, readerId)).map((call) => [call.name, call.outcome]);
  assert.deepEqual(
    noted.reverse(),
    tries.map(([name]) => [name, "refused"]),
  );
  assert.ok((await tell(reader, "open_record", { type: "lead", id: lead })).ok, "reading still works");
});

test("a note, a task and a lead are added in the person's name, and the history names the app", async () => {
  const note = await tell(writer, "add_note", { type: "lead", id: lead, text: "Wants a garden." });
  assert.equal(note.data.added, true);
  const timeline = await readTimeline(dan, leads, lead);
  const written = timeline.entries.find((entry) => entry.kind === "note");
  assert.deepEqual(
    [written?.by, written?.kind === "note" && written.text],
    ["Dan Agent through Claude Desktop", "Wants a garden."],
  );

  const task = await tell(writer, "add_task", {
    name: "Call Lena",
    due_at: "2027-03-01T09:00:00+00:00",
    record_type: "lead",
    record_id: lead,
  });
  const row = await workspaceDb(workspace).task.findUniqueOrThrow({ where: { id: String(task.data.task_id) } });
  assert.deepEqual([row.name, row.assignedToId, row.recordType, row.recordId], ["Call Lena", dan.user.id, "lead", lead]);
  const taskChange = await lastChange("task", row.id);
  assert.deepEqual([taskChange.action, taskChange.by], ["created", "Dan Agent through Claude Desktop"]);

  const added = await tell(writer, "add_lead", {
    ...{ name: "Nuno New", phone: "+351 912 000 555", wants: "BUY", budget: 350000, areas: ["Ribeira", "Foz"] },
    ...{ message: "Looking for two bedrooms.", source: "Phone" },
  });
  const made = await getRecord(dan, leads, String(added.data.lead_id));
  assert.deepEqual(
    [made.name, made.values.wants, made.values.budget, made.values.areas],
    ["Nuno New", "BUY", "350000", ["Ribeira", "Foz"]],
  );
  const leadChange = await lastChange("lead", made.id);
  assert.deepEqual([leadChange.action, leadChange.by], ["created", "Dan Agent through Claude Desktop"]);
  const stored = await workspaceDb(workspace).changeEntry.findFirstOrThrow({ where: { recordType: "lead", recordId: made.id } });
  assert.deepEqual([stored.actorId, stored.actorName, stored.via], [dan.user.id, "Dan Agent", "Claude Desktop"]);
});

test("the person's rights hold for changes too", async () => {
  refused(await tell(writer, "add_note", { type: "lead", id: bossLead, text: "x" }), /was not found/);
  refused(
    await tell(writer, "add_task", { name: "For the boss", assigned_to: boss.user.id }),
    /cannot give tasks to this person/,
  );
  refused(
    await tell(writer, "add_task", { name: "On a hidden record", record_type: "lead", record_id: bossLead }),
    /was not found/,
  );
  refused(await tell(writer, "add_lead", { name: "No way to reach" }), /./);
  refused(await tell(writer, "add_lead", { name: "Bad mail", email: "not-an-address" }), /email/i);
  const theirs = await createDeal(boss, { name: "Boss's deal", value: "1" });
  refused(await tell(writer, "move_deal", { id: theirs, stage: "On the market" }), /was not found/);
});

test("a deal moves to another stage, and the history names the person, the app and the time", async () => {
  const before = Date.now();
  const moved = await tell(writer, "move_deal", { id: deal, stage: "on the market" });
  assert.deepEqual([moved.data.from, moved.data.to], ["Valuation booked", "On the market"]);
  assert.equal((await getRecord(dan, deals, deal)).stage?.name, "On the market");
  const change = await lastChange("deal", deal);
  assert.equal(change.by, "Dan Agent through Claude Desktop");
  assert.deepEqual(change.changes.stage, { from: "Valuation booked", to: "On the market" });
  assert.ok(new Date(change.at).getTime() >= before - 1000);

  refused(
    await tell(writer, "move_deal", { id: deal, stage: "Nowhere" }),
    /no stage "Nowhere".*Valuation booked, Instruction signed/,
  );
  refused(await tell(writer, "move_deal", { id: deal, stage: "Sold" }), /finalPrice/);
  refused(
    await tell(writer, "move_deal", { id: deal, stage: "Lost", lost_reason: "Because I say so" }),
    /Choose a reason from the list/,
  );
  const won = await tell(writer, "move_deal", { id: deal, stage: "Sold", final_price: "245000", closed_on: "2027-02-01" });
  assert.equal(won.data.to, "Sold");
  const closed = await getRecord(dan, deals, deal);
  assert.deepEqual([closed.stage?.outcome, closed.values.finalPrice], ["WON", "245000"]);
});

test("a visit is booked at a free time, and a time that is not free is refused with the next ones", async () => {
  const free = (await tell(writer, "list_free_times", { kind: "viewing" })).data as { free_times: string[]; minutes: number };
  assert.ok(free.free_times.length > 0 && free.minutes === 30);
  const [start] = free.free_times;
  const booked = await tell(writer, "book_visit", {
    kind: "viewing",
    start,
    property_id: home,
    contact_ids: [buyer],
    notes: "Second look.",
  });
  assert.equal(booked.data.booked, true);
  const event = await workspaceDb(workspace).event.findUniqueOrThrow({ where: { id: String(booked.data.event_id) } });
  assert.deepEqual(
    [
      event.type,
      event.agentIds,
      event.propertyId,
      event.contactIds,
      event.startsAt.toISOString(),
      event.endsAt.getTime() - event.startsAt.getTime(),
    ],
    ["VIEWING", [dan.user.id], home, [buyer], new Date(start).toISOString(), 30 * 60_000],
  );
  assert.equal((await lastChange("event", event.id)).by, "Dan Agent through Claude Desktop");

  const again = await tell(writer, "book_visit", { kind: "viewing", start, property_id: home });
  refused(again, /This time is not free\. The next free times: 20\d\d-/);
  const night = new Date(new Date(start).getTime());
  night.setUTCHours(3, 0, 0, 0);
  night.setUTCDate(night.getUTCDate() + 2);
  refused(await tell(writer, "book_visit", { kind: "viewing", start: night.toISOString(), property_id: home }), /not free/);
  assert.ok(
    !((await tell(writer, "list_free_times", { kind: "viewing" })).data.free_times as string[]).includes(start),
    "the booked time is gone",
  );

  refused(await tell(writer, "book_visit", { kind: "valuation", start: free.free_times[3] }), /address of the home/);
  const valued = await tell(writer, "book_visit", {
    kind: "valuation",
    start: free.free_times[3],
    place: "12 Rua das Flores, Porto",
    lead_id: lead,
  });
  const visit = await workspaceDb(workspace).event.findUniqueOrThrow({ where: { id: String(valued.data.event_id) } });
  assert.deepEqual([visit.type, visit.place, visit.leadId], ["VALUATION", "12 Rua das Flores, Porto", lead]);
  assert.equal(visit.endsAt.getTime() - visit.startsAt.getTime(), Number(valued.data.minutes) * 60_000);

  // For a colleague of the same team it works; for someone out of reach it does not.
  const forEve = (await tell(writer, "list_free_times", { kind: "viewing", person: eve.user.id })).data.free_times as string[];
  assert.ok(forEve.length > 0);
  refused(await tell(writer, "list_free_times", { kind: "viewing", person: boss.user.id }), /cannot see this person's calendar/);
  refused(await tell(writer, "book_visit", { kind: "viewing", start: forEve[5], person: boss.user.id, property_id: home }), /./);
});

test("no function deletes, sends, exports or changes settings", async () => {
  const names = TOOLS.map((tool) => tool.name);
  assert.deepEqual(
    names.filter((name) =>
      /delet|remov|eras|cancel|send|mail|sms|text_|reply|messag|export|download|call|setting|role|permission|invite|merge|import|update|edit/.test(
        name,
      ),
    ),
    [],
    "no name of that kind",
  );
  assert.deepEqual(
    TOOLS.filter((tool) => tool.changes).map((tool) => tool.name),
    ["add_note", "add_task", "add_lead", "move_deal", "book_visit"],
  );

  // The functions call a short list of the CRM's own, and write nothing to the database themselves.
  const folder = "lib/apps/tools";
  const source = [...readdirSync(folder).map((file) => `${folder}/${file}`), "lib/apps/server.ts"]
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  const imported = [...source.matchAll(/import \{([^}]+)\} from "@\/lib\/(?!apps\/)[^"]+";/g)]
    .flatMap((match) => match[1].split(","))
    .map((name) => name.replace(/\btype\b/, "").trim())
    // A name that ends in Input is the shape of what a function takes, not a function.
    .filter((name) => /^[a-z]/.test(name) && !name.endsWith("Input"));
  const mayChange = ["addNote", "createTask", "createRecord", "moveDeal", "createEvent"];
  const writes = imported.filter((name) =>
    /^(add|create|save|update|delete|remove|erase|cancel|send|move|merge|export|bulk|import|append|change|set|enqueue|convert|decide|make|assign|snooze|log)[A-Z]/.test(
      name,
    ),
  );
  assert.deepEqual(writes.sort(), [...mayChange].sort(), "only these five change anything");
  assert.ok(
    !/\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|\$queryRaw/.test(source),
    "no database write of its own",
  );
  assert.ok(!/fetch\(|sendMail|nodemailer|enqueue\(/.test(source), "nothing is sent from here");

  // And whatever was called above, nothing is gone and no message was written to anyone.
  const now = await counts();
  assert.deepEqual([now.messages, now.files], [0, 0]);
  assert.ok(now.leads >= 3 && now.contacts === 1 && now.deals === 2 && now.properties === 1);
  for (const name of ["delete_record", "send_message", "export_records", "erase_person", "update_settings"])
    await assert.rejects(writer.callTool({ name, arguments: {} }), `${name} is not there to call`);
});
