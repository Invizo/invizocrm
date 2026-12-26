import { test } from "node:test";
import assert from "node:assert/strict";

test("one inbox over two websites: list, counts, unread and pulse follow the scope; an open conversation follows its own website", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const tickets = await import("@/lib/support/tickets");
  const { loadInboxPage } = await import("@/lib/support/inbox-data");
  const { supportPermissions } = await import("@/lib/support/permissions");
  const props = await import("@/lib/support/websites");
  const { requireTenant } = await import("@/lib/support/tenant");
  const { inboxPulse } = await import("@/lib/support/typing");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Unified test", slug: `unified-test-${stamp}` } });
  const foreign = await prisma.workspace.create({ data: { name: "Unified other", slug: `unified-other-${stamp}` } });
  const sales = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Sales site", slug: `unified-shop-${stamp}` },
  });
  const site = await props.createWebsite(workspace.id, { name: "Marketing site" });
  const foreignWebsite = await prisma.website.create({
    data: { workspaceId: foreign.id, name: "Foreign", slug: `unified-foreign-${stamp}` },
  });
  const agent = await prisma.user.create({ data: { email: `unified-${stamp}@example.test`, name: "Ada" } });
  const a = requireTenant({ workspaceId: workspace.id, websiteId: sales.id });
  const b = requireTenant({ workspaceId: workspace.id, websiteId: site.id });
  const both = { workspaceId: workspace.id, websiteIds: [sales.id, site.id] };
  const onlySales = { workspaceId: workspace.id, websiteIds: [sales.id] };
  const manager = supportPermissions("manager");
  const query = { view: "inbox" as const, q: "", breaching: false, ticket: null as string | null };
  try {
    await prisma.membership.create({ data: { workspaceId: workspace.id, userId: agent.id, supportLevel: "manager" } });
    const fromSales = await tickets.createTicket(a, {
      subject: "Billing",
      channel: "CHAT",
      visitorKey: "visitor-acme",
      firstMessage: { authorType: "VISITOR", body: "charged twice" },
    });
    const fromSite = await tickets.createTicket(b, {
      subject: "Pricing",
      channel: "CHAT",
      requesterName: "Visitor",
      firstMessage: { authorType: "VISITOR", body: "what does it cost" },
    });
    await tickets.createTicket(requireTenant({ workspaceId: foreign.id, websiteId: foreignWebsite.id }), {
      subject: "Elsewhere",
      channel: "CHAT",
      firstMessage: { authorType: "VISITOR", body: "hi" },
    });
    assert.equal(fromSales.number, 1);
    assert.equal(fromSite.number, 1, "numbers restart per website, which is why rows name the website");

    const all = await tickets.listTickets(both, { view: "inbox", userId: agent.id });
    assert.deepEqual(all.tickets.map((t) => t.id).sort(), [fromSales.id, fromSite.id].sort());
    assert.deepEqual(
      (await tickets.listTickets(onlySales, { view: "inbox", userId: agent.id })).tickets.map((t) => t.id),
      [fromSales.id],
    );
    // An id of another workspace in the scope adds nothing: the workspace always narrows first.
    assert.equal(
      (
        await tickets.listTickets(
          { workspaceId: workspace.id, websiteIds: [sales.id, foreignWebsite.id] },
          { view: "inbox", userId: agent.id },
        )
      ).tickets.length,
      1,
    );
    assert.deepEqual(
      [(await tickets.countViews(both, agent.id)).inbox, (await tickets.countViews(onlySales, agent.id)).inbox],
      [2, 1],
    );
    assert.deepEqual(
      [(await tickets.unreadTicketIds(both, agent.id)).length, (await tickets.unreadTicketIds(onlySales, agent.id)).length],
      [2, 1],
    );

    const [salesStamp, bothStamp] = [(await inboxPulse(onlySales, null)).stamp, (await inboxPulse(both, null)).stamp];
    await new Promise((resolve) => setTimeout(resolve, 5));
    await tickets.appendMessage(b, fromSite.id, { authorType: "VISITOR", body: "hello?" });
    assert.equal(
      (await inboxPulse(onlySales, null)).stamp,
      salesStamp,
      "a message for another website leaves a filtered inbox quiet",
    );
    assert.notEqual((await inboxPulse(both, null)).stamp, bothStamp);

    // Each website has its own saved replies, reply target and help center.
    await prisma.supportMacro.createMany({
      data: [
        { ...a, name: "Refund steps", body: "..." },
        { ...b, name: "Pricing page", body: "..." },
      ],
    });
    const always = {
      timezone: "UTC",
      days: Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((day) => [day, [0, 1440]])),
    };
    await prisma.supportSettings.update({
      where: { websiteId: site.id },
      data: { firstReplyMinutes: { NORMAL: 1 }, businessHours: always },
    });
    await prisma.supportSettings.update({ where: { websiteId: sales.id }, data: { businessHours: always } });
    const halfHourAgo = new Date(Date.now() - 30 * 60_000);
    await prisma.supportTicket.updateMany({
      where: { id: { in: [fromSales.id, fromSite.id] } },
      data: { createdAt: halfHourAgo },
    });
    const websites = await props.getWebsites(workspace.id);

    const list = await loadInboxPage(both, websites, agent.id, query, manager);
    const rowOf = (id: string) => list.rows.find((row) => row.id === id)!;
    assert.deepEqual([rowOf(fromSales.id).website, rowOf(fromSite.id).website], ["Sales site", "Marketing site"]);
    assert.equal(rowOf(fromSite.id).target?.state, "breached", "judged by the website's one-minute target");
    assert.notEqual(rowOf(fromSales.id).target?.state, "breached", "judged by the workspace's default target");
    assert.deepEqual(
      [list.counts.inbox, list.detail, list.macros, list.help],
      [2, null, [], null],
      "nothing open and two websites in view: no website-specific panels",
    );
    assert.equal(
      (await loadInboxPage(onlySales, websites, agent.id, query, manager)).help?.websiteId,
      sales.id,
      "one website in view shows its help center",
    );

    // Opened by id while the list is filtered to the other website: everything about it is the website's.
    const open = await loadInboxPage(onlySales, websites, agent.id, { ...query, ticket: fromSite.id }, manager);
    assert.deepEqual(
      open.rows.map((row) => row.id),
      [fromSales.id],
      "the list keeps its filter",
    );
    assert.deepEqual(
      [open.detail?.id, open.detail?.websiteId, open.detail?.website.name],
      [fromSite.id, site.id, "Marketing site"],
    );
    assert.deepEqual(
      open.macros.map((macro) => macro.name),
      ["Pricing page"],
    );
    assert.equal(open.help?.websiteId, site.id);
    assert.equal(
      (await loadInboxPage(both, websites, agent.id, { ...query, ticket: fromSales.id }, manager)).macros[0].name,
      "Refund steps",
    );

    // Another workspace's conversation does not open, whatever the scope says.
    const foreignTicket = await prisma.supportTicket.findFirstOrThrow({ where: { workspaceId: foreign.id } });
    assert.equal(await tickets.ticketTenant(workspace.id, foreignTicket.id), null);
    assert.equal((await loadInboxPage(both, websites, agent.id, { ...query, ticket: foreignTicket.id }, manager)).detail, null);

    // Archived: the conversation stays in the list, marked, and its help center link is not offered.
    await props.setArchived(workspace.id, site.id, true);
    const archived = await loadInboxPage(
      both,
      await props.getWebsites(workspace.id),
      agent.id,
      { ...query, ticket: fromSite.id },
      manager,
    );
    assert.equal(archived.rows.find((row) => row.id === fromSite.id)?.websiteArchived, true);
    assert.deepEqual([archived.detail?.website.archived, archived.help?.base], [true, null]);
  } finally {
    await prisma.website.deleteMany({ where: { workspaceId: { in: [workspace.id, foreign.id] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspace.id, foreign.id] } } });
    await prisma.user.deleteMany({ where: { id: agent.id } });
  }
});
