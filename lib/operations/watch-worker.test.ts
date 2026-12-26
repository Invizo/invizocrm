import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, systemDb, workspaceDb } from "@/lib/db";
import { SILENT_AFTER } from "@/lib/operations/health";
import { watchWorker } from "@/lib/operations/watch-worker";
import { makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const made: string[] = [];

after(async () => {
  await systemDb().partHealth.deleteMany({ where: { name: "worker" } });
  await removeWorkspaces(...made);
  await closeDb();
});

test("a silent worker is told to the admins, once a day", async () => {
  const workspace = await makeWorkspace("Silent worker");
  made.push(workspace);
  await makePerson(workspace, "ADMIN");
  await makePerson(workspace, "REGULAR");
  const now = new Date();
  const sign = async (lastOkAt: Date) =>
    systemDb().partHealth.upsert({ where: { name: "worker" }, create: { name: "worker", lastOkAt }, update: { lastOkAt } });
  const told = () => workspaceDb(workspace).notification.count({ where: { kind: "worker_silent" } });
  await sign(now);
  assert.equal(await watchWorker(now), true);
  assert.equal(await told(), 0);
  await sign(new Date(now.getTime() - 2 * SILENT_AFTER));
  assert.equal(await watchWorker(now), false);
  await watchWorker(now);
  assert.equal(await told(), 1);
});
