import { test } from "node:test";
import assert from "node:assert/strict";

test("bot sources: article sync, text, retrieval, URL failure keeps passages, tenant isolation", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const help = await import("@/lib/support/help");
  const sources = await import("@/lib/support-bot/sources");
  const { retrievePassages } = await import("@/lib/support-bot/retrieval");
  const { createUrlSource, readUrlSource } = await import("@/lib/support-bot/url-source");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspaceA = await prisma.workspace.create({ data: { name: "Bot test A", slug: `bot-test-a-${stamp}` } });
  const workspaceB = await prisma.workspace.create({ data: { name: "Bot test B", slug: `bot-test-b-${stamp}` } });
  const websiteA = await prisma.website.create({
    data: { workspaceId: workspaceA.id, name: "Website A", slug: `bot-app-a-${stamp}` },
  });
  const websiteB = await prisma.website.create({
    data: { workspaceId: workspaceB.id, name: "Website B", slug: `bot-app-b-${stamp}` },
  });
  const a = requireTenant({ workspaceId: workspaceA.id, websiteId: websiteA.id });
  const b = requireTenant({ workspaceId: workspaceB.id, websiteId: websiteB.id });
  try {
    const article = await help.createArticle(a, {
      title: "Reschedule the viewing",
      body: "## Steps\n\nOpen the email about it and reschedule the viewing from the link.",
    });
    assert.deepEqual(await retrievePassages(a, "how do I reschedule the viewing"), [], "a draft is not indexed");

    await help.setArticleStatus(a, article.id, "PUBLISHED");
    const hits = await retrievePassages(a, "how do I reschedule the viewing");
    assert.equal(hits.length > 0, true);
    assert.match(hits[0].heading, /Reschedule the viewing/);
    assert.match(hits[0].link ?? "", /\/articles\/reschedule-the-viewing$/);

    await help.updateArticle(a, article.id, { botEnabled: false });
    assert.deepEqual(await retrievePassages(a, "reschedule the viewing"), [], "turning the bot off for an article removes it");
    await help.updateArticle(a, article.id, { botEnabled: true });
    assert.ok((await retrievePassages(a, "reschedule the viewing")).length > 0);
    await help.setArticleStatus(a, article.id, "DRAFT");
    assert.deepEqual(await retrievePassages(a, "reschedule the viewing"), [], "unpublishing removes the passages");

    const text = await sources.createTextSource(a, {
      title: "Shipping policy",
      content: "## Delivery\n\nOrders ship within two business days from our warehouse.",
    });
    assert.equal(text.kind, "TEXT");
    const ranked = await retrievePassages(a, "when do orders ship");
    assert.match(ranked[0].body, /two business days/);
    assert.deepEqual(await retrievePassages(a, "quantum entanglement of zebras"), [], "an unrelated question finds nothing");
    assert.deepEqual(await retrievePassages(b, "when do orders ship"), [], "another tenant sees nothing");
    assert.deepEqual(await retrievePassages(a, "when do orders ship", { minRank: 0.99 }), [], "the threshold filters weak hits");

    await sources.updateTextSource(a, text.id, { title: "Shipping policy", content: "Orders ship in one day." });
    assert.match((await retrievePassages(a, "when do orders ship"))[0].body, /one day/);

    const url = await createUrlSource(
      a,
      { url: "https://docs.example.com/help" },
      { lookup: async () => [{ address: "93.184.216.34", family: 4 }] },
    );
    await sources.replacePassages(a, url.id, [
      { heading: "Docs", body: "Old docs about exporting orders to CSV.", link: url.url },
    ]);
    const failed = await readUrlSource(a, url.id, { lookup: async () => [{ address: "10.0.0.1", family: 4 }] });
    assert.equal(failed.ok, false);
    const after = await prisma.botSource.findUniqueOrThrow({ where: { id: url.id } });
    assert.equal(after.status, "READY", "old passages keep the source answerable");
    assert.match(after.error ?? "", /private or internal/);
    assert.ok((await retrievePassages(a, "exporting orders to csv")).length > 0);

    await assert.rejects(
      async () =>
        sources.deleteSource(
          a,
          (await prisma.botSource.findFirstOrThrow({ where: { websiteId: a.websiteId, kind: "ARTICLES" } })).id,
        ),
      sources.SourceError,
    );
    await assert.rejects(() => sources.deleteSource(b, text.id), sources.SourceError);
    await sources.deleteSource(a, text.id);
    assert.deepEqual(await retrievePassages(a, "when do orders ship"), []);
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [websiteA.id, websiteB.id] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceA.id, workspaceB.id] } } });
  }
});

test("file sources: text and markdown are read, others and empty files are refused", async () => {
  const { extractFileText, SourceError } = await import("@/lib/support-bot/sources");
  const enc = (s: string) => new TextEncoder().encode(s);
  assert.equal(await extractFileText({ name: "faq.md", bytes: enc("# Hi\n\nThere") }), "# Hi\n\nThere");
  await assert.rejects(() => extractFileText({ name: "faq.txt", bytes: enc("  ") }), SourceError);
  await assert.rejects(() => extractFileText({ name: "faq.docx", bytes: enc("x") }), SourceError);
  await assert.rejects(
    () => extractFileText({ name: "scan.pdf", bytes: enc("%PDF-1.4 not really") }),
    /could not be read|no text layer/,
  );
});
