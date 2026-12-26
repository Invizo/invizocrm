import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupportLevel } from "@prisma/client";

async function world() {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { requireTenant } = await import("@/lib/support/tenant");
  const { beat } = await import("@/lib/support/presence");
  const { createTicket } = await import("@/lib/support/tickets");
  const stamp = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  const workspace = await prisma.workspace.create({ data: { name: "Assign test", slug: `assign-test-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "A", slug: `a-${stamp}` } });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const userIds: string[] = [];
  const member = async (name: string, supportLevel: SupportLevel, status: "ONLINE" | "BUSY" | "AWAY" | null = "ONLINE") => {
    const user = await prisma.user.create({ data: { name, email: `${name}-${stamp}@assign.test` } });
    userIds.push(user.id);
    await prisma.membership.create({ data: { workspaceId: workspace.id, userId: user.id, supportLevel } });
    if (status) await beat(workspace.id, user.id, new Date(), status);
    return user.id;
  };
  const chat = (over: { assigneeId?: string; priority?: "NORMAL" | "URGENT"; tags?: string[] } = {}) =>
    createTicket(tenant, {
      subject: "Chat",
      channel: "CHAT",
      visitorKey: "visitor-shop",
      priority: over.priority,
      tags: over.tags,
    }).then(async (ticket) => {
      if (over.assigneeId) await prisma.supportTicket.update({ where: { id: ticket.id }, data: { assigneeId: over.assigneeId } });
      return ticket.id;
    });
  // A second website of the same workspace, with its own chats.
  const second = async (name = "B") => {
    const other = await prisma.website.create({
      data: { workspaceId: workspace.id, name, slug: `${name.toLowerCase()}-${stamp}` },
    });
    const otherTenant = requireTenant({ workspaceId: workspace.id, websiteId: other.id });
    const otherChat = (over: { assigneeId?: string; priority?: "NORMAL" | "URGENT" } = {}) =>
      createTicket(otherTenant, { subject: "Chat", channel: "CHAT", requesterName: "Visitor", priority: over.priority }).then(
        async (ticket) => {
          if (over.assigneeId)
            await prisma.supportTicket.update({ where: { id: ticket.id }, data: { assigneeId: over.assigneeId } });
          return ticket.id;
        },
      );
    return { tenant: otherTenant, chat: otherChat };
  };
  const responsible = (websiteId: number, userIds: string[]) =>
    prisma.supportWebsiteMember.createMany({ data: userIds.map((userId) => ({ workspaceId: workspace.id, websiteId, userId })) });
  const cleanup = async () => {
    await prisma.website.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.supportAgentProfile.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  };
  return { prisma, tenant, member, chat, second, responsible, beat, cleanup };
}

test("hand-offs go to the least loaded online agent and skip busy or full ones", async () => {
  const { autoAssign, setCapacity } = await import("@/lib/support/assignment");
  const w = await world();
  try {
    const ann = await w.member("ann", "agent");
    const bob = await w.member("bob", "agent");
    const busy = await w.member("busy", "manager", "BUSY");
    await w.member("offline", "manager", null);
    for (let i = 0; i < 3; i++) await w.chat({ assigneeId: ann });
    await w.chat({ assigneeId: bob });
    assert.equal(await autoAssign(w.tenant, await w.chat()), bob, "1 open beats 3 open");

    // Everyone full: bob at a capacity of 2, ann lowered to 3.
    await setCapacity(w.tenant.workspaceId, bob, 2);
    await setCapacity(w.tenant.workspaceId, ann, 3);
    const queued = await w.chat();
    assert.equal(await autoAssign(w.tenant, queued), null, "full agents and a busy manager leave it in the shared queue");
    assert.equal((await w.prisma.supportTicket.findUnique({ where: { id: queued } }))?.assigneeId, null);
    assert.notEqual(busy, null);
  } finally {
    await w.cleanup();
  }
});

test("an urgent chat with only a junior online waits in the shared queue", async () => {
  const { autoAssign } = await import("@/lib/support/assignment");
  const w = await world();
  try {
    const junior = await w.member("jo", "junior");
    assert.equal(await autoAssign(w.tenant, await w.chat({ priority: "URGENT" })), null);
    assert.equal(await autoAssign(w.tenant, await w.chat()), junior, "a normal chat still reaches the junior");
    await w.prisma.supportWorkspaceSettings.upsert({
      where: { workspaceId: w.tenant.workspaceId },
      update: { agentOnlyTags: ["api"] },
      create: { workspaceId: w.tenant.workspaceId, agentOnlyTags: ["api"] },
    });
    assert.equal(await autoAssign(w.tenant, await w.chat({ tags: ["api"] })), null, "a technical tag keeps the junior out");
  } finally {
    await w.cleanup();
  }
});

test("two simultaneous hand-offs never give one agent more than their capacity", async () => {
  const { autoAssign, setCapacity } = await import("@/lib/support/assignment");
  const w = await world();
  try {
    const solo = await w.member("solo", "agent");
    await setCapacity(w.tenant.workspaceId, solo, 1);
    const [first, second] = [await w.chat(), await w.chat()];
    const results = await Promise.all([autoAssign(w.tenant, first), autoAssign(w.tenant, second)]);
    assert.deepEqual(results.filter(Boolean), [solo], "exactly one of the two is assigned");
    assert.equal(await w.prisma.supportTicket.count({ where: { websiteId: w.tenant.websiteId, assigneeId: solo } }), 1);
  } finally {
    await w.cleanup();
  }
});

test("escalation reaches the chosen level, and a freed agent is offered the oldest waiting hand-off", async () => {
  const { autoAssign, offerNext, loadWorkload } = await import("@/lib/support/assignment");
  const { listTickets } = await import("@/lib/support/tickets");
  const { scopeOf } = await import("@/lib/support/tenant");
  const w = await world();
  try {
    const junior = await w.member("jo", "junior");
    const tech = await w.member("tess", "agent");
    const escalated = await w.chat({ assigneeId: junior, tags: ["escalated"] });
    assert.equal(
      await autoAssign(w.tenant, escalated, { levels: ["manager"], exclude: junior }),
      null,
      "no manager online: shared queue",
    );
    const forJunior = await listTickets(scopeOf(w.tenant), { view: "unassigned", userId: junior, junior: true });
    assert.equal(
      forJunior.tickets.some((ticket) => ticket.id === escalated),
      false,
      "hidden from the junior claim list",
    );
    const forTech = await listTickets(scopeOf(w.tenant), { view: "unassigned", userId: tech });
    assert.equal(
      forTech.tickets.some((ticket) => ticket.id === escalated),
      true,
    );
    assert.equal(await autoAssign(w.tenant, escalated, { levels: ["agent"], exclude: junior }), tech);

    const waiting = await w.chat({ tags: ["handed-off"] });
    assert.deepEqual(await offerNext(w.tenant.workspaceId, tech), { id: waiting, websiteId: w.tenant.websiteId });
    assert.equal(await offerNext(w.tenant.workspaceId, tech), null, "nothing else is waiting");

    const workload = await loadWorkload(w.tenant.workspaceId);
    assert.deepEqual(
      workload.map((row) => [row.userId, row.open, row.capacity, row.status]),
      [
        [tech, 2, 5, "ONLINE"],
        [junior, 0, 3, "ONLINE"],
      ],
    );
  } finally {
    await w.cleanup();
  }
});

test("capacity is one number across websites: chats of another website fill it", async () => {
  const { autoAssign, loadWorkload, offerNext, setCapacity } = await import("@/lib/support/assignment");
  const w = await world();
  try {
    const site = await w.second();
    const ann = await w.member("ann", "agent");
    const bob = await w.member("bob", "agent");
    await setCapacity(w.tenant.workspaceId, ann, 2);
    await w.chat({ assigneeId: ann });
    await site.chat({ assigneeId: ann });
    await site.chat({ assigneeId: bob });
    await site.chat({ assigneeId: bob });
    assert.equal(await autoAssign(w.tenant, await w.chat()), bob, "ann is full with one chat in each website");
    assert.equal(await autoAssign(site.tenant, await site.chat()), bob);

    const rows = await loadWorkload(w.tenant.workspaceId);
    const annRow = rows.find((row) => row.userId === ann)!;
    assert.deepEqual([annRow.open, annRow.capacity], [2, 2]);
    assert.deepEqual(
      annRow.byWebsite.sort((x, y) => x.websiteId - y.websiteId),
      [
        { websiteId: w.tenant.websiteId, open: 1 },
        { websiteId: site.tenant.websiteId, open: 1 },
      ],
    );
    assert.equal(rows.find((row) => row.userId === bob)!.open, 4);

    // One presence row per member serves every website.
    assert.equal(await w.prisma.supportPresence.count({ where: { userId: ann } }), 1);
    // A freed agent is offered the oldest waiting hand-off of any website.
    const waiting = await site.chat();
    await w.prisma.supportTicket.update({ where: { id: waiting }, data: { tags: ["handed-off"] } });
    assert.deepEqual(await offerNext(w.tenant.workspaceId, bob), { id: waiting, websiteId: site.tenant.websiteId });
  } finally {
    await w.cleanup();
  }
});

test("responsible members are asked first, then the rest of the team, then the shared queue", async () => {
  const { autoAssign, loadWorkload, setCapacity } = await import("@/lib/support/assignment");
  const w = await world();
  try {
    const site = await w.second("Site");
    const ada = await w.member("ada", "agent");
    const carl = await w.member("carl", "agent");
    await w.responsible(site.tenant.websiteId, [ada]);
    await site.chat({ assigneeId: ada });
    await site.chat({ assigneeId: ada });

    // Responsible member available: Ada takes it although Carl has fewer open chats.
    assert.equal(await autoAssign(site.tenant, await site.chat()), ada);
    // A website nobody is responsible for is assigned as before.
    assert.equal(await autoAssign(w.tenant, await w.chat()), carl);
    assert.deepEqual(
      (await loadWorkload(w.tenant.workspaceId)).map((row) => [row.userId, row.responsibleFor]).sort(),
      [
        [ada, [site.tenant.websiteId]],
        [carl, []],
      ].sort(),
    );

    // Responsible members busy: at capacity first, then away.
    await setCapacity(w.tenant.workspaceId, ada, 3);
    assert.equal(await autoAssign(site.tenant, await site.chat()), carl, "ada is at capacity");
    await setCapacity(w.tenant.workspaceId, ada, null);
    await w.beat(w.tenant.workspaceId, ada, new Date(), "AWAY");
    assert.equal(await autoAssign(site.tenant, await site.chat()), carl, "ada is away");

    // Nobody available: it stays unassigned in the shared queue.
    await w.beat(w.tenant.workspaceId, carl, new Date(), "BUSY");
    const queued = await site.chat();
    assert.equal(await autoAssign(site.tenant, queued), null);
    assert.equal((await w.prisma.supportTicket.findUnique({ where: { id: queued } }))?.assigneeId, null);
  } finally {
    await w.cleanup();
  }
});

test("an urgent chat of a website whose only responsible member is a junior goes to technical support, or waits", async () => {
  const { autoAssign } = await import("@/lib/support/assignment");
  const w = await world();
  try {
    const site = await w.second("Site");
    const junior = await w.member("jo", "junior");
    await w.responsible(site.tenant.websiteId, [junior]);
    assert.equal(
      await autoAssign(site.tenant, await site.chat({ priority: "URGENT" })),
      null,
      "no eligible member online: shared queue",
    );
    const tech = await w.member("tess", "agent");
    assert.equal(await autoAssign(site.tenant, await site.chat({ priority: "URGENT" })), tech);
    assert.equal(await autoAssign(site.tenant, await site.chat()), junior, "an ordinary chat goes to the responsible junior");
  } finally {
    await w.cleanup();
  }
});
