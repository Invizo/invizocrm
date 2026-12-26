import { test } from "node:test";
import assert from "node:assert/strict";

test("help center: draft hidden, ranking, gaps, feedback and tenant isolation", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const help = await import("@/lib/support/help");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspaceA = await prisma.workspace.create({ data: { name: "Help test A", slug: `help-test-a-${stamp}` } });
  const workspaceB = await prisma.workspace.create({ data: { name: "Help test B", slug: `help-test-b-${stamp}` } });
  const websiteA = await prisma.website.create({
    data: { workspaceId: workspaceA.id, name: "Website A", slug: `app-a-${stamp}` },
  });
  const websiteB = await prisma.website.create({
    data: { workspaceId: workspaceB.id, name: "Website B", slug: `app-b-${stamp}` },
  });
  const a = requireTenant({ workspaceId: workspaceA.id, websiteId: websiteA.id });
  const b = requireTenant({ workspaceId: workspaceB.id, websiteId: websiteB.id });
  try {
    const col = await help.createCollection(a, { title: "Getting started" });
    const install = await help.createArticle(a, {
      title: "How to reschedule the viewing",
      body: "Open the email about it and reschedule the viewing from the link.",
      collectionId: col.id,
    });
    const refund = await help.createArticle(a, {
      title: "Refund policy",
      body: "Refunds are issued within 14 days. No need to reschedule.",
    });
    const dup = await help.createArticle(a, { title: "Refund policy", body: "Second" });
    assert.notEqual(refund.slug, dup.slug);

    assert.deepEqual(await help.searchArticles(a, "reschedule"), []);
    await assert.rejects(() => help.getPublishedArticle(a, install.slug), help.HelpNotFoundError);

    await help.setArticleStatus(a, install.id, "PUBLISHED");
    await help.setArticleStatus(a, refund.id, "PUBLISHED");
    const hits = await help.searchArticles(a, "reschedule the viewing");
    assert.equal(hits[0].id, install.id, "title match outranks a body mention");
    assert.equal(hits[0].collectionTitle, "Getting started");
    assert.equal((await help.getPublishedArticle(a, install.slug)).id, install.id);

    const script = await help.createArticle(a, { title: "Script test", body: "<script>alert(1)</script> hello" });
    await help.setArticleStatus(a, script.id, "PUBLISHED");
    assert.ok(!(await help.getPublishedArticle(a, script.slug)).html.includes("<script"));

    await help.searchArticles(a, "Apple pie");
    await help.searchArticles(a, "  apple   PIE ");
    await help.searchArticles(a, "zebra");
    const gaps = await help.listGaps(a);
    assert.deepEqual(
      gaps.slice(0, 2).map((g) => [g.query, g.searches]),
      [
        ["apple pie", 2],
        ["zebra", 1],
      ],
    );
    assert.ok(!gaps.some((g) => g.query === "reschedule the viewing"), "a search that found something is not a gap");

    await help.recordFeedback(a, install.id, true);
    await help.recordFeedback(a, install.id, true);
    await help.recordFeedback(a, install.id, false);
    assert.deepEqual(await help.feedbackSummary(a, install.id), { total: 3, helpful: 2, percent: 67 });

    assert.deepEqual(await help.searchArticles(b, "reschedule"), []);
    await assert.rejects(() => help.getPublishedArticle(b, install.slug), help.HelpNotFoundError);
    await assert.rejects(() => help.updateArticle(b, install.id, { title: "x" }), help.HelpNotFoundError);
    assert.equal(await help.countArticles(a), 4);

    const loose = await help.suggestArticles(a, "I missed it by mistake, how can I reschedule the viewing?");
    assert.equal(loose[0]?.id, install.id, "suggestions match on any word, best first");

    await help.updateArticle(a, refund.id, { botEnabled: false });
    assert.ok(!(await help.suggestArticles(a, "refunds", { botOnly: true })).some((h) => h.id === refund.id));
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [websiteA.id, websiteB.id] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceA.id, workspaceB.id] } } });
  }
});
