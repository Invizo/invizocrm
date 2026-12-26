import { test } from "node:test";
import assert from "node:assert/strict";

test("automatic messages: keyword first, no model call, away text when nobody is online", async () => {
  process.env.INVIZO_INGEST_SECRET ||= "test-secret-for-widget";
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const widget = await import("@/lib/support/widget");
  const pub = await import("@/lib/support/public-chat");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Auto", slug: `auto-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "auto", slug: `auto-app-${stamp}` } });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  try {
    const w = await widget.ensureWidget(tenant);
    await widget.saveWidget(tenant, {
      allowedDomains: ["homes.example.com"],
      prechatFields: [{ key: "email", label: "Email", required: true }],
      autoMessages: { away: "We are away, see you Monday.", handoff: "Someone is on it." },
      quickReplies: [{ keyword: "shipping", reply: "Orders ship in a day." }],
      // Otherwise, outside business hours, the default away form would skip keyword replies and fail these checks.
      offlineMode: "bot",
      autoCloseDays: null,
      botFirst: true,
    });
    const s = await pub.openSession(w.key, { origin: "https://homes.example.com", prechat: { email: "v@example.com" } });
    const ctx = await pub.authenticatePublic(w.key, s.token);
    const calls: unknown[] = [];
    const bot = {
      call: async (...args: unknown[]) => {
        calls.push(args);
        throw new Error("the model must not be called");
      },
    };

    const hit = await pub.publicSend(ctx, { message: "Question about SHIPPING times" }, bot as never);
    assert.equal(hit.auto?.text, "Orders ship in a day.");
    assert.equal(calls.length, 0, "a keyword reply makes no model call");

    // Nobody has the inbox open, so the configured away text is what the visitor gets.
    const handoff = await pub.publicHandoff(ctx, hit.ticketId);
    assert.equal(handoff.mode, "email");
    assert.equal(handoff.message, "We are away, see you Monday.");
    assert.equal(calls.length, 0);
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
