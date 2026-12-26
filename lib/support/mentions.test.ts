import { test } from "node:test";
import assert from "node:assert/strict";
import { mentionedIn } from "@/lib/support/mentions";

test("mentionedIn: names after @, longest first, not the author, whole words only", () => {
  const team = [
    { id: "1", name: "Ann" },
    { id: "2", name: "Ann Lee" },
    { id: "3", name: "Bo" },
  ];
  assert.deepEqual(mentionedIn("Can @Ann Lee check this?", team, null), ["2"]);
  assert.deepEqual(mentionedIn("@ann and @bo please look", team, null).sort(), ["1", "3"]);
  assert.deepEqual(mentionedIn("@Ann looks at it", team, "1"), [], "the author is never notified");
  assert.deepEqual(mentionedIn("email@bob.test and @Bobby", team, null), [], "@Bo inside a longer word is not a mention");
  assert.deepEqual(mentionedIn("no mention here", team, null), []);
});

test("notes: mentions notify the teammate once, threads hang off notes only", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { createTicket, appendMessage, getTicket } = await import("@/lib/support/tickets");
  const { recordMentions, unreadMentions, markMentionRead } = await import("@/lib/support/mentions");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Men", slug: `men-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "men", slug: `men-app-${stamp}` } });
  const ana = await prisma.user.create({ data: { email: `ana-${stamp}@example.test`, name: "Ana Diaz" } });
  const ben = await prisma.user.create({ data: { email: `ben-${stamp}@example.test`, name: "Ben Ito" } });
  for (const u of [ana, ben])
    await prisma.membership.create({ data: { workspaceId: workspace.id, userId: u.id, supportLevel: "agent" } });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  try {
    const ticket = await createTicket(tenant, {
      subject: "Sync broken",
      channel: "CHAT",
      requesterEmail: "m@home.test",
      firstMessage: { authorType: "VISITOR", body: "Help" },
    });
    const note = await appendMessage(tenant, ticket.id, {
      authorType: "NOTE",
      authorUserId: ana.id,
      body: "@Ben Ito can you take this?",
    });
    assert.equal(await recordMentions(tenant, { ticketId: ticket.id, body: "@Ben Ito can you take this?", authorId: ana.id }), 1);

    const unread = await unreadMentions(ben.id, workspace.id);
    assert.equal(unread.length, 1);
    assert.deepEqual([unread[0].number, unread[0].by], [1, "Ana Diaz"]);
    assert.equal((await unreadMentions(ana.id, workspace.id)).length, 0, "the author gets nothing");
    await markMentionRead(workspace.id, ana.id, unread[0].id);
    assert.equal((await unreadMentions(ben.id, workspace.id)).length, 1, "someone else cannot clear it");
    await markMentionRead(workspace.id, ben.id, unread[0].id);
    assert.equal((await unreadMentions(ben.id, workspace.id)).length, 0);

    const reply = await appendMessage(tenant, ticket.id, {
      authorType: "NOTE",
      authorUserId: ben.id,
      body: "On it",
      threadId: note.id,
    });
    assert.equal(reply.threadId, note.id);
    const visitorMessage = (await getTicket(tenant, ticket.id)).messages.find((m) => m.authorType === "VISITOR")!;
    await assert.rejects(
      () => appendMessage(tenant, ticket.id, { authorType: "NOTE", body: "x", threadId: visitorMessage.id }),
      "a thread cannot hang off a visitor message",
    );
    await assert.rejects(
      () => appendMessage(tenant, ticket.id, { authorType: "AGENT", body: "x", threadId: note.id }),
      "only notes can be threaded",
    );
    const nested = await appendMessage(tenant, ticket.id, {
      authorType: "NOTE",
      authorUserId: ana.id,
      body: "ok",
      threadId: reply.id,
    });
    assert.equal(nested.threadId, note.id, "a reply to a reply stays in the same thread");
  } finally {
    await prisma.supportMention.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.membership.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.user.deleteMany({ where: { id: { in: [ana.id, ben.id] } } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
