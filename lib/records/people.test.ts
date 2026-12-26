import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { closeDb } from "@/lib/db";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord, getRecord, listRecords, relatedRecords, updateRecord } from "@/lib/records/engine";
import { checkRecord } from "@/lib/records/values";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const { contacts, companies } = DEFINITIONS;
let workspace = "";
let boss: CrmContext;

before(async () => {
  workspace = await makeWorkspace("People", { country: "US" });
  boss = await contextOf(await makePerson(workspace, "ADMIN"), workspace);
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeDb();
});

test("a contact keeps several emails and phones in international form", async () => {
  const id = await createRecord(boss, contacts, {
    name: "Ana Lopez",
    phones: "(305) 555-0100, +44 20 7946 0018",
    emails: "Ana@Example.com; ana.work@example.com",
    types: ["seller", "buyer"],
  });
  const { values } = await getRecord(boss, contacts, id);
  assert.deepEqual(values.phones, ["+13055550100", "+442079460018"]);
  assert.deepEqual(values.emails, ["ana@example.com", "ana.work@example.com"]);
  assert.deepEqual(values.types, ["seller", "buyer"]);
  for (const q of ["work@exam", "7946 0018", "ana lo"]) assert.equal((await listRecords(boss, contacts, { q })).total, 1, q);
});

test("the form and the server refuse the same values", async () => {
  const inputs = [
    { name: "", phones: "abc" },
    { name: "A", emails: "not-an-email" },
    { name: "A", types: ["wizard"] },
    { name: "x".repeat(300) },
  ];
  for (const input of inputs) {
    const form = checkRecord(contacts, input, "US").errors;
    assert.ok(Object.keys(form).length > 0);
    await assert.rejects(createRecord(boss, contacts, input), (error: unknown) => {
      assert.deepEqual((error as { details: { fields: object } }).details.fields, form);
      return true;
    });
  }
});

test("a company shows its people, and unknown companies are refused", async () => {
  const company = await createRecord(boss, companies, { name: "Harbour Law", kind: "law_firm" });
  const person = await createRecord(boss, contacts, { name: "Lia Law", companyIds: [company] });
  assert.deepEqual((await getRecord(boss, contacts, person)).links, { companyIds: [{ id: company, name: "Harbour Law" }] });
  assert.deepEqual((await relatedRecords(boss, companies, company))[0].records, [{ id: person, name: "Lia Law" }]);
  await assert.rejects(updateRecord(boss, contacts, person, { companyIds: ["nope"] }), /not found/);
});
