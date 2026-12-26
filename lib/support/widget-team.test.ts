import { test } from "node:test";
import assert from "node:assert/strict";

test("the chat header: nothing about members without the setting, honest availability with and without it", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { publicTeam } = await import("@/lib/support/widget-team");
  const { beat } = await import("@/lib/support/presence");
  const { requireTenant } = await import("@/lib/support/tenant");
  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Team face test", slug: `face-test-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "A", slug: `face-app-${stamp}` } });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const people = [
    { key: "owner", name: "Olivia Owner", kind: "ADMIN" as const, supportLevel: null, image: null },
    { key: "marketing", name: "Mara Marketing", kind: "REGULAR" as const, supportLevel: null, image: null },
    {
      key: "junior",
      name: "jonas Junior",
      kind: "REGULAR" as const,
      supportLevel: "junior" as const,
      image: "https://img.example.com/j.png",
    },
    { key: "tech", name: "", kind: "REGULAR" as const, supportLevel: "agent" as const, image: null },
    {
      key: "manager",
      name: "Zoe Manager",
      kind: "REGULAR" as const,
      supportLevel: "manager" as const,
      image: "data:image/png;base64,AAAA",
    },
    { key: "gone", name: "Wes Gone", kind: "REGULAR" as const, supportLevel: "manager" as const, image: null },
  ];
  const ids: Record<string, string> = {};
  try {
    for (const p of people) {
      const user = await prisma.user.create({ data: { name: p.name, image: p.image, email: `${p.key}-${stamp}@example.com` } });
      ids[p.key] = user.id;
      await prisma.membership.create({
        data: {
          workspaceId: workspace.id,
          userId: user.id,
          kind: p.kind,
          supportLevel: p.supportLevel,
          deactivatedAt: p.key === "gone" ? new Date() : null,
        },
      });
    }
    // A Sunday, when support is closed. During support hours the team counts as online without anyone present.
    const now = new Date("2026-08-02T12:00:00Z");
    assert.deepEqual(await publicTeam(tenant, false, now), { faces: [], online: false, lastActiveAt: null }, "never active");
    assert.equal((await publicTeam(tenant, false, new Date("2026-08-05T12:00:00Z"))).online, true, "a Wednesday at noon");

    const earlier = new Date(now.getTime() - 3 * 3_600_000);
    await beat(workspace.id, ids.junior, earlier);
    // Someone deactivated, and someone outside the workspace, say nothing about the team.
    await beat(workspace.id, ids.gone, now);
    await beat(workspace.id, "stranger", now);
    assert.deepEqual(
      await publicTeam(tenant, false, now),
      { faces: [], online: false, lastActiveAt: earlier.toISOString() },
      "last active",
    );

    await beat(workspace.id, ids.owner, now, "AWAY");
    assert.equal((await publicTeam(tenant, false, now)).online, false, "away is not online");
    await beat(workspace.id, ids.owner, now, "ONLINE");
    const off = await publicTeam(tenant, false, now);
    assert.deepEqual([off.online, off.faces], [true, []], "online, faces off");
    assert.deepEqual(Object.keys(off).sort(), ["faces", "lastActiveAt", "online"]);

    // Support levels in order, then admins; people without support are left out, and so is anyone with neither a picture nor a name.
    const on = await publicTeam(tenant, true, now);
    assert.deepEqual(on.faces, [{ initial: "Z" }, { image: "https://img.example.com/j.png", initial: "J" }, { initial: "O" }]);
    await prisma.supportWebsiteMember.create({ data: { workspaceId: workspace.id, websiteId: website.id, userId: ids.owner } });
    const led = await publicTeam(tenant, true, now);
    assert.deepEqual(led.faces[0], { initial: "O" }, "whoever is responsible comes first");
    assert.equal(led.faces.length, 3);
    assert.doesNotMatch(JSON.stringify(led), /Mara|Zoe|Olivia|@example/);
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.supportPresence.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(ids) } } });
  }
});
