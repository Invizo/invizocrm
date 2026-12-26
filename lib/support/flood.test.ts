import { test } from "node:test";
import assert from "node:assert/strict";
import { createGate } from "@/lib/support/concurrency";
import { withCapacity } from "@/lib/support/public-chat";
import { enqueueUrlRead, MAX_PENDING_READS, ReadQueueFullError } from "@/lib/support-bot/queue";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ctx = (key: string, workspaceId = "workspace-1") => ({ widget: { key }, tenant: { workspaceId } });

test("gate: a key holds at most its share and frees it on release", () => {
  const gate = createGate(2);
  const a = gate.enter("k");
  const b = gate.enter("k");
  assert.equal(gate.enter("k"), null);
  assert.ok(gate.enter("other"), "another key is unaffected");
  a!();
  a!();
  assert.ok(gate.enter("k"), "releasing twice frees one slot, not two");
  assert.equal(gate.enter("k"), null);
  b!();
});

test("flood: a key hammering slow work is refused fast and does not slow another key", async () => {
  const gates = { key: createGate(6), workspace: createGate(20) };
  const slow = () => sleep(80).then(() => "done");
  const flood = Array.from({ length: 300 }, () =>
    withCapacity(ctx("flood-key", "workspace-flood"), slow, gates).then(
      () => "ok",
      (e: { code?: string }) => e.code ?? "error",
    ),
  );
  const started = Date.now();
  const calm = await withCapacity(ctx("calm-key", "workspace-calm"), slow, gates);
  const calmMs = Date.now() - started;
  const results = await Promise.all(flood);
  assert.equal(calm, "done");
  assert.ok(calmMs < 250, `the calm key finished in ${calmMs} ms`);
  assert.equal(results.filter((r) => r === "ok").length, 6, "the flooding key got only its six slots");
  assert.equal(results.filter((r) => r === "rate_limited").length, 294, "the rest were refused, not queued");
});

test("one workspace's many keys share the workspace cap", async () => {
  const gates = { key: createGate(6), workspace: createGate(10) };
  const slow = () => sleep(50);
  const runs = Array.from({ length: 24 }, (_, i) =>
    withCapacity(ctx(`key-${i % 8}`, "workspace-big"), slow, gates).then(
      () => "ok",
      (e: { code?: string }) => e.code,
    ),
  );
  const results = await Promise.all(runs);
  assert.equal(results.filter((r) => r === "ok").length, 10);
  const other = await withCapacity(ctx("key-z", "workspace-other"), async () => "fine", gates);
  assert.equal(other, "fine");
});

test("source reads: a workspace is capped, others are not, a repeat for the same source passes", async () => {
  const jobs = Array.from({ length: MAX_PENDING_READS }, (_, i) => ({
    id: `read-url-s${i}`,
    name: "support.read-url",
    data: { workspaceId: "workspace-a", websiteId: 1, sourceId: `s${i}` },
  }));
  const added: string[] = [];
  const queue = {
    getJobs: async () => jobs as never,
    add: async (_n: string, d: { sourceId: string }) => void added.push(d.sourceId),
  } as never;
  await assert.rejects(
    () => enqueueUrlRead({ workspaceId: "workspace-a", websiteId: 1, sourceId: "new" }, queue),
    ReadQueueFullError,
  );
  await enqueueUrlRead({ workspaceId: "workspace-b", websiteId: 2, sourceId: "b1" }, queue);
  await enqueueUrlRead({ workspaceId: "workspace-a", websiteId: 1, sourceId: "s0" }, queue);
  assert.deepEqual(added, ["b1", "s0"]);
});
