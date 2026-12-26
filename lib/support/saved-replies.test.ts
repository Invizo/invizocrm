/** Saved replies for every website or one. It cleans up after itself. */
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { systemDb } from "@/lib/db";
import {
  MacroConflictError,
  MacroWebsiteError,
  createMacro,
  deleteMacro,
  listMacros,
  macrosFor,
  updateMacro,
} from "@/lib/support/settings";
import { requireTenant, type Tenant } from "@/lib/support/tenant";

const prisma = systemDb();

const stamp = `macros-${process.pid}-${Date.now()}`;
let workspaceId = "";
let otherWorkspace = "";
let sales: Tenant;
let rentals: Tenant;
let foreignWebsite = 0;

before(async () => {
  workspaceId = (await prisma.workspace.create({ data: { name: "Macros test", slug: stamp } })).id;
  otherWorkspace = (await prisma.workspace.create({ data: { name: "Macros other", slug: `${stamp}-other` } })).id;
  const mk = async (workspace: string, n: string) =>
    (await prisma.website.create({ data: { workspaceId: workspace, name: n, slug: `${stamp}-${n}` } })).id;
  sales = requireTenant({ workspaceId: workspaceId, websiteId: await mk(workspaceId, "sales") });
  rentals = requireTenant({ workspaceId: workspaceId, websiteId: await mk(workspaceId, "rentals") });
  foreignWebsite = await mk(otherWorkspace, "foreign");
});

after(async () => {
  for (const id of [workspaceId, otherWorkspace]) {
    await prisma.supportMacro.deleteMany({ where: { workspaceId: id } });
    await prisma.website.deleteMany({ where: { workspaceId: id } });
    await prisma.workspace.deleteMany({ where: { id } });
  }
  await prisma.$disconnect();
});

const names = async (tenant: Tenant) => (await macrosFor(tenant)).map((m) => m.name);

test("a shared reply is offered in every website; a website reply only in its own", async () => {
  await createMacro(workspaceId, { name: "Refund steps", body: "Go to Billing…", websiteId: null });
  await createMacro(workspaceId, { name: "Viewing times", body: "We show homes…", websiteId: sales.websiteId });
  assert.deepEqual(await names(sales), ["Refund steps", "Viewing times"]);
  assert.deepEqual(await names(rentals), ["Refund steps"]);
  assert.equal((await listMacros(workspaceId)).length, 2);
});

test("names may not clash where both replies would be offered", async () => {
  // Same name as a shared reply, for one website.
  await assert.rejects(
    createMacro(workspaceId, { name: "refund steps", body: "x", websiteId: rentals.websiteId }),
    MacroConflictError,
  );
  // Same name as a website reply, shared.
  await assert.rejects(createMacro(workspaceId, { name: "Viewing times", body: "x", websiteId: null }), MacroConflictError);
  // Same name in another website is fine: they are never offered together.
  await createMacro(workspaceId, { name: "Viewing times", body: "Rental text", websiteId: rentals.websiteId });
  // Making a website reply shared clashes with the other website's reply of that name.
  const salesReply = (await listMacros(workspaceId)).find((m) => m.websiteId === sales.websiteId)!;
  await assert.rejects(
    updateMacro(workspaceId, salesReply.id, { name: "Viewing times", body: "We show homes…", websiteId: null }),
    MacroConflictError,
  );
  // Editing a reply keeps its own name without clashing with itself.
  assert.equal(
    await updateMacro(workspaceId, salesReply.id, { name: "Viewing times", body: "New text", websiteId: sales.websiteId }),
    true,
  );
});

test("another workspace's website or reply cannot be used", async () => {
  await assert.rejects(createMacro(workspaceId, { name: "Foreign", body: "x", websiteId: foreignWebsite }), MacroWebsiteError);
  const mine = (await listMacros(workspaceId))[0]!;
  assert.equal(await updateMacro(otherWorkspace, mine.id, { name: "Stolen", body: "x", websiteId: null }), false);
  assert.equal(await deleteMacro(otherWorkspace, mine.id), false);
  assert.equal(await deleteMacro(workspaceId, mine.id), true);
});
