import { test } from "node:test";
import assert from "node:assert/strict";

test("the chat's home: published help of this website, and only the visitor's own conversations", async () => {
  process.env.INVIZO_INGEST_SECRET ||= "test-secret-for-widget";
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const widget = await import("@/lib/support/widget");
  const pub = await import("@/lib/support/public-chat");
  const help = await import("@/lib/support/help");
  const home = await import("@/lib/support/visitor-home");
  const { appendMessage } = await import("@/lib/support/tickets");
  const { signToken } = await import("@/lib/support/widget-token");
  const { createLimiter } = await import("@/lib/support/rate-limit");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const origin = "https://homes.example.com";
  const workspace = await prisma.workspace.create({ data: { name: "Home", slug: `home-${stamp}` } });
  const mk = async (n: string) => {
    const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: n, slug: `home-${n}-${stamp}` } });
    return { website, t: requireTenant({ workspaceId: workspace.id, websiteId: website.id }) };
  };
  const a = await mk("a");
  const b = await mk("b");
  const base = {
    allowedDomains: ["homes.example.com"],
    prechatFields: [],
    autoMessages: {},
    quickReplies: [],
    autoCloseDays: null,
    botFirst: false,
    offlineMode: "bot" as const,
  };
  try {
    const wa = await widget.ensureWidget(a.t);
    await widget.saveWidget(a.t, base);
    const published = await help.createArticle(a.t, { title: "Invoices and billing", body: "Where to find your invoice." });
    await help.setArticleStatus(a.t, published.id, "PUBLISHED");
    await help.createArticle(a.t, { title: "Draft invoice notes", body: "Unpublished invoice text." });
    const elsewhere = await help.createArticle(b.t, { title: "Invoice of the other website", body: "invoice" });
    await help.setArticleStatus(b.t, elsewhere.id, "PUBLISHED");

    const open = async (extra: object = {}) => {
      const session = await pub.openSession(wa.key, { origin, ...extra });
      return { session, ctx: await pub.authenticatePublic(wa.key, session.token) };
    };
    const ann = await open();
    assert.deepEqual(
      (await pub.publicSearch(ann.ctx, "invoice")).articles.map((x) => x.title),
      ["Invoices and billing"],
    );
    assert.deepEqual((await pub.publicSearch(ann.ctx, "zzzqqq")).articles, []);
    assert.equal(
      await prisma.helpSearchLog.count({ where: { websiteId: a.website.id, query: "zzzqqq", resultCount: 0 } }),
      1,
      "a gap is kept",
    );
    const tight = createLimiter({ limit: 1, windowMs: 60_000 });
    await home.visitorSearch(a.t, "v", "invoice", tight);
    await assert.rejects(
      () => home.visitorSearch(a.t, "v", "invoice", tight),
      (e: { code?: string }) => e.code === "rate_limited",
    );

    assert.deepEqual((await pub.publicConversations(ann.ctx)).conversations, []);
    const first = await pub.publicSend(ann.ctx, { message: "First question" });
    const second = await pub.publicSend(ann.ctx, { message: "Second question" });
    await appendMessage(a.t, second.ticketId, { authorType: "NOTE", body: "Internal: difficult visitor" });
    const mine = (await pub.publicConversations(ann.ctx)).conversations;
    assert.deepEqual(mine.map((c) => c.subject).sort(), ["First question", "Second question"]);
    assert.doesNotMatch(JSON.stringify(mine), /difficult/);
    assert.deepEqual(mine.find((c) => c.id === second.ticketId)?.preview, { from: "visitor", body: "Second question" });

    // The same browser coming back sees them; another visitor sees and opens nothing.
    const back = await open({ resume: ann.session.resume });
    assert.equal((await pub.publicConversations(back.ctx)).conversations.length, 2);
    const eve = await open();
    assert.deepEqual((await pub.publicConversations(eve.ctx)).conversations, []);
    await assert.rejects(
      () => pub.publicPoll(eve.ctx, first.ticketId, null),
      (e: { code?: string }) => e.code === "not_found",
    );

    // A name the host passed without proof reads only what this browser wrote.
    const claimed = await open({ identity: { userId: "ann" } });
    const theirs = await pub.publicSend(claimed.ctx, { message: "Claimed question" });
    assert.ok(theirs.ticketId);
    assert.deepEqual(
      (await pub.publicConversations(claimed.ctx)).conversations.map((c) => c.id),
      [theirs.ticketId],
    );
    await assert.rejects(
      () => pub.publicPoll(claimed.ctx, first.ticketId, null),
      (e: { code?: string }) => e.code === "not_found",
    );

    // A verified user sees their own.
    const signature = widget.signUserId(await widget.rotateIdentitySecret(a.t), "u-1");
    const user = await open({ identity: { userId: "u-1", signature } });
    await pub.publicSend(user.ctx, { message: "User question" });
    assert.deepEqual(
      (await pub.publicConversations(user.ctx)).conversations.map((c) => c.subject),
      ["User question"],
    );

    // An emailed link reaches that one conversation only.
    const link = signToken({ k: wa.key, sub: `ticket:${first.ticketId}`, exp: Date.now() + 60_000 }, "support-widget-continue");
    const emailed = await open({ continueToken: link });
    assert.deepEqual(
      (await pub.publicConversations(emailed.ctx)).conversations.map((c) => c.id),
      [first.ticketId],
    );
    await assert.rejects(
      () => pub.publicPoll(emailed.ctx, second.ticketId, null),
      (e: { code?: string }) => e.code === "not_found",
    );
  } finally {
    await prisma.supportTicket.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.website.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
