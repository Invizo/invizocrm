import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { closeDb, systemDb, workspaceTx } from "@/lib/db";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord, getRecord, updateRecord } from "@/lib/records/engine";
import { addOutsideLead, agentForLead, convertLead, saveLeadRules } from "@/lib/records/leads";
import { listNotifications, markRead } from "@/lib/records/notifications";
import { addNote } from "@/lib/records/timeline";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const { leads, contacts } = DEFINITIONS;
let workspace = "";
let boss: CrmContext;
let ann = "";
let bob = "";
let gone = "";
const code = (wanted: string) => (error: unknown) => (error as { code?: string }).code === wanted;
const pick = (input: { propertyAgentId?: string; areas?: string[] } = {}) =>
  workspaceTx(workspace, (db) => agentForLead(db, { areas: [], ...input }));

before(async () => {
  workspace = await makeWorkspace("Leads", { country: "US" });
  const role = await makeRole(workspace, "Agent");
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada" }), workspace);
  ann = await makePerson(workspace, "REGULAR", { name: "Ann", roleIds: [role] });
  bob = await makePerson(workspace, "REGULAR", { name: "Bob", roleIds: [role] });
  gone = await makePerson(workspace, "REGULAR", { name: "Gone", roleIds: [role] });
  await systemDb().membership.updateMany({ where: { userId: gone }, data: { deactivatedAt: new Date() } });
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeDb();
});

test("without a rule nobody gets the lead, and the property's agent comes first", async () => {
  assert.equal(await pick(), null);
  assert.equal(await pick({ propertyAgentId: ann }), ann);
});

test("agents take turns, inactive ones are passed over, also for a property", async () => {
  await saveLeadRules(boss, { rule: "NEXT_IN_TURN", agentIds: [ann, gone, bob], areas: {} });
  assert.equal(await pick({ propertyAgentId: gone }), ann);
  assert.deepEqual([await pick(), await pick(), await pick()], [bob, ann, bob]);
  const both = await Promise.all([pick(), pick()]);
  assert.deepEqual(both.sort(), [ann, bob].sort());
});

test("the area decides", async () => {
  await saveLeadRules(boss, { rule: "BY_AREA", agentIds: [], areas: { Brickell: bob, Wynwood: gone } });
  assert.equal(await pick({ areas: ["brickell"] }), bob);
  assert.equal(await pick({ areas: ["Wynwood"] }), null);
  assert.equal(await pick({ areas: ["Nowhere"] }), null);
});

test("a lead from outside is assigned and its agent is told", async () => {
  const visitor = { kind: "VISITOR" as const, id: null, name: "Website" };
  const made = await workspaceTx(workspace, (db) =>
    addOutsideLead(db, { id: workspace, country: "US" }, visitor, {
      values: { name: "Vic Visitor", phone: "305 555 0123", areas: "Brickell", source: "chat" },
    }),
  );
  assert.equal(made.assignedToId, bob);
  const context = await contextOf(bob, workspace);
  const { unread, items } = await listNotifications(context);
  assert.equal(unread, 1);
  assert.deepEqual([items[0].kind, items[0].recordLabel, items[0].by], ["assigned", "Vic Visitor", "Website"]);
  await markRead(context);
  assert.equal((await listNotifications(context)).unread, 0);
});

test("assigning tells the other person, not oneself", async () => {
  const id = await createRecord(boss, leads, { name: "Self", phone: "3055550124" });
  assert.equal((await listNotifications(boss)).unread, 0);
  await updateRecord(boss, leads, id, { assignedToId: ann });
  assert.equal((await listNotifications(await contextOf(ann, workspace))).items[0].recordLabel, "Self");
});

test("converting offers the contact that exists, and the lead points to it", async () => {
  const known = await createRecord(boss, contacts, { name: "Kim Known", emails: "kim@example.com" });
  const id = await createRecord(boss, leads, { name: "Kim K", email: "KIM@example.com", phone: "3055550125", wants: "SELL" });
  await addNote(boss, leads, id, { text: "Wants to move in May", mentionIds: [] });
  await assert.rejects(convertLead(boss, id, {}), code("contact_exists"));
  assert.deepEqual(await convertLead(boss, id, { contactId: known }), { contactId: known });
  const { values } = await getRecord(boss, contacts, known);
  assert.deepEqual(values.phones, ["+13055550125"]);
  assert.deepEqual(values.types, ["seller"]);
  assert.equal((await getRecord(boss, leads, id)).values.status, "CONVERTED");
  assert.deepEqual(await convertLead(boss, id, { contactId: null }), { contactId: known }, "a second click changes nothing");
});

test("converting without a match creates the contact", async () => {
  const id = await createRecord(boss, leads, { name: "New Ned", phone: "3055550126", wants: "BUY" });
  const { contactId } = await convertLead(boss, id, {});
  const contact = await getRecord(boss, contacts, contactId);
  assert.deepEqual([contact.name, contact.values.phones, contact.values.types], ["New Ned", ["+13055550126"], ["buyer"]]);
});
