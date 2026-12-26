import { test } from "node:test";
import assert from "node:assert/strict";
import { expandMacro, findUnfilled } from "@/lib/support/macros";
import { findPlaceholder } from "@/lib/support/placeholders";

test("placeholders are found, escaped or not, and ordinary brackets are not", () => {
  assert.equal(findPlaceholder("Title", "Invizo is [add: one-sentence description]."), "[add: one-sentence description]");
  assert.equal(findPlaceholder("\\[Add : price\\]"), "[Add : price]");
  assert.equal(findPlaceholder("See [the docs](https://example.com) and [added] items."), null);
});

test("an article with a placeholder cannot be published, and the bot does not read one", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const help = await import("@/lib/support/help");
  const sources = await import("@/lib/support-bot/sources");
  const { retrievePassages } = await import("@/lib/support-bot/retrieval");
  const { requireTenant } = await import("@/lib/support/tenant");
  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Placeholder test", slug: `placeholder-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Website", slug: `placeholder-app-${stamp}` },
  });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  try {
    const article = await help.createArticle(t, { title: "About", body: "Our zeppelin exporter is [add: description]." });
    await assert.rejects(help.setArticleStatus(t, article.id, "PUBLISHED"), help.HelpConflictError);
    await help.updateArticle(t, article.id, { body: "Our zeppelin exporter sends orders to a file." });
    await help.setArticleStatus(t, article.id, "PUBLISHED");
    await assert.rejects(help.updateArticle(t, article.id, { body: "Now [add: something]." }), help.HelpConflictError);
    assert.equal((await retrievePassages(t, "zeppelin exporter")).length, 1);
    // Text that was stored before this rule existed.
    await sources.createTextSource(t, { title: "Old", content: "## Walrus billing\n\nWalrus billing costs [add: price]." });
    assert.deepEqual(await retrievePassages(t, "walrus billing", { broad: true }), []);
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});

test("a long gap is quoted up to a whole word", () => {
  const found = findPlaceholder(
    "[add: a longer description of what the application is used for in the shop and who should install it]",
  );
  assert.equal(found, "[add: a longer description of what the application is used for in the shop and…]");
});

test("a saved reply fallback is noticed until it is replaced", () => {
  const { text } = expandMacro("Hi {{contact_name}}, this is {{agent_name}}.", { agentName: "Sam" });
  assert.equal(findUnfilled(text), "[visitor name]");
  assert.equal(findUnfilled("Hi [Visitor Name]"), "[visitor name]");
  assert.equal(findUnfilled("Hi Acme, see [the docs](https://example.com)."), null);
});

test("a published article with a gap is hidden from visitors", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const help = await import("@/lib/support/help");
  const { requireTenant } = await import("@/lib/support/tenant");
  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Hidden test", slug: `hidden-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Website", slug: `hidden-app-${stamp}` },
  });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  try {
    const collection = await help.createCollection(t, { title: "Basics" });
    const loose = await help.createArticle(t, { title: "Loose", body: "Giraffe sync" });
    const filed = await help.createArticle(t, { title: "Filed", body: "Giraffe import", collectionId: collection.id });
    // Published before publishing refused unfinished text, so written past the check.
    await prisma.helpArticle.updateMany({
      where: { id: { in: [loose.id, filed.id] } },
      data: { status: "PUBLISHED", body: "Giraffe \\[add: details\\]" },
    });
    assert.deepEqual(await help.listLooseArticles(t), []);
    assert.deepEqual((await help.listCollections(t, { publishedOnly: true }))[0].articles, []);
    assert.equal((await help.listCollections(t))[0].articles.length, 1);
    await assert.rejects(help.getPublishedArticle(t, loose.slug), help.HelpNotFoundError);
    assert.deepEqual(await help.suggestArticles(t, "giraffe"), []);
    // The bot skips the whole article, its finished sections included: it could only link to a page that is hidden.
    const { replacePassages, createTextSource } = await import("@/lib/support-bot/sources");
    const { retrievePassages } = await import("@/lib/support-bot/retrieval");
    const source = await createTextSource(t, { title: "Copy", content: "Placeholder" });
    await replacePassages(t, source.id, [{ heading: "Okapi", body: "Okapi export works.", link: null }], { articleId: loose.id });
    assert.deepEqual(await retrievePassages(t, "okapi export"), []);
    await help.updateArticle(t, loose.id, { body: "Giraffe sync works." });
    assert.equal((await help.getPublishedArticle(t, loose.slug)).id, loose.id);
    assert.equal((await help.suggestArticles(t, "giraffe")).length, 1);
    assert.equal((await retrievePassages(t, "okapi export")).length, 1);
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
