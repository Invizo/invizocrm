import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, workspaceDb, workspaceTx } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { addOutsideLead } from "@/lib/records/leads";
import { branchChoices, branchFilter, saveBranch } from "@/lib/workspace/branches";
import { deleteTeam } from "@/lib/workspace/teams";
import { contextOf, makePerson, makeTeam, makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const made: string[] = [];
after(async () => {
  await removeWorkspaces(...made);
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

const empty = { address: null, phone: null, hours: null, websiteIds: [], areas: [], isDefault: false };

test("a new enquiry goes to the branch of its area, then of its number, then to the default, and the branches add up", async () => {
  const workspace = await makeWorkspace("Branches");
  made.push(workspace);
  const admin = await makePerson(workspace, "ADMIN");
  const by = await contextOf(admin, workspace);
  const north = await makeTeam(workspace, "North", []);
  const south = await makeTeam(workspace, "South", []);
  await saveBranch(by, north, empty);
  await saveBranch(by, south, { ...empty, phone: "+14155550123", areas: ["Harbour"] });
  await assert.rejects(saveBranch(by, north, { ...empty, areas: ["harbour"] }));

  const add = (areas: string[], number?: string) =>
    workspaceTx(workspace, (db) =>
      addOutsideLead(db, { id: workspace, country: "US" }, by.actor, {
        values: { name: "Sam Reed", email: "sam@example.com", areas, source: "Test" },
        propertyId: null,
        through: { number },
      }),
    );
  const db = workspaceDb(workspace);
  const teamsOf = async (id: string) => (await db.lead.findUniqueOrThrow({ where: { id } })).teamIds;
  assert.deepEqual(await teamsOf((await add(["Harbour"])).id), [south]);
  assert.deepEqual(await teamsOf((await add([], "+14155550123")).id), [south]);
  const other = (await add(["Hill"])).id;
  assert.deepEqual(await teamsOf(other), [north]);
  await db.lead.update({ where: { id: other }, data: { teamIds: [north, south] } });

  const count = async (id: string) => db.lead.count({ where: (await branchFilter(db, id)).records });
  assert.equal((await count(north)) + (await count(south)), await db.lead.count());

  await deleteTeam(by, north);
  assert.equal((await db.branch.findUniqueOrThrow({ where: { teamId: south } })).isDefault, true);
});

test("someone who sees only the leads of one team cannot choose a branch", async () => {
  const workspace = await makeWorkspace("Branch rights");
  made.push(workspace);
  const admin = await contextOf(await makePerson(workspace, "ADMIN"), workspace);
  const person = await makePerson(workspace, "REGULAR");
  const one = await makeTeam(workspace, "One", [person]);
  const two = await makeTeam(workspace, "Two", []);
  await saveBranch(admin, one, empty);
  await saveBranch(admin, two, empty);
  assert.equal((await branchChoices(workspaceDb(workspace), admin.access)).length, 2);
  assert.deepEqual(await branchChoices(workspaceDb(workspace), (await contextOf(person, workspace)).access), []);
});
