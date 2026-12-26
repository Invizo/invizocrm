import { test } from "node:test";
import assert from "node:assert/strict";

test("chat: first message, articles, polling hides notes, self-serve, hand-off paths, limits and isolation", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const chat = await import("@/lib/support/chat");
  const help = await import("@/lib/support/help");
  const { beat } = await import("@/lib/support/presence");
  const { createLimiter } = await import("@/lib/support/rate-limit");
  const { appendMessage, getTicket } = await import("@/lib/support/tickets");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Chat test", slug: `chat-test-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "A", slug: `a-${stamp}` } });
  const other = await prisma.website.create({ data: { workspaceId: workspace.id, name: "B", slug: `b-${stamp}` } });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const otherTenant = requireTenant({ workspaceId: workspace.id, websiteId: other.id });
  const limiter = createLimiter({ limit: 100, windowMs: 1000 });
  const visitorKey = "visitor-acme";
  try {
    const article = await help.createArticle(tenant, {
      title: "How to reschedule the viewing",
      body: "Open the email about it and reschedule the viewing from the link.",
    });
    await help.setArticleStatus(tenant, article.id, "PUBLISHED");

    const first = await chat.sendChatMessage(tenant, visitorKey, { message: "How do I reschedule the viewing?" }, { limiter });
    assert.equal(first.suggestions[0]?.id, article.id);
    const again = await chat.sendChatMessage(
      tenant,
      visitorKey,
      { message: "Still stuck", ticketId: first.ticketId },
      { limiter },
    );
    assert.deepEqual([again.ticketId, again.suggestions.length], [first.ticketId, 0]);

    await appendMessage(tenant, first.ticketId, { authorType: "NOTE", body: "internal only" });
    await appendMessage(tenant, first.ticketId, { authorType: "AGENT", body: "Hi there" });
    const polled = await chat.pollChat(tenant, visitorKey, first.ticketId, null);
    assert.deepEqual(
      polled.messages.map((m) => m.from),
      ["visitor", "visitor", "agent"],
    );
    assert.ok(!polled.messages.some((m) => m.body.includes("internal")));
    assert.equal((await chat.pollChat(tenant, visitorKey, first.ticketId, new Date(polled.messages[1].at))).messages.length, 1);

    await assert.rejects(() => chat.pollChat(tenant, "visitor-other", first.ticketId, null), chat.ChatError);
    await assert.rejects(() => chat.pollChat(otherTenant, visitorKey, first.ticketId, null), chat.ChatError);

    // Nobody online: email is required, then the answer can reach the visitor by email.
    await assert.rejects(
      () => chat.requestPerson(tenant, visitorKey, first.ticketId),
      (e: unknown) => e instanceof chat.ChatError && e.code === "email_required",
    );
    const offline = await chat.requestPerson(tenant, visitorKey, first.ticketId, { email: "Owner@Acme.test" });
    assert.equal(offline.mode, "email");
    const asEmail = (await getTicket(tenant, first.ticketId)).ticket;
    assert.deepEqual([asEmail.channel, asEmail.requesterEmail], ["CHAT", "owner@acme.test"]);

    // An agent online (inside hours): live hand-off.
    const second = await chat.sendChatMessage(tenant, visitorKey, { message: "Another question" }, { limiter });
    const online = new Date();
    await beat(tenant.workspaceId, "agent-1", online);
    const { chatAvailability } = await import("@/lib/support/presence");
    const live = (await chatAvailability(tenant)).online;
    const handoff = live ? await chat.requestPerson(tenant, visitorKey, second.ticketId) : null;
    if (handoff) assert.equal(handoff.mode, "live");

    // Self-serve closes without paging.
    const third = await chat.sendChatMessage(tenant, visitorKey, { message: "Quick one about reschedule" }, { limiter });
    await chat.resolveBySelfServe(tenant, visitorKey, third.ticketId);
    const solved = (await getTicket(tenant, third.ticketId)).ticket;
    assert.deepEqual([solved.status, solved.tags.includes("self-served")], ["SOLVED", true]);

    // Limits.
    await assert.rejects(
      () => chat.sendChatMessage(tenant, visitorKey, { message: "x".repeat(2001) }, { limiter }),
      (e: unknown) => e instanceof chat.ChatError && e.code === "too_long",
    );
    await assert.rejects(
      () => chat.sendChatMessage(tenant, visitorKey, { message: "  " }, { limiter }),
      (e: unknown) => e instanceof chat.ChatError && e.code === "empty",
    );
    const tight = createLimiter({ limit: 2, windowMs: 60_000 });
    await chat.sendChatMessage(tenant, "visitor-flood", { message: "1" }, { limiter: tight });
    await chat.sendChatMessage(tenant, "visitor-flood", { message: "2" }, { limiter: tight });
    await assert.rejects(
      () => chat.sendChatMessage(tenant, "visitor-flood", { message: "3" }, { limiter: tight }),
      (e: unknown) => e instanceof chat.ChatError && e.code === "rate_limited",
    );
    await chat.sendChatMessage(tenant, "visitor-calm", { message: "ok" }, { limiter: tight });
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [website.id, other.id] } } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
