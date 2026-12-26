import { test } from "node:test";
import assert from "node:assert/strict";

test("typing: each side's dots reach the other, expire, end on send, and the pulse stamp moves with new messages", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const chat = await import("@/lib/support/chat");
  const { createLimiter } = await import("@/lib/support/rate-limit");
  const { appendMessage } = await import("@/lib/support/tickets");
  const { requireTenant, scopeOf } = await import("@/lib/support/tenant");
  const { inboxPulse, isTyping, setTyping, TYPING_TTL_MS } = await import("@/lib/support/typing");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Typing test", slug: `typing-test-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "A", slug: `typing-a-${stamp}` } });
  const other = await prisma.website.create({ data: { workspaceId: workspace.id, name: "B", slug: `typing-b-${stamp}` } });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const otherTenant = requireTenant({ workspaceId: workspace.id, websiteId: other.id });
  const limiter = createLimiter({ limit: 100, windowMs: 1000 });
  const visitorKey = "visitor-acme";
  try {
    const { ticketId } = await chat.sendChatMessage(tenant, visitorKey, { message: "Hello" }, { limiter, skipBot: true });
    const quiet = await inboxPulse(scopeOf(tenant), ticketId);
    assert.equal(quiet.typing, false);

    // Visitor writes: the agent's pulse shows it under any website filter of the workspace; another workspace's pulse and another visitorKey's signal do not.
    await chat.chatTyping(tenant, visitorKey, ticketId, true);
    assert.equal((await inboxPulse(scopeOf(tenant), ticketId)).typing, true);
    assert.equal((await inboxPulse(scopeOf(otherTenant), ticketId)).typing, true);
    assert.equal((await inboxPulse({ workspaceId: "another-workspace", websiteIds: [website.id] }, ticketId)).typing, false);
    await assert.rejects(() => chat.chatTyping(tenant, "visitor-other", ticketId, true), chat.ChatError);
    assert.equal(await isTyping(workspace.id, ticketId, "visitor", new Date(Date.now() + TYPING_TTL_MS + 1)), false);

    // Sending ends the visitor's dots and moves the stamp, which is what makes the open inbox refetch.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await chat.sendChatMessage(tenant, visitorKey, { message: "Anyone there?", ticketId }, { limiter, skipBot: true });
    const after = await inboxPulse(scopeOf(tenant), ticketId);
    assert.equal(after.typing, false);
    assert.notEqual(after.stamp, quiet.stamp);
    assert.equal((await inboxPulse(scopeOf(tenant), ticketId)).stamp, after.stamp);

    // Agent writes: the visitor's poll shows it until the reply lands.
    await setTyping(workspace.id, ticketId, "agent", true);
    assert.equal((await chat.pollChat(tenant, visitorKey, ticketId, null)).typing, true);
    await appendMessage(tenant, ticketId, { authorType: "AGENT", body: "Here now" });
    assert.equal((await chat.pollChat(tenant, visitorKey, ticketId, null)).typing, false);
    await setTyping(workspace.id, ticketId, "agent", true);
    await setTyping(workspace.id, ticketId, "agent", false);
    assert.equal(await isTyping(workspace.id, ticketId, "agent"), false);
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [website.id, other.id] } } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});

test("early typing: a first message being written names the website to those in scope, expires, and creates nothing", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const chat = await import("@/lib/support/chat");
  const { createLimiter } = await import("@/lib/support/rate-limit");
  const { requireTenant, scopeOf } = await import("@/lib/support/tenant");
  const { inboxPulse, TYPING_TTL_MS } = await import("@/lib/support/typing");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Early typing test", slug: `early-typing-test-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "Alpha", slug: `early-a-${stamp}` } });
  const other = await prisma.website.create({ data: { workspaceId: workspace.id, name: "Beta", slug: `early-b-${stamp}` } });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const otherTenant = requireTenant({ workspaceId: workspace.id, websiteId: other.id });
  const everything = { workspaceId: workspace.id, websiteIds: [website.id, other.id] };
  const writing = async (scope = everything, now = new Date()) => (await inboxPulse(scope, null, null, now)).writing;
  const created = async () => ({
    tickets: await prisma.supportTicket.count({ where: { workspaceId: workspace.id } }),
    leads: await prisma.supportVisitor.count({ where: { workspaceId: workspace.id } }),
    notices: await prisma.supportNotificationState.count({ where: { workspaceId: workspace.id } }),
  });
  try {
    assert.deepEqual(await writing(), []);
    await chat.chatTyping(tenant, "visitor-one", null, true);
    await chat.chatTyping(tenant, "visitor-two", null, true);
    // Two visitors on one website are one line, and nothing but the signal exists.
    assert.deepEqual(await writing(), ["Alpha"]);
    assert.deepEqual(await created(), { tickets: 0, leads: 0, notices: 0 });
    await chat.chatTyping(otherTenant, "visitor-one", null, true);
    assert.deepEqual(await writing(), ["Alpha", "Beta"]);

    // Only the websites in view, and never another workspace's.
    assert.deepEqual(await writing(scopeOf(otherTenant)), ["Beta"]);
    assert.deepEqual(await writing({ workspaceId: "another-workspace", websiteIds: [website.id] }), []);

    assert.deepEqual(await writing(everything, new Date(Date.now() + TYPING_TTL_MS + 1)), []);

    // Stopping and sending both end it, each for that visitor alone.
    await chat.chatTyping(tenant, "visitor-two", null, false);
    await chat.sendChatMessage(
      tenant,
      "visitor-one",
      { message: "Hello" },
      { limiter: createLimiter({ limit: 10, windowMs: 1000 }), skipBot: true },
    );
    assert.deepEqual(await writing(), ["Beta"]);
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [website.id, other.id] } } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});

test("who writes in a conversation is told only to those who may open it", async () => {
  const { openTicket } = await import("@/lib/support/typing");
  const { builtInPermissions } = await import("@/lib/support/permissions");
  const { supportWorld } = await import("@/tests/support/support");
  const world = await supportWorld();
  const other = await supportWorld("Another");
  try {
    const [mina, omar] = [await world.member("Mina", "junior"), await world.member("Omar", "agent")];
    const asker = (userId: string, level: "junior" | "agent") => ({
      workspaceId: world.workspaceId,
      userId,
      permissions: builtInPermissions(level),
    });
    const [free, hers, his] = [await world.ticket(), await world.ticket(mina), await world.ticket(omar)];
    assert.deepEqual(await Promise.all([free, hers, his].map((id) => openTicket(asker(mina, "junior"), id))), [free, hers, null]);
    assert.equal(await openTicket(asker(omar, "agent"), hers), hers);
    assert.equal(await openTicket(asker(omar, "agent"), await other.ticket()), null, "another workspace");
    assert.equal(await openTicket(asker(omar, "agent"), null), null);
  } finally {
    await world.cleanup();
    await other.cleanup();
  }
});
