/** Creates its own workspace and removes it. */
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { Prisma } from "@prisma/client";
import { systemDb } from "@/lib/db";
import { websiteOverrides, websiteRules, supportRules } from "@/lib/support/effective-settings";
import { DEFAULT_HOURS, DEFAULT_TARGETS } from "@/lib/support/targets";
import { requireTenant, type Tenant } from "@/lib/support/tenant";

const prisma = systemDb();

const stamp = `effsettings-${process.pid}-${Date.now()}`;
let workspaceId = "";
let one: Tenant;
let two: Tenant;

const WEEKEND = {
  timezone: "Europe/Berlin",
  days: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: [600, 900], sun: [600, 900] },
} as const;
const LATE = {
  timezone: "Asia/Dhaka",
  days: { mon: [720, 1320], tue: null, wed: null, thu: null, fri: null, sat: null, sun: null },
} as const;

before(async () => {
  workspaceId = (await prisma.workspace.create({ data: { name: "Effective settings test", slug: stamp } })).id;
  const mk = async (n: string) =>
    requireTenant({
      workspaceId: workspaceId,
      websiteId: (await prisma.website.create({ data: { workspaceId: workspaceId, name: n, slug: `${stamp}-${n}` } })).id,
    });
  one = await mk("one");
  two = await mk("two");
});

after(async () => {
  await prisma.supportSettings.deleteMany({ where: { workspaceId: workspaceId } });
  await prisma.website.deleteMany({ where: { workspaceId: workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.$disconnect();
});

test("a workspace with no saved settings gets the built-in defaults and nothing is written", async () => {
  const rules = await websiteRules(one);
  assert.deepEqual(rules.targets, DEFAULT_TARGETS);
  assert.deepEqual(rules.hours, DEFAULT_HOURS);
  assert.equal(rules.translation.enabled, false);
  assert.equal(await prisma.supportWorkspaceSettings.count({ where: { workspaceId: workspaceId } }), 0);
});

test("an inheriting website follows the workspace; a custom one keeps its own; clearing goes back to the workspace", async () => {
  await prisma.supportWorkspaceSettings.create({
    data: {
      workspaceId: workspaceId,
      businessHours: WEEKEND,
      firstReplyMinutes: { LOW: 600, NORMAL: 300, HIGH: 60, URGENT: 30 },
      translateEnabled: true,
      teamLanguage: "de",
      agentOnlyTags: ["api"],
      topicRouting: { billing: ["u1"] },
    },
  });
  await prisma.supportSettings.create({
    data: {
      workspaceId: workspaceId,
      websiteId: two.websiteId,
      businessHours: LATE,
      translateCustom: true,
      translateEnabled: false,
      teamLanguage: "bn",
    },
  });

  const rulesOf = await supportRules(workspaceId, [one.websiteId, two.websiteId]);
  assert.deepEqual(rulesOf(one.websiteId).hours, WEEKEND, "inherits hours");
  assert.equal(rulesOf(one.websiteId).translation.teamLanguage, "de", "inherits translation");
  assert.deepEqual(rulesOf(two.websiteId).hours, LATE, "own hours");
  assert.equal(rulesOf(two.websiteId).targets.NORMAL, 300, "no own targets, so the workspace's");
  assert.deepEqual(
    rulesOf(two.websiteId).translation,
    { enabled: false, teamLanguage: "bn", review: true, mark: true },
    "own translation",
  );
  assert.deepEqual(await websiteOverrides(two), { targets: false, resolution: false, hours: true, translation: true });

  await prisma.supportSettings.update({
    where: { websiteId: two.websiteId },
    data: { businessHours: Prisma.DbNull, translateCustom: false },
  }); // back to default
  const after = await websiteRules(two);
  assert.deepEqual(after.hours, WEEKEND);
  assert.equal(after.translation.teamLanguage, "de");
  assert.deepEqual(await websiteOverrides(two), { targets: false, resolution: false, hours: false, translation: false });
});

test("technical topics and routing set on the workspace apply in every website", async () => {
  const rulesOf = await supportRules(workspaceId, [one.websiteId, two.websiteId]);
  for (const websiteId of [one.websiteId, two.websiteId]) {
    assert.deepEqual(rulesOf(websiteId).agentOnlyTags, ["api"]);
    assert.deepEqual(rulesOf(websiteId).routing, { billing: ["u1"] });
  }
});

test("a website of another workspace never reads this workspace's rows", async () => {
  const rulesOf = await supportRules("not-this-workspace", [two.websiteId]);
  assert.deepEqual(rulesOf(two.websiteId).hours, DEFAULT_HOURS);
});
