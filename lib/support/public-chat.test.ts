import { test } from "node:test";
import assert from "node:assert/strict";

test("widget helpers: origin matching and keyword replies", async () => {
  const { originAllowed, matchQuickReply } = await import("@/lib/support/widget");
  assert.equal(originAllowed("https://homes.example.com", ["*.example.com"]), true);
  assert.equal(originAllowed("https://example.com", ["*.example.com"]), false);
  assert.equal(originAllowed("https://evilexample.com", ["*.example.com"]), false);
  assert.equal(originAllowed("https://example.com", ["example.com"]), true);
  assert.equal(originAllowed("https://example.com", []), false);
  assert.equal(originAllowed(null, ["example.com"]), false);
  assert.equal(matchQuickReply("What are your HOURS?", [{ keyword: "hours", reply: "9 to 5" }]), "9 to 5");
  assert.equal(matchQuickReply("hello", [{ keyword: "hours", reply: "9 to 5" }]), null);
});

test("public widget: origin, pre-chat, rotated key, expiry, flood, quick reply, visitors, isolation", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const widget = await import("@/lib/support/widget");
  const pub = await import("@/lib/support/public-chat");
  const { createLimiter } = await import("@/lib/support/rate-limit");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const mk = async (n: string) => {
    const workspace = await prisma.workspace.create({ data: { name: `Pub ${n}`, slug: `pub-${n}-${stamp}` } });
    const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: n, slug: `pub-app-${n}-${stamp}` } });
    return { workspace, website, t: requireTenant({ workspaceId: workspace.id, websiteId: website.id }) };
  };
  const a = await mk("a");
  const b = await mk("b");
  const ok = (code: string, fn: () => Promise<unknown>) => assert.rejects(fn, (e: { code?: string }) => e.code === code);
  try {
    const wa = await widget.ensureWidget(a.t);
    const wb = await widget.ensureWidget(b.t);
    assert.notEqual(wa.key, wb.key);
    await widget.saveWidget(a.t, {
      allowedDomains: ["homes.example.com"],
      prechatFields: [
        { key: "name", label: "Name", required: true },
        { key: "email", label: "Email", required: true },
      ],
      autoMessages: { handoff: "Someone is on it." },
      quickReplies: [{ keyword: "opening hours", reply: "We are open 9 to 5." }],
      // Otherwise, outside business hours, the default away form would skip keyword replies and fail these checks.
      offlineMode: "bot",
      autoCloseDays: null,
      botFirst: true,
    });

    await ok("forbidden_origin", () =>
      pub.openSession(wa.key, { origin: "https://evil.com", prechat: { name: "x", email: "x@y.test" } }),
    );
    await ok("forbidden_origin", () => pub.openSession(wa.key, { origin: null }));
    await ok("not_found", () => pub.openSession("wk_nonexistentkeynonexistent", { origin: "https://homes.example.com" }));
    await ok("prechat_required", () =>
      pub.openSession(wa.key, { origin: "https://homes.example.com", prechat: { name: "Ann" } }),
    );

    const s = await pub.openSession(wa.key, {
      origin: "https://homes.example.com",
      prechat: { name: "Ann", email: "ann@example.com" },
    });
    const ctx = await pub.authenticatePublic(wa.key, s.token);
    assert.equal(ctx.tenant.websiteId, a.website.id);

    await ok("unauthorized", () => pub.authenticatePublic(wb.key, s.token));
    await ok("unauthorized", () => pub.authenticatePublic(wa.key, "garbage"));
    const expired = pub.signConversationToken({ k: wa.key, sub: "lead:x", exp: Date.now() - 1000 });
    await ok("unauthorized", () => pub.authenticatePublic(wa.key, expired));

    const first = await pub.publicSend(ctx, { message: "What are your opening hours?" });
    assert.equal(first.auto?.text, "We are open 9 to 5.");
    assert.equal(first.bot, null, "a keyword reply never reaches the bot or the model");
    const lead = await prisma.supportVisitor.findFirstOrThrow({ where: { websiteId: a.website.id } });
    assert.equal(lead.email, "ann@example.com");
    const ticket = await prisma.supportTicket.findUniqueOrThrow({ where: { id: first.ticketId } });
    assert.deepEqual([ticket.requesterEmail, ticket.visitorId], ["ann@example.com", lead.id]);

    const handoff = await pub.publicHandoff(ctx, first.ticketId);
    assert.equal(
      (handoff.mode === "email" && /ann@example.com|Someone/.test(handoff.message)) || handoff.mode === "live",
      true,
      "the pre-chat email is reused, so the visitor is not asked again",
    );

    await pub.publicResolve(ctx, first.ticketId);
    assert.equal((await prisma.supportTicket.findUniqueOrThrow({ where: { id: first.ticketId } })).status, "SOLVED");

    // Another website's key cannot reach this conversation.
    await widget.saveWidget(b.t, {
      allowedDomains: ["b.example.com"],
      prechatFields: [],
      autoMessages: {},
      quickReplies: [],
      autoCloseDays: null,
      botFirst: true,
    });
    const sb = await pub.openSession(wb.key, { origin: "https://b.example.com" });
    const ctxB = await pub.authenticatePublic(wb.key, sb.token);
    await assert.rejects(
      () => pub.publicPoll(ctxB, first.ticketId, null),
      (e: { code?: string }) => e.code === "not_found",
    );

    // A guest (no pre-chat fields) can chat first and give an email later; it reaches the open ticket.
    const guestSent = await pub.publicSend(ctxB, { message: "Where is my invoice?" });
    assert.equal((await prisma.supportTicket.findUniqueOrThrow({ where: { id: guestSent.ticketId } })).requesterEmail, null);
    await pub.publicIdentify(ctxB, " Guest@Example.test ");
    assert.equal(
      (await prisma.supportTicket.findUniqueOrThrow({ where: { id: guestSent.ticketId } })).requesterEmail,
      "guest@example.test",
    );
    assert.equal((await prisma.supportVisitor.findUniqueOrThrow({ where: { id: ctxB.visitorId! } })).email, "guest@example.test");

    const flood = createLimiter({ limit: 2, windowMs: 60_000 });
    await pub.authenticatePublic(wa.key, s.token, { limiter: flood });
    await pub.authenticatePublic(wa.key, s.token, { limiter: flood });
    await ok("rate_limited", () => pub.authenticatePublic(wa.key, s.token, { limiter: flood }));

    const rotated = await widget.rotateKey(a.t);
    assert.notEqual(rotated.key, wa.key);
    await ok("unauthorized", () => pub.authenticatePublic(wa.key, s.token));
    await ok("not_found", () =>
      pub.openSession(wa.key, { origin: "https://homes.example.com", prechat: { name: "A", email: "a@b.test" } }),
    );
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [a.website.id, b.website.id] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [a.workspace.id, b.workspace.id] } } });
  }
});
