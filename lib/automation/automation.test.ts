import assert from "node:assert/strict";
import { after, test } from "node:test";
import { runRules } from "@/lib/automation/run";
import { createRule, listRuns, readRun, switchRule } from "@/lib/automation/store";
import type { RuleInput, StepResult } from "@/lib/automation/types";
import { closeDb, systemDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { definitionOf } from "@/lib/records/definitions";
import { createRecord, updateRecord } from "@/lib/records/engine";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const db = systemDb();
const made: string[] = [];
const LEADS = definitionOf("leads")!;

async function office() {
  const workspaceId = await makeWorkspace("Rules");
  made.push(workspaceId);
  const userId = await makePerson(workspaceId, "ADMIN");
  const by = await contextOf(userId, workspaceId);
  const rule = async (input: Partial<RuleInput>) => {
    const { id } = await createRule(by, {
      ...{ name: "Rule", recordType: "lead", trigger: { on: "created" }, conditions: [], steps: [] },
      ...input,
    } as RuleInput);
    await switchRule(by, id, true);
    return id;
  };
  const lead = async () => ({ id: await createRecord(by, LEADS, { name: "Ana Example", email: "ana@example.com" }) });
  const runs = (ruleId: string) => db.ruleRun.findMany({ where: { ruleId }, orderBy: { createdAt: "asc" } });
  return { workspaceId, by, rule, lead, runs };
}
const codes = (run: { results: unknown }) => (run.results as StepResult[]).map((result) => result.code);

after(async () => {
  await removeWorkspaces(...made);
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("one occasion starts a rule once and does each step once, also with two workers", async () => {
  const { workspaceId, rule, lead, runs } = await office();
  const id = await rule({ steps: [{ do: "task", name: "Say hello", minutes: 60, who: "agent", call: false }] });
  await lead();
  await Promise.all([runRules(workspaceId), runRules(workspaceId)]);
  await runRules(workspaceId);
  assert.equal((await runs(id)).length, 1);
  assert.equal(await db.task.count({ where: { workspaceId, name: "Say hello" } }), 1);
});

test("a wait outlives a restart, and the rest is done once", async () => {
  const { workspaceId, rule, lead, runs } = await office();
  const id = await rule({
    steps: [
      { do: "wait", minutes: 60 },
      { do: "task", name: "After the wait", minutes: 0, who: "agent", call: false },
    ],
  });
  await lead();
  await runRules(workspaceId);
  const [waiting] = await runs(id);
  assert.equal(waiting.status, "WAITING");
  assert.equal(await db.task.count({ where: { workspaceId, name: "After the wait" } }), 0);
  // Nothing of the wait lives in the queue: only the time in the database counts.
  await db.ruleRun.update({ where: { id: waiting.id }, data: { dueAt: new Date(Date.now() - 1000) } });
  await runRules(workspaceId);
  await runRules(workspaceId);
  assert.equal((await runs(id))[0].status, "DONE");
  assert.equal(await db.task.count({ where: { workspaceId, name: "After the wait" } }), 1);
});

test("two rules that answer each other are both switched off at the limit", async () => {
  const { workspaceId, by, rule, lead, runs } = await office();
  const flip = (to: string, from: string) =>
    rule({
      trigger: { on: "changed", field: "status", to: from },
      steps: [{ do: "field", field: "status", value: to }],
    });
  const there = await flip("CONTACTED", "NEW");
  const back = await flip("NEW", "CONTACTED");
  const { id } = await lead();
  await updateRecord(by, LEADS, id, { status: "CONTACTED" });
  for (let i = 0; i < 60; i++) await runRules(workspaceId);
  const rules = await db.rule.findMany({ where: { workspaceId } });
  assert.deepEqual(
    rules.map((entry) => entry.enabled),
    [false, false],
  );
  assert.ok((await runs(there)).length <= 20 && (await runs(back)).length <= 20);
  assert.equal(await db.ruleRun.count({ where: { workspaceId, status: "WAITING" } }), 0);
});

test("a rule never writes to someone who did not agree", async () => {
  const { workspaceId, rule, lead, runs } = await office();
  const template = await db.messageTemplate.create({
    data: {
      ...{ workspaceId, channel: "SMS", name: "Hello", subject: null, updatedByName: "Test" },
      blocks: [{ type: "text", text: "Hello" }],
    },
  });
  const id = await rule({ steps: [{ do: "send", channel: "SMS", templates: { SMS: template.id } }] });
  const { id: leadId } = await lead();
  await db.lead.update({ where: { id: leadId }, data: { phone: "+14155550142" } });
  await runRules(workspaceId);
  const [run] = await runs(id);
  assert.deepEqual(codes(run), ["no_consent"]);
  assert.equal(await db.outboxMessage.count({ where: { workspaceId } }), 0);
});

test("another workspace and people without the setting cannot read runs", async () => {
  const mine = await office();
  const other = await office();
  const id = await mine.rule({ steps: [{ do: "tag", tag: "seen", remove: false }] });
  await mine.lead();
  await runRules(mine.workspaceId);
  const [run] = await mine.runs(id);
  assert.equal((await readRun(mine.by, run.id)).id, run.id);
  await assert.rejects(readRun(other.by, run.id));
  assert.equal((await listRuns(other.by, {})).runs.length, 0);
  const userId = await makePerson(mine.workspaceId);
  await assert.rejects(listRuns(await contextOf(userId, mine.workspaceId), {}));
});
