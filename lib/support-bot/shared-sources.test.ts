import { test } from "node:test";
import assert from "node:assert/strict";

test("shared sources: same workspace only, a website can turn one off", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const sources = await import("@/lib/support-bot/sources");
  const { retrievePassages } = await import("@/lib/support-bot/retrieval");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Share A", slug: `share-a-${stamp}` } });
  const other = await prisma.workspace.create({ data: { name: "Share B", slug: `share-b-${stamp}` } });
  const mk = (workspaceId: string, n: string) =>
    prisma.website.create({ data: { workspaceId, name: n, slug: `share-${n}-${stamp}` } });
  const [one, two, foreign] = [await mk(workspace.id, "one"), await mk(workspace.id, "two"), await mk(other.id, "foreign")];
  const t = (workspaceId: string, websiteId: number) => requireTenant({ workspaceId, websiteId });
  const [a, b, c] = [t(workspace.id, one.id), t(workspace.id, two.id), t(other.id, foreign.id)];
  const q = "how do I rotate the webhook signing secret";
  try {
    const source = await sources.createTextSource(a, {
      title: "Webhooks",
      content: "# Webhooks\n\nRotate the webhook signing secret from Settings, then paste it in the dashboard.",
    });
    assert.deepEqual(await retrievePassages(b, q), [], "not shared yet");

    await sources.setSourceShared(a, source.id, true);
    assert.ok((await retrievePassages(b, q)).length > 0, "a sibling website answers from the shared source");
    assert.deepEqual(await retrievePassages(c, q), [], "another workspace never sees it");
    assert.equal((await sources.listSources(b)).find((s) => s.id === source.id)?.owned, false);

    await sources.setSharedSourceOff(b, source.id, true);
    assert.deepEqual(await retrievePassages(b, q), [], "the website turned it off");
    assert.ok((await retrievePassages(a, q)).length > 0, "the owner is unaffected");
    await assert.rejects(
      () => sources.setSharedSourceOff(a, source.id, true),
      sources.SourceError,
      "the owner cannot turn off its own source",
    );
    await assert.rejects(() => sources.setSharedSourceOff(c, source.id, false), sources.SourceError);
    await assert.rejects(
      () => sources.setSourceShared(b, source.id, false),
      sources.SourceError,
      "only the owner changes sharing",
    );

    await sources.setSharedSourceOff(b, source.id, false);
    await sources.setSourceShared(a, source.id, false);
    assert.deepEqual(await retrievePassages(b, q), [], "unsharing removes it everywhere");
  } finally {
    await prisma.website.deleteMany({ where: { id: { in: [one.id, two.id, foreign.id] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspace.id, other.id] } } });
  }
});
