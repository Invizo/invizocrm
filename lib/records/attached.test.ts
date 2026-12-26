import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { closeDb, systemDb, workspaceTx } from "@/lib/db";
import { ensureBuckets, objectSize, putObject } from "@/lib/files/storage";
import { consentOf, mailPerson, mayContact, setConsent, writeConsent } from "@/lib/records/consent";
import { DEFINITIONS } from "@/lib/records/definitions";
import { findDuplicates, mergeContacts } from "@/lib/records/duplicates";
import { createRecord, findReadable, getRecord, updateRecord } from "@/lib/records/engine";
import { erasePerson } from "@/lib/records/erase";
import { convertLead } from "@/lib/records/leads";
import { listNotifications } from "@/lib/records/notifications";
import { addNote, readTimeline } from "@/lib/records/timeline";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces, stamp } from "@/tests/support/people";

const { leads, contacts } = DEFINITIONS;
let workspace = "";
let boss: CrmContext;
const status = (wanted: number) => (error: unknown) => (error as { status?: number }).status === wanted;

before(async () => {
  await ensureBuckets();
  workspace = await makeWorkspace("Attached", { country: "US" });
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada" }), workspace);
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeDb();
});

async function storedFile(recordType: string, recordId: string): Promise<string> {
  const key = `files/test-${stamp()}`;
  await putObject("PRIVATE", key, Buffer.from("contract"), "text/plain");
  await systemDb().file.create({
    data: {
      workspaceId: workspace,
      visibility: "PRIVATE",
      status: "READY",
      key,
      name: "a.txt",
      size: 8,
      mime: "text/plain",
      recordType,
      recordId,
    },
  });
  return key;
}

test("the same number in another format is found before saving", async () => {
  const id = await createRecord(boss, contacts, { name: "Dora Double", phones: "(305) 555-0100" });
  const found = await findDuplicates(boss, { emails: [], phones: ["+1 305 555 0100"] });
  assert.deepEqual(found, [{ slug: "contacts", id, name: "Dora Double", through: "+13055550100" }]);
  assert.deepEqual(await findDuplicates(boss, { emails: [], phones: ["+1 305 555 0100"], exceptId: id }), []);
});

test("a merge keeps everything linked to either contact", async () => {
  const keep = await createRecord(boss, contacts, { name: "Mia M", phones: "3055550201", emails: "mia@example.com" });
  const other = await createRecord(boss, contacts, { name: "Mia Moreno", phones: "3055550202", address: "12 Elm St" });
  for (const [index, contactId] of [keep, other].entries()) {
    const lead = await createRecord(boss, leads, { name: `Lead ${index}`, phone: `305555021${index}` });
    await convertLead(boss, lead, { contactId });
    await addNote(boss, contacts, contactId, { text: `Note ${index}`, mentionIds: [] });
    await storedFile("contact", contactId);
  }
  await updateRecord(boss, contacts, other, { address: "14 Elm St" });
  const count = async (id: string) => {
    const { entries } = await readTimeline(boss, contacts, id);
    const of = (kind: string) => entries.filter((entry) => entry.kind === kind).length;
    return {
      notes: of("note"),
      files: of("file"),
      changes: of("change"),
      leads: await systemDb().lead.count({ where: { contactId: id } }),
    };
  };
  const [a, b] = [await count(keep), await count(other)];
  await mergeContacts(boss, keep, other, ["name"]);
  const merged = await count(keep);
  assert.deepEqual(merged, {
    notes: a.notes + b.notes,
    files: a.files + b.files,
    changes: a.changes + b.changes + 1,
    leads: a.leads + b.leads,
  });
  const { name, values } = await getRecord(boss, contacts, keep);
  assert.deepEqual([name, values.address], ["Mia Moreno", "14 Elm St"]);
  assert.equal((values.phones as string[]).length, 4);
  await assert.rejects(getRecord(boss, contacts, other), status(404));
});

test("a withdrawal blocks sending in the same request, from any record", async () => {
  const id = await createRecord(boss, contacts, { name: "Stu Stop", emails: "stu@example.com", phones: "3055550301" });
  const mail = { to: "Stu@example.com", subject: "Hi", html: "Hi", text: "Hi" };
  await assert.rejects(
    workspaceTx(workspace, async (db) => {
      const row = await findReadable(db, boss.access, contacts, id);
      await writeConsent(db, boss, contacts, row, { channel: "EMAIL", allowed: false, source: "Email reply" });
      await mailPerson(db, workspace, mail, { purpose: "written", by: boss.actor });
    }),
    status(409),
  );
  await setConsent(boss, contacts, id, {
    channel: "AI_CALL",
    allowed: true,
    source: "Website form",
    wording: "I agree to automated calls.",
  });
  assert.equal(await workspaceTx(workspace, (db) => mayContact(db, "AI_CALL", "+13055550301")), true);
  await setConsent(boss, contacts, id, { channel: "CALL", allowed: false, source: "Phone call" });
  await createRecord(boss, leads, { name: "Same number", phone: "+1 305 555 0301" });
  for (const channel of ["CALL", "AI_CALL"] as const)
    assert.equal(await workspaceTx(workspace, (db) => mayContact(db, channel, "+13055550301")), false, channel);
  const states = await consentOf(boss, contacts, id);
  assert.deepEqual(
    states.map((state) => [state.channel, state.allowed]),
    [
      ["EMAIL", null],
      ["CALL", false],
      ["AI_CALL", false],
      ["TEXT", null],
      ["WHATSAPP", null],
    ],
  );
});

test("nobody gets an automated call without having agreed", async () => {
  assert.equal(await workspaceTx(workspace, (db) => mayContact(db, "AI_CALL", "+13055559999")), false);
  assert.equal(await workspaceTx(workspace, (db) => mayContact(db, "EMAIL", "new@example.com")), true);
});

test("changes and notes come in order, and a mention tells only someone who may see the record", async () => {
  const role = await makeRole(workspace, "Agent");
  const eve = await makePerson(workspace, "REGULAR", { name: "Eve", roleIds: [role] });
  const id = await createRecord(boss, leads, { name: "Tim Line", phone: "3055550401" });
  await updateRecord(boss, leads, id, { status: "CONTACTED" });
  await assert.rejects(addNote(boss, leads, id, { text: "@Eve look", mentionIds: [eve] }), status(422));
  await updateRecord(boss, leads, id, { collaboratorIds: [eve] });
  await addNote(boss, leads, id, { text: "@Eve look", mentionIds: [eve] });
  await updateRecord(boss, leads, id, { status: "QUALIFIED" });
  const { entries } = await readTimeline(boss, leads, id);
  assert.deepEqual(
    entries.map((entry) => (entry.kind === "change" ? (entry.changes.status?.to ?? entry.action) : entry.kind)),
    ["QUALIFIED", "note", "updated", "CONTACTED", "created"].map((value) => value),
  );
  const told = await listNotifications(await contextOf(eve, workspace));
  assert.deepEqual([told.items[0].kind, told.items[0].recordLabel], ["mentioned", "Tim Line"]);
});

test("after erasing, neither the database nor storage holds anything of the person", async () => {
  const marks = ["Zelda Quux", "zelda.quux@example.com", "+13055550777", "Zelda likes tall ceilings", "9 Quux Lane"];
  const lead = await createRecord(boss, leads, { name: marks[0], email: marks[1], phone: marks[2], message: marks[3] });
  await addNote(boss, leads, lead, { text: marks[3], mentionIds: [] });
  const { contactId } = await convertLead(boss, lead, {});
  await updateRecord(boss, contacts, contactId, { address: marks[4] });
  await setConsent(boss, contacts, contactId, { channel: "CALL", allowed: false, source: marks[3] });
  const keys = [await storedFile("lead", lead), await storedFile("contact", contactId)];
  await systemDb().import.create({
    data: {
      workspaceId: workspace,
      recordType: "contact",
      fileName: "x.csv",
      createdById: boss.access.userId,
      created: 0,
      headers: ["Phone", "(305) 555-0777"],
      refused: [
        { row: 2, reason: "x", cells: [marks[0], "bad"] },
        { row: 3, reason: "x", cells: ["Z. Q.", "(305) 555-0777"] },
        { row: 4, reason: "x", cells: ["Someone Else", "(305) 555-0888"] },
      ],
    },
  });
  await systemDb().failedJob.create({
    data: { workspaceId: workspace, queue: "q", name: "n", jobId: stamp(), data: { to: marks[1] }, error: "x", attempts: 1 },
  });
  await erasePerson(boss, contacts, contactId);

  const tables = await systemDb().$queryRaw<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'workspaceId'`;
  assert.ok(tables.length > 15);
  for (const { name } of tables)
    for (const mark of marks) {
      const [{ hits }] = await systemDb().$queryRawUnsafe<{ hits: number }[]>(
        `SELECT count(*)::int AS hits FROM "${name}" t WHERE "workspaceId" = $1 AND strpos(lower(t::text), lower($2)) > 0`,
        workspace,
        mark,
      );
      assert.equal(hits, 0, `${name} still holds "${mark}"`);
    }
  const left = await systemDb().import.findFirstOrThrow({ where: { workspaceId: workspace } });
  assert.deepEqual(
    (left.refused as { row: number }[]).map((entry) => entry.row),
    [4],
    "matched by phone in another format",
  );
  assert.deepEqual(left.headers, []);
  for (const key of keys) assert.equal(await objectSize("PRIVATE", key), null);
  assert.equal(await systemDb().changeEntry.count({ where: { recordId: contactId, action: "erased" } }), 1);
});

test("erasing needs its own permission", async () => {
  const role = await makeRole(workspace, "Agent");
  const agent = await contextOf(await makePerson(workspace, "REGULAR", { roleIds: [role] }), workspace);
  const id = await createRecord(agent, contacts, { name: "Kept" });
  await assert.rejects(erasePerson(agent, contacts, id), status(403));
});
