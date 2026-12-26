import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { closeDb, systemDb, workspaceTx } from "@/lib/db";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord } from "@/lib/records/engine";
import type { Tenant } from "@/lib/support/tenant";
import { createTicket } from "@/lib/support/tickets";
import { readToday } from "@/lib/today/today";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces, stamp } from "@/tests/support/people";
import { makeWebsite } from "@/tests/support/support";

const now = new Date("2027-05-04T12:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
let workspace = "";
let tenant: Tenant;
let ann: CrmContext;
let bob: CrmContext;
let cat: CrmContext;

type Line = ["VISITOR" | "AGENT" | "NOTE" | "SYSTEM" | "BOT", number, string?];
/** A conversation of Ann's, with one message for each line, that many minutes ago. */
const chat = async (lines: Line[], data: object = {}) => {
  const { id } = await createTicket(tenant, { subject: "A question", channel: "CHAT" });
  await systemDb().supportMessage.createMany({
    data: lines.map(([author, minutes, body = "Hello"]) => ({
      ...{ workspaceId: workspace, websiteId: tenant.websiteId, ticketId: id, body, createdAt: ago(minutes) },
      authorType: author === "BOT" ? ("SYSTEM" as const) : author,
      ...(author === "BOT" ? { attachments: { bot: { turnId: "t", sources: [] } } } : {}),
    })),
  });
  await systemDb().supportTicket.update({ where: { id }, data: { assigneeId: ann.access.userId, ...data } });
  return id;
};
const waits = async (by: CrmContext) => (await readToday(by, now)).waiting;
const clear = () => systemDb().supportTicket.updateMany({ where: { workspaceId: workspace }, data: { status: "SOLVED" } });

before(async () => {
  workspace = await makeWorkspace("Today chats", { country: "GB", timeZone: "UTC" });
  await workspaceTx(workspace, (db) => addStartingPipelines(db, workspace));
  tenant = await makeWebsite(workspace);
  const role = await makeRole(workspace, "Agent");
  const person = async (name: string, supportLevel: "agent" | null) =>
    contextOf(await makePerson(workspace, "REGULAR", { name, roleIds: [role], supportLevel }), workspace);
  [ann, bob, cat] = await Promise.all([person("Ann", "agent"), person("Bob", "agent"), person("Cat", null)]);
});
after(async () => {
  await removeWorkspaces(workspace);
  await Promise.all([closeQueue(), closeDb()]);
});

test("a conversation waits from the first message nobody answered, for the person it is assigned to", async () => {
  const id = await chat(
    [
      ["VISITOR", 90],
      ["AGENT", 80],
      ["VISITOR", 50, "Is **14 Harbour** free?"],
      ["NOTE", 45],
      ["VISITOR", 40],
    ],
    {
      ...{ requesterName: "Priya", requesterPhone: "+442079460001" },
    },
  );
  const [row, ...rest] = await waits(ann);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [row!.type, row!.ticketId, row!.name, row!.why, row!.since, row!.message, row!.phone],
    ["conversation", id, "Priya", ["conversation"], ago(50).toISOString(), "Is 14 Harbour free?", "+442079460001"],
  );
  assert.deepEqual(await waits(bob), []);
  await clear();
});

test("answered, solved, snoozed and unwanted conversations do not wait", async () => {
  await chat([
    ["VISITOR", 30],
    ["AGENT", 20],
  ]);
  await chat([["VISITOR", 30]], { status: "SOLVED" });
  await chat([["VISITOR", 30]], { status: "PENDING" });
  await chat([["VISITOR", 30]], { isSpam: true });
  await chat([["VISITOR", 30]], { snoozedUntil: ago(-60) });
  await chat([["SYSTEM", 30]]);
  assert.deepEqual(await waits(ann), []);
  const back = await chat([["VISITOR", 30]], { snoozedUntil: ago(1) });
  assert.deepEqual(
    (await waits(ann)).map((row) => row.id),
    [back],
  );
  await clear();
});

test("what the chatbot answered is not a wait, but a visitor it handed over is", async () => {
  await chat([
    ["VISITOR", 60],
    ["BOT", 59],
    ["VISITOR", 30, "I want a person"],
    ["BOT", 29],
    ["SYSTEM", 28],
  ]);
  const [row] = await waits(ann);
  assert.deepEqual([row!.since, row!.message], [ago(30).toISOString(), "I want a person"]);
  await clear();
});

test("someone with a lead and a conversation is one row, and a reply in the conversation answers both", async () => {
  const leadId = await createRecord(ann, DEFINITIONS.leads, { name: "Priya Raman", email: `${stamp()}@example.test` });
  await systemDb().lead.update({ where: { id: leadId }, data: { createdAt: ago(70) } });
  const id = await chat([["VISITOR", 75]], { leadId });
  const [row, ...rest] = await waits(ann);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [row!.type, row!.id, row!.ticketId, [...row!.why].sort(), row!.since],
    ["lead", leadId, id, ["conversation", "lead"], ago(75).toISOString()],
  );
  await systemDb().supportMessage.create({
    data: {
      ...{ workspaceId: workspace, websiteId: tenant.websiteId, ticketId: id, authorType: "AGENT" as const },
      ...{ body: "Yes, it is.", createdAt: ago(5) },
    },
  });
  assert.deepEqual(await waits(ann), []);
  await clear();
});

test("a conversation linked to a person this colleague may not open still waits under its own name", async () => {
  const leadId = await createRecord(bob, DEFINITIONS.leads, { name: "Hidden Person", email: `${stamp()}@example.test` });
  await chat([["VISITOR", 20]], { leadId, requesterName: "Visitor" });
  const rows = await waits(ann);
  assert.deepEqual(
    rows.map((row) => [row.type, row.name]),
    [["conversation", "Visitor"]],
  );
  await clear();
});

test("without a support level conversations are not listed", async () => {
  await chat([["VISITOR", 20]], { assigneeId: cat.access.userId });
  assert.deepEqual(await waits(cat), []);
});
