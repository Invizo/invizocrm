import { test } from "node:test";
import assert from "node:assert/strict";

test("notifications: visitor replies, assignment, own action, isolation and mark read", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { createTicket, appendMessage, assignTicket } = await import("@/lib/support/tickets");
  const { loadNotificationFeed, markTicketNotificationsRead, notifyAssigned } = await import("@/lib/support/notifications");
  const { tellAssignee } = await import("@/lib/support/assignment-email");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Not", slug: `not-${stamp}` } });
  const other = await prisma.workspace.create({ data: { name: "Not2", slug: `not2-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "not", slug: `not-app-${stamp}` } });
  const ana = await prisma.user.create({ data: { email: `na-${stamp}@example.test`, name: "Ana" } });
  const ben = await prisma.user.create({ data: { email: `nb-${stamp}@example.test`, name: "Ben" } });
  await prisma.membership.createMany({
    data: [ana, ben].map((user) => ({ workspaceId: workspace.id, userId: user.id, supportLevel: "agent" as const })),
  });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  try {
    const ticket = await createTicket(tenant, {
      subject: "Charged twice",
      channel: "CHAT",
      requesterName: "Visitor",
      firstMessage: { authorType: "VISITOR", body: "my card was charged twice" },
    });

    const first = await loadNotificationFeed(ana.id, workspace.id);
    assert.equal(first.unread, 1);
    assert.equal(first.entries[0].kind, "NEW");
    assert.equal(first.entries[0].snippet, "my card was charged twice");
    assert.equal((await loadNotificationFeed(ana.id, other.id)).unread, 0, "another workspace sees nothing");

    await markTicketNotificationsRead(workspace.id, ana.id, ticket.id);
    await prisma.supportReadState.create({
      data: { workspaceId: workspace.id, websiteId: website.id, userId: ana.id, ticketId: ticket.id },
    });
    assert.equal((await loadNotificationFeed(ana.id, workspace.id)).unread, 0, "read ticket clears");
    assert.equal((await loadNotificationFeed(ben.id, workspace.id)).unread, 1, "Ben still has it unread");

    await new Promise((r) => setTimeout(r, 5100));
    await appendMessage(tenant, ticket.id, { authorType: "VISITOR", body: "any news?" });
    const reply = await loadNotificationFeed(ana.id, workspace.id);
    assert.equal(reply.unread, 1);
    assert.equal(reply.entries[0].kind, "REPLY");

    await assignTicket(tenant, ticket.id, ben.id);
    const mail: { to: string; subject: string; text: string }[] = [];
    const send = async (message: { to: string; subject: string; text: string }) => void mail.push(message);
    await tellAssignee({ ...tenant, ticketId: ticket.id, assigneeId: ben.id, byUserId: ana.id }, { send });
    assert.equal(mail.length, 1);
    assert.equal(mail[0].to, ben.email);
    assert.match(mail[0].subject, /^Assigned to you: [A-Z]{2,5}-\d+ Charged twice$/);
    assert.match(mail[0].text, /Ana assigned you a support conversation in not\./);
    assert.ok(mail[0].text.includes(`/support/inbox?ticket=${ticket.id}`));
    assert.ok(!mail[0].text.includes("my card was charged twice"), "visitor messages stay in the inbox");
    // A routing assignment sends no mail, and a mail failure never undoes the assignment.
    await notifyAssigned({ ...tenant, ticketId: ticket.id, assigneeId: ben.id, byUserId: null });
    assert.equal(mail.length, 1);
    await tellAssignee(
      { ...tenant, ticketId: ticket.id, assigneeId: ben.id, byUserId: ana.id },
      {
        send: async () => {
          throw new Error("mail is down");
        },
      },
    );
    const assigned = await loadNotificationFeed(ben.id, workspace.id);
    assert.equal(assigned.unread, 1, "one entry per ticket");
    assert.equal(assigned.entries[0].kind, "ASSIGNED");

    await tellAssignee({ ...tenant, ticketId: ticket.id, assigneeId: ana.id, byUserId: ana.id }, { send });
    assert.equal(mail.length, 1);
    assert.equal(
      await prisma.supportNotificationState.count({ where: { userId: ana.id, kind: "ASSIGNED" } }),
      0,
      "own assignment is silent",
    );

    await prisma.supportTicket.update({ where: { id: ticket.id }, data: { isSpam: true } });
    assert.equal((await loadNotificationFeed(ben.id, workspace.id)).unread, 0, "spam never notifies");
  } finally {
    await prisma.supportNotificationState.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.supportReadState.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.supportMessage.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.supportTicket.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.supportSettings.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.website.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.user.deleteMany({ where: { id: { in: [ana.id, ben.id] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspace.id, other.id] } } });
  }
});

test("new-conversation notifications follow responsibility; assigned ones reach every website", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { createTicket, assignTicket } = await import("@/lib/support/tickets");
  const { loadNotificationFeed } = await import("@/lib/support/notifications");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Not resp", slug: `not-resp-${stamp}` } });
  const [site, docs] = await Promise.all(
    ["site", "docs"].map((name) =>
      prisma.website.create({ data: { workspaceId: workspace.id, name, slug: `not-resp-${name}-${stamp}` } }),
    ),
  );
  const [ada, carl] = await Promise.all(
    ["ada", "carl"].map((name) => prisma.user.create({ data: { email: `nr-${name}-${stamp}@example.test`, name } })),
  );
  const onSite = requireTenant({ workspaceId: workspace.id, websiteId: site.id });
  const onDocs = requireTenant({ workspaceId: workspace.id, websiteId: docs.id });
  const subjects = async (userId: string) =>
    (await loadNotificationFeed(userId, workspace.id)).entries.map((entry) => entry.subject).sort();
  try {
    await prisma.membership.createMany({
      data: [ada, carl].map((user) => ({ workspaceId: workspace.id, userId: user.id, supportLevel: "agent" as const })),
    });
    await prisma.supportWebsiteMember.create({ data: { workspaceId: workspace.id, websiteId: site.id, userId: ada.id } });
    await createTicket(onSite, {
      subject: "On the site",
      channel: "CHAT",
      requesterName: "V",
      firstMessage: { authorType: "VISITOR", body: "hello" },
    });
    const elsewhere = await createTicket(onDocs, {
      subject: "On the docs",
      channel: "CHAT",
      requesterName: "V",
      firstMessage: { authorType: "VISITOR", body: "hello" },
    });

    assert.deepEqual(
      await subjects(ada.id),
      ["On the site"],
      "responsible for the site only: the docs conversation does not notify her",
    );
    assert.deepEqual(await subjects(carl.id), ["On the docs", "On the site"], "responsible for nothing: every website notifies");

    await assignTicket(onDocs, elsewhere.id, ada.id);
    assert.deepEqual(
      await subjects(ada.id),
      ["On the docs", "On the site"],
      "assigned to her, so it notifies whatever the website",
    );

    // Responsibility for an archived website alone does not silence the others.
    await prisma.supportTicket.update({ where: { id: elsewhere.id }, data: { assigneeId: null } });
    await prisma.website.update({ where: { id: site.id }, data: { archivedAt: new Date() } });
    assert.equal((await subjects(ada.id)).includes("On the docs"), true);
  } finally {
    await prisma.supportNotificationState.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.website.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.user.deleteMany({ where: { id: { in: [ada.id, carl.id] } } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
