import { test } from "node:test";
import assert from "node:assert/strict";

test("a returning guest picks up their conversation, and nobody else can", async () => {
  process.env.INVIZO_INGEST_SECRET ||= "test-secret-for-widget";
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const widget = await import("@/lib/support/widget");
  const pub = await import("@/lib/support/public-chat");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const origin = "https://homes.example.com";
  const workspace = await prisma.workspace.create({ data: { name: "Resume", slug: `resume-${stamp}` } });
  const mk = async (n: string) => {
    const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: n, slug: `resume-${n}-${stamp}` } });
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
  };
  const leads = () => prisma.supportVisitor.count({ where: { websiteId: a.website.id } });
  try {
    const wa = await widget.ensureWidget(a.t);
    const wb = await widget.ensureWidget(b.t);
    await widget.saveWidget(a.t, base);
    await widget.saveWidget(b.t, base);

    const first = await pub.openSession(wa.key, { origin });
    assert.ok(first.resume, "a guest is given a way back");
    assert.equal(first.history, false);
    const sent = await pub.publicSend(await pub.authenticatePublic(wa.key, first.token), { message: "Where is my invoice?" });

    const back = await pub.openSession(wa.key, { origin, resume: first.resume });
    assert.equal(back.history, true);
    assert.equal(back.hasEmail, false);
    assert.equal(await leads(), 1, "the same guest, not a new one");
    const history = await pub.publicHistory(await pub.authenticatePublic(wa.key, back.token));
    assert.equal(history.ticketId, sent.ticketId);
    assert.deepEqual([sent.number, history.number], [1, 1], "the visitor is told the reference");
    assert.equal(history.messages[0]?.body, "Where is my invoice?");

    await pub.publicIdentify(await pub.authenticatePublic(wa.key, back.token), "guest@example.com");
    assert.equal((await pub.openSession(wa.key, { origin, resume: back.resume })).hasEmail, true);

    // The way back is not a conversation token, and the other way round.
    await assert.rejects(
      () => pub.authenticatePublic(wa.key, first.resume!),
      (e: { code?: string }) => e.code === "unauthorized",
    );
    const fresh = async (key: string, resume: string) => (await pub.openSession(key, { origin, resume })).history;
    assert.equal(await fresh(wa.key, first.token), false);
    assert.equal(await fresh(wa.key, `${first.resume}x`), false);
    assert.equal(await fresh(wb.key, first.resume!), false, "another widget's key");
    const old = await pub.openSession(wa.key, { origin }, { now: Date.now() - 31 * 86_400_000 });
    assert.equal(await fresh(wa.key, old.resume!), false, "expired");

    // Someone the host names never inherits a guest's chat.
    const session = async (resume: string | null, userId: string | null) => {
      const opened = await pub.openSession(wa.key, { origin, resume, identity: userId ? { userId } : null });
      const ctx = await pub.authenticatePublic(wa.key, opened.token);
      return { ...opened, ctx, seen: (await pub.publicHistory(ctx)).ticketId };
    };
    const named = await session(first.resume!, "u1");
    assert.deepEqual([named.history, named.seen], [false, null]);
    // The same name in the same browser finds the chat again. Another name, or a guest after them, does not.
    const theirs = await pub.publicSend(named.ctx, { message: "Is the flat still free?" });
    assert.equal((await session(named.resume!, "u1")).seen, theirs.ticketId);
    assert.equal((await session(named.resume!, "u2")).seen, null);
    assert.equal((await session(named.resume!, null)).seen, null);
    assert.equal((await session(null, "u1")).seen, null, "the name alone opens nothing");
    await widget.saveWidget(a.t, base);
    await prisma.supportWidget.update({ where: { websiteId: a.website.id }, data: { secureMode: true } });
    const unsigned = await pub.openSession(wa.key, {
      origin,
      resume: first.resume,
      identity: { userId: "u1", signature: "nope" },
    });
    assert.deepEqual([unsigned.history, unsigned.resume], [false, undefined]);
    await prisma.supportWidget.update({ where: { websiteId: a.website.id }, data: { secureMode: false } });

    // A field made required later is still asked for; answering it keeps the same guest.
    await widget.saveWidget(a.t, { ...base, prechatFields: [{ key: "name", label: "Name", required: true }] });
    await assert.rejects(
      () => pub.openSession(wa.key, { origin, resume: first.resume }),
      (e: { code?: string }) => e.code === "prechat_required",
    );
    const before = await leads();
    const answered = await pub.openSession(wa.key, { origin, resume: first.resume, prechat: { name: "Gil" } });
    assert.equal(await leads(), before);
    assert.equal((await pub.publicHistory(await pub.authenticatePublic(wa.key, answered.token))).ticketId, sent.ticketId);
    const lead = await prisma.supportVisitor.findFirstOrThrow({
      where: { websiteId: a.website.id, tickets: { some: { id: sent.ticketId } } },
    });
    assert.deepEqual([lead.name, lead.email], ["Gil", "guest@example.com"]);

    const rotated = await widget.rotateKey(a.t);
    await widget.saveWidget(a.t, base);
    assert.equal(await fresh(rotated.key, first.resume!), false, "a rotated key forgets guests");
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [a.website.id, b.website.id] } } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
