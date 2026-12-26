import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, systemDb } from "@/lib/db";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { deleteObjects, getObject, putObject } from "@/lib/files/storage";
import { exportWorkspace } from "@/lib/operations/export";
import { loadWorkspace } from "@/lib/operations/load";
import { applyPeriods, countAffected, savePeriods } from "@/lib/operations/retention";
import { runOutbox } from "@/lib/outbox/run";
import { closeQueue } from "@/lib/queue/jobs";
import { contextOf, makePerson, makeWorkspace, stamp } from "@/tests/support/people";

const db = systemDb();
const made: string[] = [];
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

async function workspace(name: string) {
  const id = await makeWorkspace(name);
  made.push(id);
  return { id, admin: await makePerson(id, "ADMIN") };
}
const lead = (workspaceId: string, name: string, updatedAt: Date) =>
  db.lead.create({
    data: { workspaceId, name, email: `${stamp()}@example.com`, createdAt: updatedAt, updatedAt },
  });

before(async () => void (await import("@/lib/files/storage").then((storage) => storage.ensureBuckets())));
after(async () => {
  await db.workspace.deleteMany({ where: { id: { in: made } } });
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("a shorter period needs a yes and empties only what is due in this workspace", async () => {
  const [mine, other] = await Promise.all([workspace("Mine"), workspace("Other")]);
  const old = await lead(mine.id, "Old", ago(400));
  const recent = await lead(mine.id, "Recent", ago(10));
  const foreign = await lead(other.id, "Foreign", ago(400));
  const by = await contextOf(mine.admin, mine.id);
  const periods = { leads: 365, conversations: null, logs: null };
  assert.equal((await countAffected(mine.id, periods)).leads, 1);
  await assert.rejects(savePeriods(by, periods, false), /./);
  await savePeriods(by, periods, true);
  await applyPeriods(mine.id);
  const nameOf = async (id: string) => (await db.lead.findUnique({ where: { id } }))?.name;
  assert.notEqual(await nameOf(old.id), "Old");
  assert.equal(await nameOf(recent.id), "Recent");
  assert.equal(await nameOf(foreign.id), "Foreign");
});

test("a workspace leaves and comes back whole, and sends nothing", async () => {
  const { id, admin } = await workspace("Moving");
  const person = await lead(id, 'Müller; "quoted"\nline', ago(3));
  const key = `test/${stamp()}.txt`;
  await putObject("PRIVATE", key, Buffer.from("a file"), "text/plain");
  await db.file.create({
    data: {
      workspaceId: id,
      key,
      name: "a.txt",
      mime: "text/plain",
      size: 6,
      status: "READY",
      visibility: "PRIVATE",
      uploadedById: admin,
    },
  });
  const parts: Uint8Array[] = [];
  for await (const part of exportWorkspace(id)) parts.push(part);
  const whole = Buffer.concat(parts);
  assert.ok(!whole.includes("passwordHash"));

  await db.workspace.delete({ where: { id } });
  await deleteObjects("PRIVATE", [key]);
  const cut = (async function* () {
    yield whole.subarray(0, whole.length - 4_096);
  })();
  await assert.rejects(loadWorkspace(cut), /./);
  assert.equal(await db.workspace.findUnique({ where: { id } }), null);
  assert.equal(await getObject("PRIVATE", key), null);

  const loaded = await loadWorkspace(
    (async function* () {
      yield whole;
    })(),
  );
  assert.equal(loaded.workspaceId, id);
  assert.equal((await db.lead.findUniqueOrThrow({ where: { id: person.id } })).name, person.name);
  assert.equal(Buffer.from((await getObject("PRIVATE", key))!).toString(), "a file");
  assert.ok((await db.workspace.findUniqueOrThrow({ where: { id } })).sendingPausedAt);
  await deleteObjects("PRIVATE", [key]);
});

test("nothing leaves while sending is paused", async () => {
  const { id } = await workspace("Paused");
  await db.workspace.update({ where: { id }, data: { sendingPausedAt: new Date() } });
  const row = await db.outboxMessage.create({
    data: {
      id: stamp(),
      workspaceId: id,
      channel: "EMAIL",
      toAddress: "a@example.com",
      purpose: "test",
      payload: "not readable",
      byName: "Test",
      sendAfter: ago(1),
    },
  });
  await runOutbox(id);
  assert.equal((await db.outboxMessage.findUniqueOrThrow({ where: { id: row.id } })).status, "QUEUED");
});
