import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { RoleRules } from "@/lib/access/permissions";
import { closeDb, systemDb } from "@/lib/db";
import { readHistory } from "@/lib/history/read";
import { DEFINITIONS } from "@/lib/records/definitions";
import {
  bulkChange,
  createRecord,
  deleteRecord,
  exportRecords,
  getRecord,
  listRecords,
  recordHistory,
  updateRecord,
} from "@/lib/records/engine";
import { searchRecords } from "@/lib/search/records";
import { contextOf, makePerson, makeRole, makeTeam, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const leads = DEFINITIONS.leads;
const rights = (level: "own" | "team" | "all") => ({ create: true, read: level, edit: level, delete: level, stream: level });
const agent: RoleRules = {
  records: { lead: rights("own") },
  permissions: { export: true, massUpdate: true, assign: "team" },
  fields: { lead: { email: { read: false, edit: false }, budget: { edit: false } } },
};

let workspace = "";
let other = "";
let admin = "";
let anna = "";
let ben = "";
let lee = "";
let hidden = "";
let own = "";
const status = (code: number) => (error: unknown) => (error as { status?: number }).status === code;
const as = (user: string) => contextOf(user, workspace);

before(async () => {
  workspace = await makeWorkspace("Records", { country: "US" });
  other = await makeWorkspace("Elsewhere", { country: "US" });
  const role = await makeRole(workspace, "Own leads", agent);
  const leadRole = await makeRole(workspace, "Team leads", { records: { lead: rights("team") }, permissions: {}, fields: {} });
  admin = await makePerson(workspace, "ADMIN", { name: "Ada Admin" });
  anna = await makePerson(workspace, "REGULAR", { name: "Anna Agent", roleIds: [role] });
  ben = await makePerson(workspace, "REGULAR", { name: "Ben Agent", roleIds: [role] });
  lee = await makePerson(workspace, "REGULAR", { name: "Lee Lead", roleIds: [leadRole] });
  await makeTeam(workspace, "North", [ben, lee]);
  const boss = await as(admin);
  hidden = await createRecord(boss, leads, {
    name: "Hidden Harriet",
    phone: "(305) 555-0199",
    email: "harriet@example.com",
    budget: "900000",
    assignedToId: ben,
    teamIds: (await as(ben)).access.teamIds,
  });
  own = await createRecord(boss, leads, {
    name: "Own Oscar",
    phone: "305 555 0100",
    email: "oscar@example.com",
    budget: "450000",
    assignedToId: anna,
  });
});
after(async () => {
  await removeWorkspaces(workspace, other);
  await closeDb();
});

const namesOf = async (user: string, query = {}) => (await listRecords(await as(user), leads, query)).rows.map((row) => row.name);

test("list and filter show only what the level allows", async () => {
  assert.deepEqual(await namesOf(anna), ["Own Oscar"]);
  assert.deepEqual(await namesOf(anna, { filters: { assignedToId: ben } }), []);
  assert.deepEqual(await namesOf(lee), ["Hidden Harriet"]);
  assert.equal((await namesOf(admin)).length, 2);
});

test("sort and filter by a refused field are refused", async () => {
  await assert.rejects(namesOf(anna, { sort: "email" }), status(403));
  assert.deepEqual(await namesOf(anna, { sort: "budget", dir: "asc" }), ["Own Oscar"]);
});

test("search finds neither hidden records nor hidden fields", async () => {
  assert.deepEqual(await namesOf(anna, { q: "harriet" }), []);
  assert.deepEqual(await namesOf(anna, { q: "0199" }), []);
  assert.deepEqual(await namesOf(anna, { q: "oscar@example" }), []);
  assert.deepEqual(await namesOf(anna, { q: "(305) 555-01" }), ["Own Oscar"]);
  assert.deepEqual(await namesOf(admin, { q: "harriet@" }), ["Hidden Harriet"]);
});

test("a hidden record is not found, a refused field is absent", async () => {
  const context = await as(anna);
  await assert.rejects(getRecord(context, leads, hidden), status(404));
  await assert.rejects(getRecord(context, leads, "no-such-id"), status(404));
  await assert.rejects(updateRecord(context, leads, hidden, { name: "x" }), status(404));
  await assert.rejects(deleteRecord(context, leads, hidden), status(404));
  const view = await getRecord(context, leads, own);
  assert.equal(view.values.budget, "450000");
  assert.ok(!("email" in view.values));
  await assert.rejects(updateRecord(context, leads, own, { email: "new@example.com" }), status(403));
  await assert.rejects(updateRecord(context, leads, own, { budget: "1" }), status(403));
});

test("export holds only readable records and fields, and is recorded", async () => {
  const csv = await exportRecords(await as(anna), leads, { ids: [own, hidden] });
  assert.match(csv, /Own Oscar/);
  assert.doesNotMatch(csv, /Harriet|oscar@|email/);
  await assert.rejects(exportRecords(await as(lee), leads, {}), status(403));
  assert.equal(await systemDb().changeEntry.count({ where: { workspaceId: workspace, action: "exported" } }), 1);
});

test("bulk actions leave hidden records alone", async () => {
  const context = await as(anna);
  assert.deepEqual(await bulkChange(context, leads, { ids: [own, hidden], action: "tag", value: "hot" }), {
    done: 1,
    refused: 1,
  });
  await assert.rejects(bulkChange(context, leads, { ids: [own], action: "assign", value: admin }), status(403));
  const kept = await systemDb().lead.findUnique({ where: { id: hidden } });
  assert.deepEqual(kept?.tags, []);
});

test("assigning outside one's reach is refused, a collaborator may read and not edit", async () => {
  await assert.rejects(updateRecord(await as(anna), leads, own, { assignedToId: ben }), status(403));
  await updateRecord(await as(anna), leads, own, { collaboratorIds: [ben] });
  const view = await getRecord(await as(ben), leads, own);
  assert.deepEqual(view.can, { edit: false, delete: false, history: true });
});

test("create, edit, assign and delete are recorded with names", async () => {
  const boss = await as(admin);
  const id = await createRecord(boss, leads, { name: "Temp Tia", email: "Tia@Example.com" });
  await updateRecord(boss, leads, id, { status: "CONTACTED" });
  await updateRecord(boss, leads, id, { assignedToId: anna });
  await deleteRecord(boss, leads, id);
  const entries = await systemDb().changeEntry.findMany({ where: { recordId: id }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(
    entries.map((entry) => entry.action),
    ["created", "updated", "assigned", "deleted"],
  );
  assert.deepEqual((entries[2].changes as Record<string, unknown>).assignedTo, { from: "Ada Admin", to: "Anna Agent" });
});

test("what someone just created they may delete, and a workspace cannot see another's records", async () => {
  const role = await makeRole(workspace, "No delete", {
    records: { lead: { ...rights("own"), delete: "no" } },
    permissions: {},
    fields: {},
  });
  const cara = await makePerson(workspace, "REGULAR", { roleIds: [role] });
  const id = await createRecord(await as(cara), leads, { name: "Twice Ted", phone: "3055550111" });
  await systemDb().lead.update({ where: { id }, data: { createdAt: new Date(Date.now() - 48 * 3_600_000) } });
  await assert.rejects(deleteRecord(await as(cara), leads, id), status(403));
  await systemDb().lead.update({ where: { id }, data: { createdAt: new Date() } });
  await deleteRecord(await as(cara), leads, id);
  const stranger = await contextOf(await makePerson(other, "ADMIN"), other);
  await assert.rejects(getRecord(stranger, leads, own), status(404));
});

test("forms get the same answers as the server", async () => {
  await assert.rejects(createRecord(await as(admin), leads, { name: "" }), (error: unknown) => {
    const fields = (error as { details: { fields: Record<string, string> } }).details.fields;
    return Boolean(fields.name && fields.phone);
  });
});

test("quick search and history hide the same records and fields", async () => {
  const anaContext = await as(anna);
  assert.deepEqual(await searchRecords(anaContext, "Harriet"), []);
  assert.deepEqual(await searchRecords(anaContext, "0199"), []);
  assert.deepEqual(await searchRecords(anaContext, "oscar@"), []);
  assert.deepEqual(
    (await searchRecords(anaContext, "Oscar")).map((found) => [found.label, found.href]),
    [["Own Oscar", `/leads/${own}`]],
  );
  await assert.rejects(recordHistory(anaContext, leads, hidden), status(404));
  const history = await recordHistory(anaContext, leads, own);
  assert.ok(history.entries.length > 0);
  assert.ok(history.entries.every((entry) => !("email" in entry.changes)));
  const whole = await readHistory(anaContext.db, anaContext.access, { recordId: own });
  assert.ok(whole.entries.every((entry) => !("email" in entry.changes)));
});

test("a form sends every field, empty ones included", async () => {
  const boss = await as(admin);
  const empty = { email: "", wants: "", budget: "", areas: "", timeline: "", source: "", message: "", tags: "" };
  const id = await createRecord(boss, leads, { name: "Form Fay", phone: "3055550142", status: "NEW", ...empty });
  await updateRecord(boss, leads, id, { source: "website" });
  await updateRecord(boss, leads, id, { source: "" });
  assert.equal((await getRecord(boss, leads, id)).values.source, "manual");
});
