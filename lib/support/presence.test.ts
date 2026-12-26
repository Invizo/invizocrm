import { test } from "node:test";
import assert from "node:assert/strict";
import { withinBusinessHours } from "@/lib/support/presence";
import { DEFAULT_HOURS } from "@/lib/support/targets";

test("business hours: weekday morning is in, Saturday and the night are out", () => {
  assert.equal(withinBusinessHours(DEFAULT_HOURS, new Date("2026-12-02T10:00:00Z")), true);
  assert.equal(withinBusinessHours(DEFAULT_HOURS, new Date("2026-12-02T03:00:00Z")), false);
  assert.equal(withinBusinessHours(DEFAULT_HOURS, new Date("2026-12-05T10:00:00Z")), false);
});

test("presence: online only with a fresh heartbeat inside business hours", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { beat, chatAvailability } = await import("@/lib/support/presence");
  const { requireTenant } = await import("@/lib/support/tenant");
  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Pres test", slug: `pres-test-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "A", slug: `a-${stamp}` } });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const noon = new Date("2026-12-02T12:00:00Z");
  try {
    assert.deepEqual(await chatAvailability(tenant, noon), { online: false, inHours: true });
    await beat(workspace.id, "u1", new Date(noon.getTime() - 20_000));
    assert.deepEqual(await chatAvailability(tenant, noon), { online: true, inHours: true });
    assert.deepEqual(
      await chatAvailability(tenant, new Date(noon.getTime() + 90_000)),
      { online: true, inHours: true },
      "a background tab beats about once a minute",
    );
    assert.deepEqual(await chatAvailability(tenant, new Date(noon.getTime() + 180_000)), { online: false, inHours: true });
    assert.deepEqual(await chatAvailability(tenant, new Date("2026-12-05T12:00:00Z")), { online: false, inHours: false });
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});

test("a team that is only Busy or Away takes the offline path", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const presence = await import("@/lib/support/presence");
  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Presence status", slug: `presence-status-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Website", slug: `presence-status-app-${stamp}` },
  });
  const user = await prisma.user.create({ data: { email: `presence-${stamp}@example.test`, name: "P" } });
  try {
    const noon = new Date("2026-12-02T12:00:00Z");
    await presence.beat(workspace.id, user.id, noon, "BUSY");
    assert.equal(await presence.isAgentOnline(workspace.id, noon), false);
    await presence.beat(workspace.id, user.id, noon, "AWAY");
    assert.equal(await presence.isAgentOnline(workspace.id, noon), false);
    await presence.beat(workspace.id, user.id, noon, "ONLINE");
    assert.equal(await presence.isAgentOnline(workspace.id, noon), true);
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  }
});

test("a beat without a status keeps the member's own choice", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const presence = await import("@/lib/support/presence");
  const workspace = await prisma.workspace.create({ data: { name: "Presence choice", slug: `presence-choice-${Date.now()}` } });
  try {
    assert.equal(await presence.storedStatus(workspace.id, "u1"), null);
    assert.equal(await presence.beat(workspace.id, "u1"), "ONLINE");
    assert.equal(await presence.beat(workspace.id, "u1", new Date(), "AWAY"), "AWAY");
    assert.equal(await presence.beat(workspace.id, "u1"), "AWAY");
    assert.equal(await presence.storedStatus(workspace.id, "u1"), "AWAY");
  } finally {
    await prisma.supportPresence.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
