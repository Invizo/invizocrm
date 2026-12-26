import { test } from "node:test";
import assert from "node:assert/strict";

test("flows are drafts until published, versions never change, and no other website or workspace reaches them", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const store = await import("./store");
  const runtime = await import("./runtime");
  const help = await import("@/lib/support/help");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const says = (text: string) => [
    { id: "s1", type: "message", text },
    { id: "s2", type: "end" },
  ];
  const workspace = await prisma.workspace.create({ data: { name: "Flows", slug: `flows-${stamp}` } });
  const other = await prisma.workspace.create({ data: { name: "Other", slug: `flows-other-${stamp}` } });
  const mk = async (workspaceId: string, n: string) =>
    requireTenant({
      workspaceId,
      websiteId: (await prisma.website.create({ data: { workspaceId, name: n, slug: `flows-${n}-${stamp}` } })).id,
    });
  const a = await mk(workspace.id, "a");
  const sibling = await mk(workspace.id, "b");
  const outsider = await mk(other.id, "c");
  try {
    const draftArticle = await help.createArticle(a, { title: "Draft", body: "text" });
    const theirs = await help.createArticle(sibling, { title: "Theirs", body: "text" });
    await help.setArticleStatus(sibling, theirs.id, "PUBLISHED");
    const { id } = await store.createFlow(a, " Welcome ");
    await assert.rejects(() => store.publishFlow(a, id), /Step 1 has no text/);
    assert.equal(await runtime.flowOpening(a, "/"), null, "an unpublished flow reaches no visitor");

    for (const articleId of [draftArticle.id, theirs.id]) {
      await store.saveFlow(a, id, { draft: { trigger: { type: "new" }, steps: [{ id: "s1", type: "article", articleId }] } });
      await assert.rejects(() => store.publishFlow(a, id), /not published/, "a draft, or another website's article");
    }
    await assert.rejects(() =>
      store.saveFlow(a, id, { draft: { trigger: { type: "new" }, steps: [{ id: "s1", type: "script" }] } }),
    );
    await assert.rejects(() => store.saveFlow(a, id, { name: "  " }), /name/);

    await store.saveFlow(a, id, { draft: { trigger: { type: "new" }, steps: says("First") } });
    assert.deepEqual(await store.publishFlow(a, id), { version: 1 });
    assert.equal((await store.listFlows(a))[0].changed, false);
    await store.saveFlow(a, id, { draft: { trigger: { type: "new" }, steps: says("Second") } });
    assert.equal((await store.listFlows(a))[0].changed, true);
    assert.equal((await runtime.flowOpening(a, "/"))?.says[0].text, "First", "an edit waits for publishing");
    assert.deepEqual(await store.publishFlow(a, id), { version: 2 });
    assert.equal((await runtime.flowOpening(a, "/"))?.says[0].text, "Second");
    const versions = await prisma.supportFlowVersion.findMany({ where: { flowId: id }, orderBy: { number: "asc" } });
    assert.match(JSON.stringify(versions[0].definition), /First/);

    for (const tenant of [sibling, outsider]) {
      assert.deepEqual(await store.listFlows(tenant), []);
      assert.equal(await runtime.flowOpening(tenant, "/"), null);
      const notFound = (e: { code?: string }) => e.code === "not_found";
      await assert.rejects(() => store.saveFlow(tenant, id, { enabled: false }), notFound);
      await assert.rejects(() => store.publishFlow(tenant, id), notFound);
      await assert.rejects(() => store.deleteFlow(tenant, id), notFound);
      await assert.rejects(() => store.moveFlow(tenant, id, 1), notFound);
    }
    const first = async () => (await runtime.flowOpening(a, "/"))?.says[0].text;
    const second = (await store.createFlow(a, "Newer")).id;
    assert.equal((await store.listFlows(a))[1].starts, null, "a draft starts nothing");
    await store.saveFlow(a, second, { draft: { trigger: { type: "pages", values: ["/"] }, steps: says("Newer") } });
    await store.publishFlow(a, second);
    assert.equal(await first(), "Second", "two flows fit: the first in the list starts, whatever its trigger");
    await store.moveFlow(a, second, -1);
    assert.deepEqual(
      (await store.listFlows(a)).map((flow) => [flow.name, flow.starts?.type]),
      [
        ["Newer", "pages"],
        ["Welcome", "new"],
      ],
    );
    assert.equal(await first(), "Newer");
    await store.moveFlow(a, second, -1);
    assert.equal((await store.listFlows(a))[0].id, second, "the first one stays first");
    await store.moveFlow(a, second, 1);
    assert.equal(await first(), "Second");
    await store.deleteFlow(a, second);

    await store.saveFlow(a, id, { enabled: false });
    assert.equal(await runtime.flowOpening(a, "/"), null, "switched off");
    await store.deleteFlow(a, id);
    assert.equal(await prisma.supportFlowVersion.count({ where: { flowId: id } }), 0);

    for (let i = 0; i < store.MAX_FLOWS; i += 1) await store.createFlow(a, `f${i}`);
    await assert.rejects(
      () => store.createFlow(a, "one too many"),
      (e: { code?: string }) => e.code === "too_many",
    );
  } finally {
    await prisma.workspace.deleteMany({ where: { id: { in: [workspace.id, other.id] } } });
    await prisma.$disconnect();
  }
});
