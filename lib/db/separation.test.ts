import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, systemDb, workspaceDb, workspaceTx } from "@/lib/db";

let first = "";
let second = "";

before(async () => {
  const stamp = `separation-${process.pid}-${Date.now()}`;
  first = (await systemDb().workspace.create({ data: { name: "First", slug: `${stamp}-1` } })).id;
  second = (await systemDb().workspace.create({ data: { name: "Second", slug: `${stamp}-2` } })).id;
  await systemDb().team.create({ data: { workspaceId: first, name: "Downtown" } });
  await systemDb().team.create({ data: { workspaceId: second, name: "Harbour" } });
});

after(async () => {
  await systemDb().workspace.deleteMany({ where: { id: { in: [first, second] } } });
  await closeDb();
});

test("a query without its own filter returns only the workspace's rows", async () => {
  assert.deepEqual(
    (await workspaceDb(first).team.findMany()).map((team) => team.name),
    ["Downtown"],
  );
  assert.deepEqual(
    (await workspaceTx(second, (tx) => tx.team.findMany())).map((team) => team.name),
    ["Harbour"],
  );
});

test("asking for another workspace by name returns nothing", async () => {
  assert.deepEqual(await workspaceDb(first).team.findMany({ where: { workspaceId: second } }), []);
  assert.deepEqual(await workspaceDb(first).workspace.findMany({ where: { id: second } }), []);
});

test("rows of another workspace can be neither changed nor created", async () => {
  const foreign = await systemDb().team.findFirstOrThrow({ where: { workspaceId: second } });
  assert.equal((await workspaceDb(first).team.updateMany({ where: { id: foreign.id }, data: { name: "Taken" } })).count, 0);
  assert.equal((await workspaceDb(first).team.deleteMany({ where: { id: foreign.id } })).count, 0);
  await assert.rejects(workspaceDb(first).team.create({ data: { workspaceId: second, name: "Planted" } }), /row-level security/);
  await assert.rejects(
    workspaceTx(first, (tx) => tx.team.updateMany({ data: { workspaceId: second } })),
    /row-level security/,
  );
});

test("many calls at the same time do not mix workspaces", async () => {
  const results = await Promise.all(
    Array.from({ length: 40 }, (_, index) => {
      const id = index % 2 === 0 ? first : second;
      return workspaceDb(id)
        .team.findMany()
        .then((teams) => teams.every((team) => team.workspaceId === id) && teams.length === 1);
    }),
  );
  assert.ok(results.every(Boolean));
});

test("no workspace means an error, not all rows", async () => {
  assert.throws(() => workspaceDb(""), /workspace is required/);
  await assert.rejects(
    workspaceTx("", (tx) => tx.team.findMany()),
    /workspace is required/,
  );
  assert.throws(() => (workspaceDb(first) as unknown as { $transaction: unknown }).$transaction, /Use workspaceTx/);
});

test("sign-in data is out of reach for the workspace user", async () => {
  await assert.rejects(workspaceDb(first).account.findMany(), /permission denied/);
  await assert.rejects(workspaceDb(first).session.findMany(), /permission denied/);
});

test("change history can be added to but not edited or deleted", async () => {
  const entry = { workspaceId: first, actorName: "Test", recordType: "team", recordId: "x", recordLabel: "x", action: "created" };
  const { id } = await workspaceDb(first).changeEntry.create({ data: entry });
  for (const db of [workspaceDb(first), systemDb()]) {
    await assert.rejects(db.changeEntry.updateMany({ where: { id }, data: { action: "edited" } }), /permission denied/);
    await assert.rejects(db.changeEntry.deleteMany({ where: { id } }), /permission denied/);
  }
});

test("every table with a workspaceId is separated", async () => {
  const open = await systemDb().$queryRaw<{ table: string }[]>`
    SELECT c.relname AS "table" FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'workspaceId' AND NOT a.attisdropped
    WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace AND NOT c.relrowsecurity
      AND c.relname <> 'Session'`;
  assert.deepEqual(open, []);
});

test("many transactions that each ask for a second connection all come to an end", async () => {
  const work = Array.from({ length: 60 }, () =>
    workspaceTx(first, async (tx) => {
      await tx.team.count();
      const nested = await workspaceTx(first, (inner) => inner.team.count());
      return nested + (await workspaceDb(first).team.count());
    }),
  );
  assert.deepEqual([...new Set(await Promise.all(work))], [2]);
});
