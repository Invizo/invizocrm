import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { askCallback, stopCalls } from "@/lib/calendar/callbacks";
import { callInput, deleteTask, logCall, updateTask } from "@/lib/calendar/tasks";
import { closeDb, workspaceDb, workspaceTx } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { mayContact } from "@/lib/records/consent";
import { DEFINITIONS } from "@/lib/records/definitions";
import { createRecord } from "@/lib/records/engine";
import { erasePerson } from "@/lib/records/erase";
import { contextOf, makePerson, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const { leads } = DEFINITIONS;
const actor = { kind: "CHATBOT" as const, id: null, name: "Chatbot" };
let workspace = "";
let boss: CrmContext;
let next = 100;

before(async () => {
  workspace = await makeWorkspace("Callbacks", { country: "GB" });
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada" }), workspace);
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeQueue();
  await closeDb();
});

const db = () => workspaceDb(workspace);
async function waiting() {
  const phone = `+447700900${next++}`;
  const id = await createRecord(boss, leads, { name: `Caller ${phone}`, phone });
  const ask = (over: { wanted?: string } = {}) =>
    workspaceTx(workspace, (tx) =>
      askCallback(tx, actor, {
        ...{ workspaceId: workspace, source: "chat", person: { type: "lead", id, name: "Caller" }, phone },
        ...{ assignedToId: boss.access.userId, consentText: "I agree to be called", ...over },
      }),
    );
  const request = await ask({ wanted: "in the morning" });
  const read = async () => db().callbackRequest.findUnique({ where: { id: request.id } });
  return { id, phone, ask, read, requestId: request.id, taskId: (await read())!.taskId! };
}

test("a request ends with its task, comes back with it, and a new one can follow", async () => {
  const one = await waiting();
  assert.deepEqual(await one.ask({ wanted: "after lunch" }), { id: one.requestId, again: true });
  assert.equal((await db().task.findUniqueOrThrow({ where: { id: one.taskId } })).notes, "When: after lunch");
  await updateTask(boss, one.taskId, { done: true });
  assert.ok((await one.read())!.doneAt);
  await updateTask(boss, one.taskId, { done: false });
  assert.equal((await one.read())!.doneAt, null);
  await logCall(
    boss,
    callInput.parse({
      recordType: "lead",
      recordId: one.id,
      taskId: one.taskId,
      phone: one.phone,
      startedAt: new Date().toISOString(),
      direction: "out",
      result: "answered",
    }),
  );
  assert.ok((await one.read())!.doneAt);
  const later = await one.ask();
  assert.deepEqual([later.again, later.id === one.requestId], [false, false]);
});

test("a deleted task takes the request with it", async () => {
  const one = await waiting();
  await deleteTask(boss, one.taskId);
  assert.ok((await one.read())!.cancelledAt);
});

test("nobody can be asked to call a number that was blocked, and every waiting call to it ends", async () => {
  const one = await waiting();
  assert.equal(await mayContact(db(), "CALL", one.phone), true);
  await workspaceTx(workspace, (tx) => stopCalls(tx, actor, workspace, one.phone));
  assert.ok((await one.read())!.cancelledAt);
  assert.ok((await db().task.findUniqueOrThrow({ where: { id: one.taskId } })).doneAt);
  for (const channel of ["CALL", "AI_CALL"] as const) assert.equal(await mayContact(db(), channel, one.phone), false, channel);
});

test("erasing a person removes their requests", async () => {
  const one = await waiting();
  await erasePerson(boss, leads, one.id);
  assert.equal(await one.read(), null);
});
