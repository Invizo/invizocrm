import { test } from "node:test";
import assert from "node:assert/strict";

test("checklist from real state, copy keeps keys apart, saving one website leaves the other", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const admin = await import("@/lib/support/widget-admin");
  const widget = await import("@/lib/support/widget");
  const sources = await import("@/lib/support-bot/sources");
  const profile = await import("@/lib/support-bot/profile");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Admin test", slug: `admin-test-${stamp}` } });
  const [a, b] = await Promise.all(
    ["a", "b"].map((n) =>
      prisma.website.create({ data: { workspaceId: workspace.id, name: n, slug: `admin-app-${n}-${stamp}` } }),
    ),
  );
  const ta = requireTenant({ workspaceId: workspace.id, websiteId: a.id });
  const tb = requireTenant({ workspaceId: workspace.id, websiteId: b.id });
  try {
    const fresh = await admin.setupChecklist(ta);
    assert.deepEqual([fresh.done, fresh.canGoLive], [0, false]);
    // Every step links into this website's own Manage page, never a workspace-wide page.
    assert.ok(
      fresh.steps.every((step) => step.href.startsWith(`/support/websites/${a.id}/`)),
      fresh.steps.map((step) => step.href).join(" "),
    );
    assert.ok((await admin.setupChecklist(tb)).steps.every((step) => step.href.startsWith(`/support/websites/${b.id}/`)));

    await sources.createTextSource(ta, { title: "T", content: "Some help text." });
    await profile.markTestPassed(ta);
    const mid = await admin.setupChecklist(ta);
    assert.equal(mid.canGoLive, true);
    assert.deepEqual(
      mid.steps.filter((s) => s.done).map((s) => s.id),
      ["sources", "profile", "test"],
    );
    assert.equal((await admin.setupChecklist(tb)).done, 0, "another website is unaffected");

    const base = { prechatFields: [], autoMessages: {}, quickReplies: [], autoCloseDays: 7, botFirst: true };
    await widget.saveWidget(ta, { ...base, allowedDomains: ["a.example.com"] });
    await widget.saveWidget(tb, { ...base, allowedDomains: ["b.example.com"], autoCloseDays: null });
    await widget.saveWidget(ta, { ...base, allowedDomains: ["a2.example.com"] });
    assert.deepEqual((await widget.ensureWidget(tb)).allowedDomains, ["b.example.com"]);

    const keyB = (await widget.ensureWidget(tb)).key;
    assert.equal(await admin.copyWidgetSettings(tb, a.id), true);
    const copied = await widget.ensureWidget(tb);
    assert.deepEqual([copied.allowedDomains, copied.autoCloseDays, copied.key], [["a2.example.com"], 7, keyB]);
    assert.equal(await admin.copyWidgetSettings(tb, 999999), false);
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [a.id, b.id] } } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});

test("the installation status names the website that loaded the chat, and one that was refused", async () => {
  const { supportWorld } = await import("@/tests/support/support");
  const { systemDb } = await import("@/lib/db");
  const { ensureWidget, getWidgetByKey } = await import("@/lib/support/widget");
  const { setupChecklist } = await import("@/lib/support/widget-admin");
  const { GET } = await import("@/app/api/support-widget/[key]/[action]/route");
  const { appAddress } = await import("@/lib/settings/address");
  const world = await supportWorld("Installation");
  try {
    const { key } = await ensureWidget(world.tenant);
    const visit = (origin: string) =>
      GET(new Request(appAddress(`/api/support-widget/${key}/config`), { headers: { origin } }) as never, {
        params: Promise.resolve({ key, action: "config" }),
      });
    const state = async () => (await getWidgetByKey(key))!;

    assert.equal((await visit("https://harbour-homes.example")).status, 403);
    let widget = await state();
    assert.deepEqual([widget.loadedOn, widget.refusedOn], [null, "https://harbour-homes.example"]);
    assert.equal((await setupChecklist(world.tenant)).steps.find((s) => s.id === "script")?.done, false);

    await systemDb().supportWidget.update({ where: { key }, data: { allowedDomains: ["harbour-homes.example"] } });
    assert.equal((await visit("https://harbour-homes.example")).status, 200);
    widget = await state();
    assert.deepEqual(
      [widget.loadedOn, widget.refusedOn],
      ["https://harbour-homes.example", null],
      "once allowed, the refusal of that address is gone",
    );
    assert.equal((await setupChecklist(world.tenant)).steps.find((s) => s.id === "script")?.done, true);

    const first = widget.loadedAt!.getTime();
    await visit("https://harbour-homes.example");
    assert.equal((await state()).loadedAt!.getTime(), first, "busy websites write at most once a minute");
  } finally {
    await world.cleanup();
  }
});
