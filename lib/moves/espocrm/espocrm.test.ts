import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { closeDb, systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { addStartingPipelines } from "@/lib/deals/pipelines";
import { changeRun, cleanAddress, connect, disconnect, readEspo, saveMapping, startRun } from "@/lib/moves/espocrm/connection";
import { runEspo } from "@/lib/moves/espocrm/run";
import type { RunView } from "@/lib/moves/espocrm/types";
import { closeQueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { mayContact } from "@/lib/records/consent";
import { createRecord } from "@/lib/records/engine";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { ESPO_KEY, fakeEspo } from "@/tests/support/espocrm";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const open: { close: () => Promise<unknown> }[] = [];
const place = async (name: string, people = 0) => {
  const workspace = await makeWorkspace(name);
  const boss = await contextOf(await makePerson(workspace, "ADMIN"), workspace);
  await workspaceTx(workspace, (db) => addStartingPipelines(db, workspace));
  const espo = await fakeEspo(people);
  open.push(espo);
  await connect(boss, { address: espo.address, key: ESPO_KEY });
  return { boss, espo, db: workspaceDb(workspace) };
};
/** Starts a run and works it off here, in as many stretches as it asks for. */
async function work(boss: CrmContext, id: string): Promise<RunView> {
  for (let round = 0; round < 50; round++) {
    await runEspo({ workspaceId: boss.workspaceId, runId: id }, 0);
    const run = (await readEspo(boss)).runs.find((entry) => entry.id === id)!;
    if (run.state !== "running") return run;
  }
  throw new Error("It does not end.");
}
const go = async (boss: CrmContext, kind: "trial" | "import" | "retry") => work(boss, (await startRun(boss, { kind })).id);

after(async () => {
  for (const entry of open) await entry.close();
  await removeWorkspaces();
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("an address is cleaned, and a key does not travel in the open", () => {
  assert.equal(cleanAddress("crm.example.com/"), "https://crm.example.com");
  assert.equal(cleanAddress("https://example.com/crm/api/v1/"), "https://example.com/crm");
  assert.equal(cleanAddress("https://example.com/#Account"), "https://example.com");
  assert.throws(() => cleanAddress("http://crm.example.com"), /https/);
});

test("a type the API user may not read is named and stops the import until somebody accepts it", async () => {
  const { boss, espo } = await place("Espo rights");
  espo.closed.add("Document");
  await connect(boss, { address: espo.address, key: ESPO_KEY });
  const { connection } = await readEspo(boss);
  assert.equal(connection!.found!.types.find((type) => type.type === "Document")!.state, "no_access");
  assert.ok(!JSON.stringify(connection).includes(ESPO_KEY));
  await assert.rejects(startRun(boss, { kind: "import" }), /may not read/);
  await assert.rejects(connect(boss, { address: espo.address.replace("/crm", "/other"), key: "" }), /Enter the API key/);
  const agent = await contextOf(await makePerson(boss.workspaceId), boss.workspaceId);
  await assert.rejects(readEspo(agent));
  await assert.rejects(startRun(agent, { kind: "trial" }));
});

test("a trial saves nothing; the import brings everything over, sends nothing and keeps every no", async () => {
  const { boss, espo, db } = await place("Espo import");
  const known = await createRecord(boss, DEFINITIONS.companies, { name: "mill partners" });
  await saveMapping(boss, {
    fields: { Contact: { cAgreed: "agreedWording", cAgreedDay: "agreedOn", cShoeSize: "keep", description: "keep" } },
  });
  const quiet = async () => ({
    outbox: await db.outboxMessage.count(),
    reminders: await db.eventReminder.count(),
    notifications: await db.notification.count(),
    rules: await db.ruleRun.count(),
  });
  const before = await quiet();

  const trial = await go(boss, "trial");
  assert.equal(trial.state, "done", trial.problem ?? "");
  assert.equal(await db.contact.count(), 0);
  assert.equal(await db.espoRecord.count(), 0);

  const run = await go(boss, "import");
  assert.equal(run.state, "done", run.problem ?? "");
  assert.deepEqual(
    Object.fromEntries(Object.entries(trial.counts).map(([type, count]) => [type, count.created + count.linked])),
    Object.fromEntries(Object.entries(run.counts).map(([type, count]) => [type, count.created + count.linked])),
  );
  assert.deepEqual(await quiet(), before);
  assert.ok(espo.asked.every((entry) => entry.method === "GET"));

  assert.equal(run.counts.Account!.linked, 1);
  assert.deepEqual(
    run.problems.map((entry) => [entry.type, entry.id]),
    [["Lead", "l2"]],
  );
  const nora = await db.contact.findFirstOrThrow({ where: { name: "Nora Reed" } });
  assert.deepEqual([nora.emails, nora.phones, nora.companyIds], [["nora@old.example"], ["+13055550101"], [known]]);
  assert.equal(nora.createdAt.getUTCFullYear(), 2024);
  const notes = await db.note.findMany({ where: { recordId: nora.id }, orderBy: { createdAt: "asc" } });
  assert.deepEqual([notes[0].text, notes[0].authorName], ["Asked about schools", "Olga Old"]);
  assert.match(notes[1].text, /shoe size: 39/i);
  assert.equal(await db.file.count({ where: { recordType: "contact", recordId: nora.id } }), 2);
  const consent = await db.consent.findFirstOrThrow({ where: { recordId: nora.id } });
  assert.deepEqual(
    [consent.allowed, consent.channel, consent.createdAt.toISOString().slice(0, 10)],
    [true, "EMAIL", "2024-05-01"],
  );

  const home = await db.property.findFirstOrThrow({});
  assert.deepEqual(
    [home.name, home.bedrooms, home.interiorSize, String(home.price), home.currency, home.ownerIds, home.publishedAt],
    ["12 Mill Lane", 3, 88, "250000.5", "EUR", [nora.id], null],
  );
  assert.equal((await db.request.findFirstOrThrow({})).contactId, nora.id);
  const deal = await db.deal.findFirstOrThrow({ include: { stage: true, contacts: true } });
  assert.deepEqual([deal.stage.outcome, deal.contacts.length, String(deal.finalPrice)], ["WON", 1, "250000"]);
  const event = await db.event.findFirstOrThrow({});
  assert.deepEqual([event.contactIds, event.source, event.agentIds], [[nora.id], "import", [boss.access.userId]]);
  assert.equal(await db.task.count(), 3);

  for (const value of ["sam@old.example", "tara@old.example"])
    assert.ok(await db.blockedAddress.findFirst({ where: { channel: "EMAIL", value } }), value);
  for (const channel of ["CALL", "AI_CALL", "TEXT", "WHATSAPP"] as const)
    assert.ok(await db.blockedAddress.findFirst({ where: { channel, value: "+13055550102" } }), channel);
  const sam = await db.contact.findFirstOrThrow({ where: { name: "Sam Quiet" } });
  assert.equal(await workspaceTx(boss.workspaceId, (tx) => mayContact(tx, "EMAIL", "sam@old.example")), false);

  // What failed is corrected there and tried again.
  Object.assign(
    espo.data.Lead.find((lead) => lead.id === "l2")!,
    espo.mail("found@old.example"),
  );
  assert.equal((await readEspo(boss)).runs[0].canRetry, true);
  const retry = await go(boss, "retry");
  assert.deepEqual([retry.counts.Lead!.created, retry.problems.length], [1, 0]);

  // The second run takes only what is new or changed.
  await db.contact.update({ where: { id: nora.id }, data: { address: "Written here" } });
  await db.blockedAddress.deleteMany({ where: { value: "sam@old.example" } });
  Object.assign(espo.data.Contact[0], espo.mail("nora@new.example"));
  Object.assign(espo.data.Call[0], { status: "Held", dateEnd: "2031-02-03 09:05:00" });
  espo.add("Contact", "c9", { name: "New Person", ...espo.mail("new@old.example") });
  const second = await go(boss, "import");
  assert.deepEqual([second.counts.Contact!.created, second.counts.Contact!.changed, second.counts.Contact!.same], [1, 1, 1]);
  const total = Object.values(second.counts).reduce((sum, count) => sum + count.created, 0);
  assert.equal(total, 1);
  assert.equal(await db.contact.count(), 3);
  const again = await db.contact.findFirstOrThrow({ where: { id: nora.id } });
  assert.deepEqual([again.emails, again.address], [["nora@new.example"], "Written here"]);
  const call = await db.callLog.findFirstOrThrow({});
  assert.deepEqual([call.result, call.seconds, call.recordId], ["answered", 300, nora.id]);
  // Sam agreed again here since. The same old no does not undo that.
  assert.equal(await db.blockedAddress.count({ where: { value: "sam@old.example" } }), 0);

  // Who was deleted here does not come back.
  await db.contact.delete({ where: { id: sam.id } });
  const third = await go(boss, "import");
  assert.deepEqual([third.counts.Contact!.gone, await db.contact.count()], [1, 2]);

  await disconnect(boss);
  assert.equal(await db.espoConnection.count(), 0);
  assert.equal(await db.contact.count(), 2);
});

test("an interrupted import goes on without losing or doubling anybody", async () => {
  const { boss, espo, db } = await place("Espo interrupted", 230);
  const { id } = await startRun(boss, { kind: "import" });
  espo.cutAfter(300);
  const stopped = await work(boss, id);
  assert.equal(stopped.state, "stopped");
  assert.match(stopped.problem!, /does not answer/);
  const half = await db.contact.count();
  assert.ok(half > 0 && half < 232, String(half));
  assert.equal(stopped.counts.Contact!.read, half);
  espo.cutAfter(Infinity);
  await changeRun(boss, id, "continue");
  // Two workers on the same run: one of them gives up.
  await Promise.all([
    runEspo({ workspaceId: boss.workspaceId, runId: id }, 0),
    runEspo({ workspaceId: boss.workspaceId, runId: id }, 0),
  ]);
  const done = await work(boss, id);
  assert.equal(done.state, "done");
  assert.deepEqual([done.counts.Contact!.read, done.counts.Contact!.created, done.counts.Contact!.total], [232, 232, 232]);
  assert.equal(await db.contact.count(), 232);
  assert.equal(await systemDb().espoRecord.count({ where: { workspaceId: boss.workspaceId, oldType: "Contact" } }), 232);
});
