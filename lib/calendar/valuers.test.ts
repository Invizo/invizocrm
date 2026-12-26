import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { CrmContext } from "@/lib/access/context";
import { bookIn } from "@/lib/calendar/events";
import { lockAgents } from "@/lib/calendar/schedule";
import { inArea, readValuers, saveValuers, valuersFor } from "@/lib/calendar/valuers";
import { closeDb, systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { saveLeadRules } from "@/lib/records/leads";
import { openAllWeek } from "@/tests/support/homes";
import { contextOf, makePerson, makeRole, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

let workspace = "";
let boss: CrmContext;
let ann = "";
let bob = "";
let cat = "";
const NOW = new Date(Date.now() + 86_400_000);
const CHATBOT = { kind: "CHATBOT" as const, id: null, name: "Chatbot" };
const code = (wanted: string) => (error: unknown) => (error as { code?: string }).code === wanted;
const who = (place: string, type?: string) => workspaceTx(workspace, (db) => valuersFor(db, { place, type }, NOW));

before(async () => {
  workspace = await makeWorkspace("Valuers", { country: "PT", timeZone: "UTC" });
  const role = await makeRole(workspace, "Agent");
  boss = await contextOf(await makePerson(workspace, "ADMIN", { name: "Ada" }), workspace);
  ann = await makePerson(workspace, "REGULAR", { name: "Ann", roleIds: [role] });
  bob = await makePerson(workspace, "REGULAR", { name: "Bob", roleIds: [role] });
  cat = await makePerson(workspace, "REGULAR", { name: "Cat", roleIds: [role] });
  for (const person of [ann, bob, cat]) await openAllWeek(boss, person);
});
beforeEach(async () => {
  await workspaceDb(workspace).event.deleteMany();
  await saveLeadRules(boss, { rule: "UNASSIGNED", agentIds: [], areas: {} });
  await saveValuers(boss, { valuers: [] });
});
after(async () => {
  await removeWorkspaces(workspace);
  await closeDb();
});

test("an area is found by its name or by the start of a postal code", () => {
  assert.equal(inArea("ribeira", "4050-123 Porto, Ribeira"), true);
  assert.equal(inArea("Vila Nova de Gaia", "4400 vila nova de gaia"), true);
  assert.equal(inArea("São Bento", "Sao Bento, Porto"), true);
  assert.equal(inArea("gaia", "Gaiato, Porto"), false, "part of another word is another place");
  assert.equal(inArea("4050", "4050-123 Porto"), true);
  assert.equal(inArea("sw1", "London SW1A 2AA"), true);
  assert.equal(inArea("sw1a 2", "London SW1A2AA"), true, "with or without the space");
  assert.equal(inArea("sw1", "London W1 4SW"), false);
  assert.equal(inArea("  ", "Porto"), false);
});

test("without anyone who values homes there is nobody to offer", async () => {
  assert.deepEqual(await who("Ribeira, Porto"), { found: false, reason: "nobody" });
});

test("two people for one area share new valuations evenly", async () => {
  await saveValuers(boss, {
    valuers: [
      { userId: ann, areas: ["Ribeira", "Foz"], types: [] },
      { userId: bob, areas: ["ribeira"], types: [] },
      { userId: cat, areas: ["Gaia"], types: [] },
    ],
  });
  const first = await who("4050-123 Ribeira, Porto");
  assert.deepEqual(first, { found: true, valuers: [ann, bob] }, "both are offered, and nobody from another area");

  const got: string[] = [];
  for (let visit = 0; visit < 6; visit += 1) {
    const agentId = await workspaceTx(workspace, async (db) => {
      await lockAgents(db, workspace, [ann, bob]);
      const turn = await valuersFor(db, { place: "Ribeira" }, NOW);
      assert.ok(turn.found);
      const [agentId] = turn.valuers;
      const start = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate() + 2 + visit, 10));
      const booked = await bookIn(
        db,
        CHATBOT,
        { workspaceId: workspace, agentId, start, type: "VALUATION", place: `${visit} Rua Nova, Ribeira`, source: "chatbot" },
        NOW,
      );
      assert.ok(booked.booked);
      return agentId;
    });
    got.push(agentId);
  }
  assert.equal(got.filter((id) => id === ann).length, 3);
  assert.equal(got.filter((id) => id === bob).length, 3);
  assert.notEqual(got[0], got[1], "they take turns from the first visit on");

  // A cancelled visit gives the turn back.
  const last = await workspaceDb(workspace).event.findFirstOrThrow({ where: { agentIds: { has: got[5] } } });
  await workspaceDb(workspace).event.update({ where: { id: last.id }, data: { status: "CANCELLED" } });
  const again = await who("Ribeira");
  assert.ok(again.found);
  assert.equal(again.valuers[0], got[5]);
});

test("an address outside every area gets nobody", async () => {
  await saveValuers(boss, {
    valuers: [
      { userId: ann, areas: ["Ribeira"], types: [] },
      { userId: bob, areas: ["4400"], types: [] },
    ],
  });
  assert.deepEqual(await who("Rua do Sol 5, 1100-001 Lisboa"), { found: false, reason: "outside" });
  assert.deepEqual(await who("4400-020 Gaia"), { found: true, valuers: [bob] });
});

test("the kind of home decides too, and a kind nobody said leaves everyone in", async () => {
  await saveValuers(boss, {
    valuers: [
      { userId: ann, areas: [], types: ["apartment"] },
      { userId: bob, areas: [], types: ["office", "retail"] },
    ],
  });
  assert.deepEqual(await who("Porto", "office"), { found: true, valuers: [bob] });
  assert.deepEqual(await who("Porto", "land"), { found: false, reason: "kind" });
  assert.deepEqual(await who("Porto"), { found: true, valuers: [ann, bob] });
});

test("someone without areas of their own has those of lead assignment, and otherwise goes everywhere", async () => {
  await saveValuers(boss, { valuers: [{ userId: ann, areas: [], types: [] }] });
  assert.deepEqual(await who("Lisboa"), { found: true, valuers: [ann] }, "no areas anywhere: every address");

  await saveLeadRules(boss, { rule: "BY_AREA", agentIds: [], areas: { Foz: ann, Gaia: bob } });
  assert.deepEqual(await who("Foz, Porto"), { found: true, valuers: [ann] });
  assert.deepEqual(await who("Gaia"), { found: false, reason: "outside" }, "the agent of that area does not value homes");
});

test("a deactivated person is passed over", async () => {
  await saveValuers(boss, {
    valuers: [
      { userId: ann, areas: [], types: [] },
      { userId: bob, areas: [], types: [] },
    ],
  });
  await systemDb().membership.updateMany({ where: { userId: ann, workspaceId: workspace }, data: { deactivatedAt: new Date() } });
  try {
    assert.deepEqual(await who("Porto"), { found: true, valuers: [bob] });
  } finally {
    await systemDb().membership.updateMany({ where: { userId: ann, workspaceId: workspace }, data: { deactivatedAt: null } });
  }
});

test("the people who value homes are saved with their areas in lower case, and the change is in the history", async () => {
  await saveValuers(boss, {
    valuers: [{ userId: ann, areas: ["Ribeira", "ribeira", "Foz do Douro"], types: ["house", "villa"] }],
  });
  assert.deepEqual(await readValuers(boss), [{ userId: ann, areas: ["ribeira", "foz do douro"], types: ["house", "villa"] }]);
  const entry = await workspaceDb(workspace).changeEntry.findFirst({
    where: { recordType: "workspace", recordLabel: "Valuations" },
    orderBy: { createdAt: "desc" },
  });
  assert.deepEqual(entry?.changes, { valuers: { from: null, to: "Ann" } });
  await assert.rejects(saveValuers(boss, { valuers: [{ userId: "someone-else", areas: [], types: [] }] }), code("invalid"));
  assert.equal((await readValuers(boss)).length, 1, "nothing changed");
});
