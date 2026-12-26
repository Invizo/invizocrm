import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Queue, type Job } from "bullmq";
import { startWorker } from "@/apps/worker/run";
import type { Handlers } from "@/apps/worker/handlers";
import { closeDb, systemDb } from "@/lib/db";
import { dismissFailedJobs, listFailedJobs, recordFailure, retryFailedJobs } from "@/lib/queue/failed";
import { closeQueue, jobQueue, QUEUE_NAME } from "@/lib/queue/jobs";
import { queueConnection } from "@/lib/queue/redis";
import { makePerson } from "@/tests/support/people";

let workspaceId = "";
let otherId = "";
const queueName = `invizo-test-${process.pid}`;

before(async () => {
  const slug = `failed-${process.pid}-${Date.now()}`;
  workspaceId = (await systemDb().workspace.create({ data: { name: "Jobs", slug } })).id;
  otherId = (await systemDb().workspace.create({ data: { name: "Other", slug: `${slug}-2` } })).id;
});
after(async () => {
  await systemDb().workspace.deleteMany({ where: { id: { in: [workspaceId, otherId] } } });
  await closeQueue();
  await closeDb();
});

async function until(check: () => Promise<boolean>, what: string) {
  for (let tries = 0; tries < 100; tries += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`Timed out waiting until ${what}`);
}

test("a failing job is retried, then listed in its workspace only", async () => {
  let runs = 0;
  const failing = { "file.process": async () => void ((runs += 1), await Promise.reject(new Error("storage is full"))) };
  const worker = startWorker(failing as unknown as Handlers, queueName);
  const queue = new Queue(queueName, { connection: queueConnection() });
  try {
    await queue.add("file.process", { workspaceId, fileId: "f1" }, { attempts: 3, backoff: { type: "fixed", delay: 20 } });
    await until(async () => (await listFailedJobs(workspaceId)).length === 1, "the job is listed");
    const [entry] = await listFailedJobs(workspaceId);
    assert.equal(runs, 3);
    assert.equal(entry.count, 1);
    assert.equal(entry.error, "storage is full");
    assert.deepEqual(await listFailedJobs(otherId), []);
    assert.equal(await dismissFailedJobs(otherId, entry), 0);
  } finally {
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
  }
});

test("a job that succeeds on a later attempt is not listed", async () => {
  let runs = 0;
  const flaky = { "file.process": async () => void ((runs += 1) < 2 && (await Promise.reject(new Error("once")))) };
  const worker = startWorker(flaky as unknown as Handlers, `${queueName}-b`);
  const queue = new Queue(`${queueName}-b`, { connection: queueConnection() });
  try {
    await queue.add(
      "file.process",
      { workspaceId: otherId, fileId: "f2" },
      { attempts: 3, backoff: { type: "fixed", delay: 20 } },
    );
    await until(async () => runs === 2, "the second attempt ran");
    assert.deepEqual(await listFailedJobs(otherId), []);
  } finally {
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
  }
});

test("running a listed job again queues the same work and clears the entry", async () => {
  await systemDb().failedJob.create({
    data: {
      workspaceId,
      queue: QUEUE_NAME,
      name: "file.process",
      jobId: "old",
      data: { workspaceId, fileId: "again" },
      error: "x",
      attempts: 5,
    },
  });
  const find = async () => (await listFailedJobs(workspaceId)).find((group) => group.error === "x");
  const entry = await find();
  assert.ok(entry);
  assert.equal(await retryFailedJobs(otherId, entry), 0);
  assert.equal(await retryFailedJobs(workspaceId, entry), 1);
  const waiting = await jobQueue().getJobs(["waiting"]);
  const queued = waiting.find((job) => job.data.fileId === "again");
  assert.ok(queued);
  await queued.remove();
  assert.equal(await find(), undefined);
});

test("fifty failures for one reason are one entry and one notification", async () => {
  const [admin, outsider] = await Promise.all([makePerson(workspaceId, "ADMIN"), makePerson(otherId, "ADMIN")]);
  const job = (index: number) =>
    ({
      id: `many-${index}`,
      name: "file.process",
      data: { workspaceId, fileId: `m${index}` },
      attemptsMade: 5,
      opts: { attempts: 5 },
    }) as unknown as Job;
  for (let index = 0; index < 50; index += 1) await recordFailure(job(index), new Error("no room"));
  const groups = (await listFailedJobs(workspaceId)).filter((group) => group.error === "no room");
  assert.deepEqual(
    groups.map((group) => group.count),
    [50],
  );
  const told = (userId: string) => systemDb().notification.count({ where: { userId, kind: "jobs_failed" } });
  assert.equal(await told(admin), 1);
  assert.equal(await told(outsider), 0);
  assert.equal(await dismissFailedJobs(workspaceId, groups[0]), 50);
});
