import { test } from "node:test";
import assert from "node:assert/strict";

test("tickets: transitions, notes, reopen, first response and tenant isolation", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const tickets = await import("@/lib/support/tickets");
  const { requireTenant, scopeOf, TenantRequiredError } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspaceA = await prisma.workspace.create({ data: { name: "Support test A", slug: `support-test-a-${stamp}` } });
  const workspaceB = await prisma.workspace.create({ data: { name: "Support test B", slug: `support-test-b-${stamp}` } });
  const websiteA = await prisma.website.create({
    data: { workspaceId: workspaceA.id, name: "Website A", slug: `app-a-${stamp}` },
  });
  const websiteB = await prisma.website.create({
    data: { workspaceId: workspaceB.id, name: "Website B", slug: `app-b-${stamp}` },
  });
  const a = requireTenant({ workspaceId: workspaceA.id, websiteId: websiteA.id });
  const b = requireTenant({ workspaceId: workspaceB.id, websiteId: websiteB.id });
  try {
    const t1 = await tickets.createTicket(a, {
      subject: "Refund",
      channel: "CHAT",
      visitorKey: "visitor-x",
      firstMessage: { authorType: "VISITOR", body: "Hi" },
    });
    const t2 = await tickets.createTicket(a, { subject: "Second", channel: "CHAT" });
    assert.deepEqual([t1.number, t2.number], [1, 2]);

    await tickets.appendMessage(a, t1.id, { authorType: "NOTE", body: "internal" });
    assert.equal((await tickets.getTicket(a, t1.id)).ticket.firstResponseAt, null);

    await tickets.appendMessage(a, t1.id, { authorType: "AGENT", body: "Reply", setPending: true });
    const replied = (await tickets.getTicket(a, t1.id)).ticket;
    assert.deepEqual([replied.status, replied.firstResponseAt !== null], ["PENDING", true]);

    await tickets.changeStatus(a, t1.id, "SOLVED");
    await tickets.appendMessage(a, t1.id, { authorType: "VISITOR", body: "Still broken" });
    const reopened = (await tickets.getTicket(a, t1.id)).ticket;
    assert.deepEqual([reopened.status, reopened.solvedAt], ["OPEN", null]);

    await tickets.setTags(a, t1.id, [" Billing ", "billing"]);
    assert.deepEqual((await tickets.getTicket(a, t1.id)).ticket.tags, ["billing"]);

    const counts = await tickets.countViews(scopeOf(a), "user-1");
    const listed = await tickets.listTickets(scopeOf(a), { view: "inbox", userId: "user-1" });
    assert.equal(counts.inbox, listed.tickets.length);

    const page1 = await tickets.listTickets(scopeOf(a), { view: "inbox", userId: "user-1", limit: 1 });
    const page2 = await tickets.listTickets(scopeOf(a), { view: "inbox", userId: "user-1", limit: 1, cursor: page1.nextCursor });
    assert.notEqual(page1.tickets[0].id, page2.tickets[0].id);

    await assert.rejects(() => tickets.getTicket(b, t1.id), tickets.TicketNotFoundError);
    await assert.rejects(() => tickets.changeStatus(b, t1.id, "SOLVED"), tickets.TicketNotFoundError);
    assert.deepEqual((await tickets.listTickets(scopeOf(b), { view: "inbox", userId: "user-1" })).tickets, []);
    assert.throws(() => requireTenant({ workspaceId: workspaceA.id }), TenantRequiredError);
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [websiteA.id, websiteB.id] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceA.id, workspaceB.id] } } });
  }
});

test("tickets: starred and unread views are per member", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const tickets = await import("@/lib/support/tickets");
  const { requireTenant, scopeOf } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Star test", slug: `star-test-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Star app", slug: `star-app-${stamp}` },
  });
  const ana = await prisma.user.create({ data: { name: "Ana", email: `ana-${stamp}@example.test` } });
  const ben = await prisma.user.create({ data: { name: "Ben", email: `ben-${stamp}@example.test` } });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  try {
    const one = await tickets.createTicket(t, {
      subject: "One",
      channel: "CHAT",
      firstMessage: { authorType: "VISITOR", body: "Hi" },
    });
    await tickets.createTicket(t, { subject: "Two", channel: "CHAT", firstMessage: { authorType: "VISITOR", body: "Hello" } });

    assert.equal((await tickets.countViews(scopeOf(t), ana.id)).unread, 2);
    await tickets.setStarred(t, ana.id, one.id, true);

    const anaCounts = await tickets.countViews(scopeOf(t), ana.id);
    const benCounts = await tickets.countViews(scopeOf(t), ben.id);
    assert.deepEqual([anaCounts.starred, benCounts.starred], [1, 0]);
    assert.equal(anaCounts.unread, 2, "starring is not reading");
    assert.deepEqual(
      (await tickets.listTickets(scopeOf(t), { view: "starred", userId: ana.id })).tickets.map((x) => x.id),
      [one.id],
    );

    await tickets.setStarred(t, ana.id, one.id, false);
    assert.equal((await tickets.countViews(scopeOf(t), ana.id)).starred, 0);

    await tickets.appendMessage(t, one.id, { authorType: "VISITOR", body: "Still there?" });
    assert.equal(
      (await tickets.listTickets(scopeOf(t), { view: "inbox", userId: ana.id })).tickets[0].id,
      one.id,
      "a new message moves the conversation to the top",
    );
    assert.equal((await tickets.unreadMessageCounts(workspace.id, ana.id, [one.id])).get(one.id), 2);
    await prisma.supportReadState.upsert({
      where: { userId_ticketId: { userId: ana.id, ticketId: one.id } },
      create: { ...t, userId: ana.id, ticketId: one.id, readAt: new Date() },
      update: { readAt: new Date() },
    });
    assert.equal((await tickets.unreadMessageCounts(workspace.id, ana.id, [one.id])).get(one.id), undefined);
    assert.equal(
      (await tickets.unreadMessageCounts(workspace.id, ben.id, [one.id])).get(one.id),
      2,
      "each member has their own count",
    );
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.user.deleteMany({ where: { id: { in: [ana.id, ben.id] } } });
  }
});

test("tickets: a quoted reference finds the conversation in any view, only inside the websites shown", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const tickets = await import("@/lib/support/tickets");
  const { requireTenant, scopeOf } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Ref test", slug: `ref-test-${stamp}` } });
  const mk = async (n: string) =>
    requireTenant({
      workspaceId: workspace.id,
      websiteId: (await prisma.website.create({ data: { workspaceId: workspace.id, name: n, slug: `ref-${n}-${stamp}` } })).id,
    });
  const a = await mk("a");
  const b = await mk("b");
  const found = async (search: string, view: "inbox" | "solved" = "inbox") =>
    (await tickets.listTickets(scopeOf(a), { view, userId: "u", filters: { search } })).tickets.map((x) => x.subject);
  try {
    const old = await tickets.createTicket(a, {
      subject: "Old billing question",
      channel: "CHAT",
      firstMessage: { authorType: "VISITOR", body: "Hi" },
    });
    await tickets.createTicket(a, {
      subject: "Error 1 on save",
      channel: "CHAT",
      firstMessage: { authorType: "VISITOR", body: "Hi" },
    });
    await tickets.createTicket(b, {
      subject: "Another website",
      channel: "CHAT",
      firstMessage: { authorType: "VISITOR", body: "Hi" },
    });
    await tickets.changeStatus(a, old.id, "SOLVED");

    assert.deepEqual(await found("#1"), ["Old billing question"], "solved long ago, still found by reference");
    assert.deepEqual(await found(" #1 ", "solved"), ["Old billing question"]);
    // A bare number stays an ordinary search that also matches the reference. The default view reaches every status.
    assert.deepEqual((await found("1")).sort(), ["Error 1 on save", "Old billing question"]);
    assert.deepEqual(await found("1", "solved"), ["Old billing question"]);
    assert.deepEqual(await found("2"), ["Error 1 on save"]);
    assert.deepEqual(await found("#999"), []);
    assert.deepEqual(await found("#99999999999"), []);
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [a.websiteId, b.websiteId] } } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
