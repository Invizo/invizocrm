import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { closeDb, systemDb } from "@/lib/db";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord, exportRecords, listRecords, updateRecord } from "@/lib/records/engine";
import { listImports, parseCsv, previewImport, refusedCsv, runImport, undoImport } from "@/lib/records/import";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const { contacts } = DEFINITIONS;
let workspace = "";
let boss: CrmContext;
const status = (wanted: number) => (error: unknown) => (error as { status?: number }).status === wanted;
const bad = new Set([20, 90, 150]);
const lines = Array.from(
  { length: 200 },
  (_, i) => `"Person ${i}, Jr.",305555${String(1000 + i)},${bad.has(i) ? "not an email" : `p${i}@example.com`},Buyer`,
);
const file = { name: "people.csv", bytes: Buffer.from(`Full name,Mobile,E-mail,Type\r\n${lines.join("\r\n")}`) };

before(async () => {
  workspace = await makeWorkspace("Import", { country: "US" });
  boss = await contextOf(await makePerson(workspace, "ADMIN"), workspace);
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeDb();
});

test("csv with quotes, line breaks and semicolons", () => {
  assert.deepEqual(parseCsv('a;b\n"x;""y""";"two\nlines"\n\n'), [
    ["a", "b"],
    ['x;"y"', "two\nlines"],
  ]);
});

test("200 rows with 3 errors: preview, import, refused rows, undo", async () => {
  const preview = await previewImport(boss, contacts, file, ["name", "phones", "emails", "types"]);
  assert.deepEqual([preview.ready, preview.refusedTotal, preview.duplicates], [197, 3, 0]);
  assert.deepEqual((await previewImport(boss, contacts, file)).mapping, ["name", "phones", "emails", "types"]);
  assert.equal((await listRecords(boss, contacts, {})).total, 0, "a preview saves nothing");

  const run = await runImport(boss, contacts, file, preview.mapping, true);
  assert.deepEqual([run.created, run.refused], [197, 3]);
  assert.equal((await listRecords(boss, contacts, { filters: { types: "buyer" } })).total, 197);
  const refused = (await refusedCsv(boss, run.id)).split("\r\n");
  assert.equal(refused.length, 4);
  assert.equal(refused[0], "row,reason,Full name,Mobile,E-mail,Type");
  const corrected = refused.join("\r\n").replaceAll("not an email,", "fixed@example.com,");
  const second = await previewImport(boss, contacts, { name: "fixed.csv", bytes: Buffer.from(corrected) });
  assert.deepEqual(second.mapping, [null, null, "name", "phones", "emails", "types"], "the file can be imported again");
  assert.match(refused[1], /^22,.*not an email.*Person 20, Jr\./);

  const again = await runImport(boss, contacts, file, preview.mapping, true);
  assert.equal(again.created, 0, "known people are skipped");

  const [changed] = (await listRecords(boss, contacts, { q: "Person 7," })).rows;
  await updateRecord(boss, contacts, changed.id, { address: "1 New St" });
  const undone = await undoImport(boss, run.id);
  assert.deepEqual([undone.removed, undone.kept], [196, [{ id: changed.id, name: "Person 7, Jr." }]]);
  await assert.rejects(undoImport(boss, run.id), status(409));
  assert.equal((await listImports(boss)).length, 2);
  assert.equal(await systemDb().changeEntry.count({ where: { workspaceId: workspace, action: "import_undone" } }), 1);
});

test("an Excel file reads the same", async () => {
  const bytes = readFileSync("tests/fixtures/contacts.xlsx");
  const preview = await previewImport(boss, contacts, { name: "contacts.xlsx", bytes });
  assert.deepEqual([preview.mapping, preview.ready], [["name", "phones", "emails"], 1]);
  await assert.rejects(previewImport(boss, contacts, { name: "x.xlsx", bytes: Buffer.from("no") }), status(422));
});

test("import needs its permission and export leaves out refused fields", async () => {
  const role = await makeRole(workspace, "Exporter", {
    records: { contact: { create: true, read: "all", edit: "all", delete: "no", stream: "all" } },
    permissions: { export: true },
    fields: { contact: { emails: { read: false, edit: false } } },
  });
  const person = await contextOf(await makePerson(workspace, "REGULAR", { roleIds: [role] }), workspace);
  await assert.rejects(previewImport(person, contacts, file), status(403));
  await createRecord(boss, contacts, { name: "=Formula", emails: "secret@example.com" });
  const csv = await exportRecords(person, contacts, {});
  assert.doesNotMatch(csv, /secret|emails/);
  assert.match(csv, /'=Formula/);
});
