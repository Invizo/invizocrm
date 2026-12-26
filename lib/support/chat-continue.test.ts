import { test } from "node:test";
import assert from "node:assert/strict";

test("the emailed link opens one conversation from anywhere, and nothing else of the visitor's", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const widget = await import("@/lib/support/widget");
  const pub = await import("@/lib/support/public-chat");
  const { continuePath } = await import("@/lib/support/widget-token");
  const { appendMessage } = await import("@/lib/support/tickets");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const origin = "https://homes.example.com";
  const workspace = await prisma.workspace.create({ data: { name: "Cont", slug: `cont-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Cont app", slug: `cont-app-${stamp}` },
  });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const refused = (code: string, fn: () => Promise<unknown>) => assert.rejects(fn, (e: { code?: string }) => e.code === code);
  try {
    const w = await widget.ensureWidget(t);
    await widget.saveWidget(t, {
      allowedDomains: ["homes.example.com"],
      prechatFields: [],
      autoMessages: {},
      quickReplies: [],
      autoCloseDays: null,
      botFirst: false,
    });

    const session = await pub.openSession(w.key, { origin });
    const ctx = await pub.authenticatePublic(w.key, session.token);
    const first = await pub.publicSend(ctx, { message: "Where is my invoice?" });
    await pub.publicIdentify(ctx, "gil@example.com");
    const other = await pub.publicSend(ctx, { message: "A second matter" });
    await appendMessage(t, first.ticketId, { authorType: "NOTE", body: "secret note" });

    const link = /^\/widget\/continue\/(wk_[\w-]+)#(\S+)$/.exec(continuePath(w.key, first.ticketId))!;
    assert.equal(link[1], w.key);

    // The page it leads to is on this server, so the call carries no website of its own.
    const opened = await pub.openSession(w.key, { origin: null, continueToken: link[2] });
    assert.deepEqual([opened.history, opened.resume], [true, undefined]);
    const back = await pub.authenticatePublic(w.key, opened.token);
    const history = await pub.publicHistory(back);
    assert.equal(history.ticketId, first.ticketId);
    assert.ok(history.messages.every((m) => m.body !== "secret note"));
    await refused("not_found", () => pub.publicPoll(back, other.ticketId, null));
    await refused("not_found", () => pub.publicTyping(back, other.ticketId, true));
    await refused("not_found", () => pub.publicResolve(back, other.ticketId));
    await refused("not_found", () => pub.publicRating(back, other.ticketId, "happy"));
    await refused("not_found", () => pub.publicHandoff(back, other.ticketId));
    await refused("forbidden_origin", () => pub.publicIdentify(back, "else@example.com"));
    const more = await pub.publicSend(back, { message: "Thanks, one more thing", ticketId: other.ticketId });
    assert.equal(more.ticketId, first.ticketId, "whatever it names, it writes only here");

    // The emailed token is neither a conversation token nor a way back for a browser, and cannot be altered.
    await refused("unauthorized", () => pub.authenticatePublic(w.key, link[2]));
    await refused("unauthorized", () => pub.openSession(w.key, { origin, continueToken: `${link[2]}x` }));
    await refused("unauthorized", () => pub.openSession(w.key, { origin, continueToken: session.resume }));
    await refused("unauthorized", () =>
      pub.openSession(w.key, { origin, continueToken: link[2] }, { now: Date.now() + 31 * 86_400_000 }),
    );
    const rotated = await widget.rotateKey(t);
    await refused("unauthorized", () => pub.openSession(rotated.key, { origin, continueToken: link[2] }));
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
