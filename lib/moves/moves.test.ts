import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { closeDb, workspaceDb, workspaceTx } from "@/lib/db";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { addFile, changeMove, changeFile, dropMove, readMoves, runMove, startMove, tryMove, undoMove } from "@/lib/moves/moves";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { mayContact } from "@/lib/records/consent";
import { createRecord, updateRecord } from "@/lib/records/engine";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

let boss: CrmContext;
let other: CrmContext;
let agent: CrmContext;
const file = (name: string, lines: string[]) => ({ name, bytes: new TextEncoder().encode(lines.join("\n")) });
const companies = file("companies.csv", ["Record ID,Company name,Website URL", "900,Harbour Homes,example.com"]);
const contacts = file("contacts.csv", [
  "Record ID,First Name,Last Name,Email,Associated Company IDs,Unsubscribed from all email,Favourite color",
  "1,Mira,Stone,mira@moves.example,900,,blue",
  "2,Joao,Reis,joao@moves.example,,true,",
  "3,Known,Person,known@moves.example,,true,",
  "4,Bad,Address,not an address,,,",
]);
const deals = file("deals.csv", [
  "Record ID,Deal Name,Deal Stage,Amount,Associated Contact IDs",
  "70,Harbour Street 4,Unknown stage,250000,1;2",
  "71,Mill Lane 9,Unknown stage,180000,55",
]);

before(async () => {
  const workspace = await makeWorkspace("Moves");
  boss = await contextOf(await makePerson(workspace, "ADMIN"), workspace);
  agent = await contextOf(await makePerson(workspace), workspace);
  await workspaceTx(workspace, (db) => addStartingPipelines(db, workspace));
  const second = await makeWorkspace("Moves elsewhere");
  other = await contextOf(await makePerson(second, "ADMIN"), second);
});
after(async () => {
  await removeWorkspaces();
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("a move is tried without saving, runs once, takes over opt-outs, sends nothing and can be undone", async () => {
  const db = workspaceDb(boss.workspaceId);
  const known = await createRecord(boss, DEFINITIONS.contacts, { name: "Known Person", emails: ["known@moves.example"] });
  const { id } = await startMove(boss);
  // Deals first: the order of the files does not matter.
  await addFile(boss, id, deals);
  await addFile(boss, id, contacts);
  let report = await tryMove(boss, id);
  assert.deepEqual(report.waitingFor, ["companies"]);
  await addFile(boss, id, companies);
  const draft = (await readMoves(boss)).draft!;
  assert.deepEqual(
    draft.files.map((entry) => [entry.kind, entry.product]),
    [
      ["companies", "hubspot"],
      ["contacts", "hubspot"],
      ["deals", "hubspot"],
    ],
  );
  assert.equal(draft.files[1].columns.find((column) => column.heading === "Favourite color")?.field, null, "nothing is guessed");
  const stage = (await readMoves(boss)).stages[0].id;
  await changeMove(boss, id, { stages: { "Unknown stage": stage } });
  report = await tryMove(boss, id);
  assert.deepEqual(
    report.kinds.map(({ kind, create, known: here, refused }) => [kind, create, here, refused]),
    [
      ["companies", 1, 0, 0],
      ["contacts", 2, 1, 1],
      ["deals", 2, 0, 0],
    ],
  );
  assert.deepEqual([report.missingTotal, report.missing[0].number, report.optOuts], [1, "55", 2]);
  assert.equal(await db.contact.count(), 1, "the trial saves nothing");
  assert.equal(await db.blockedAddress.count(), 0);

  await assert.rejects(runMove(boss, id), { code: "links_missing" });
  await changeMove(boss, id, { withoutLinks: true });
  const signals = await db.ruleSignal.count();
  const [first, second] = await Promise.allSettled([runMove(boss, id), runMove(boss, id)]);
  assert.deepEqual([first.status, second.status].sort(), ["fulfilled", "rejected"], "one run only");
  assert.deepEqual([await db.contact.count(), await db.company.count(), await db.deal.count()], [3, 1, 2]);
  assert.deepEqual([await db.ruleSignal.count(), await db.outboxMessage.count()], [signals, 0], "no rule and no message");
  const mira = await db.contact.findFirstOrThrow({ where: { name: "Mira Stone" } });
  assert.equal(mira.companyIds.length, 1);
  assert.equal(await db.dealContact.count(), 2);
  assert.equal(await mayContact(db as never, "EMAIL", "joao@moves.example"), false);
  assert.equal(await mayContact(db as never, "EMAIL", "known@moves.example"), false, "also for somebody who was here");
  assert.equal(await db.consent.count({ where: { allowed: true } }), 0);

  await updateRecord(boss, DEFINITIONS.contacts, mira.id, { address: "Harbour Street 1" });
  const undone = await undoMove(boss, id);
  assert.deepEqual(undone.kept.map((entry) => entry.name).sort(), ["Harbour Homes", "Mira Stone"]);
  assert.ok(await db.contact.findFirst({ where: { id: known } }));
  assert.equal(await db.deal.count(), 0);
  assert.equal(await mayContact(db as never, "EMAIL", "joao@moves.example"), false, "the no stays");
  await assert.rejects(undoMove(boss, id), { code: "not_done" });
});

test("a plain table is matched by its headings, and a status in foreign words stays out", async () => {
  const { id } = await startMove(boss);
  await addFile(boss, id, file("a.csv", ["ID,Company name,Phone", "CO-1,Bayline,+13055550142"]));
  await addFile(boss, id, file("b.csv", ["Name,Wants,Budget", "Leo Martins,BUY,700000"]));
  await addFile(
    boss,
    id,
    file("c.csv", ["Name,Price,Year built,Interior size,Status", "8 Chapel Lane,689000,1987,2150,Under offer"]),
  );
  await addFile(boss, id, file("d.csv", ["Deal name,Stage,Close on", "Sale of 8 Chapel Lane,Sold,2027-03-12"]));
  await addFile(boss, id, file("e.csv", ["Name,Price,Status", "31 Market Row,398000,For sale"]));
  const found = (await readMoves(boss)).draft!.files.map((entry) => [
    entry.fileName,
    entry.kind,
    entry.columns.map((c) => c.field),
  ]);
  assert.deepEqual(found.sort(), [
    ["a.csv", "companies", ["oldId", "name", "phones"]],
    ["b.csv", "leads", ["name", "wants", "budget"]],
    ["c.csv", "properties", ["name", "price", "yearBuilt", "interiorSize", "status"]],
    ["d.csv", "deals", ["name", "stage", "closeOn"]],
    ["e.csv", "properties", ["name", "price", null]],
  ]);
  await dropMove(boss, id);
});

test("moving in belongs to the people who manage the workspace, and to their own workspace", async () => {
  const { id } = await startMove(boss);
  const added = await addFile(boss, id, contacts);
  await assert.rejects(startMove(agent), { status: 403 });
  await assert.rejects(readMoves(agent), { status: 403 });
  for (const work of [
    () => tryMove(other, id),
    () => runMove(other, id),
    () => undoMove(other, id),
    () => changeFile(other, id, added.id, { kind: "leads" }),
  ])
    await assert.rejects(work(), { status: 404 });
});
