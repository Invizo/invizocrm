import { test } from "node:test";
import assert from "node:assert/strict";

test("insights: grouping, deflection maths, feedback and a draft that is never published", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { getInsights, draftArticleFromGap } = await import("@/lib/support-bot/insights");
  const { normalizeQuestion } = await import("@/lib/support-bot/answer");
  const { createTicket } = await import("@/lib/support/tickets");
  const { createTextSource } = await import("@/lib/support-bot/sources");
  const { requireTenant } = await import("@/lib/support/tenant");

  assert.equal(
    normalizeQuestion("How do I export orders?"),
    normalizeQuestion("export the orders, how?"),
    "word order and filler do not split a group",
  );

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Insights test", slug: `insights-test-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Website", slug: `insights-app-${stamp}` },
  });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  try {
    const empty = await getInsights(t);
    assert.equal(empty.deflectionRate, null);

    const mk = async (tags: string[]) => {
      const ticket = await createTicket(t, {
        subject: "x",
        channel: "CHAT",
        visitorKey: "visitor-a",
        firstMessage: { authorType: "VISITOR", body: "x" },
      });
      await prisma.supportTicket.update({ where: { id: ticket.id }, data: { tags } });
    };
    await mk(["bot", "self-served"]);
    await mk(["bot", "self-served"]);
    await mk(["bot", "handed-off"]);
    await mk(["bot", "self-served", "handed-off"]);
    await mk(["other"]);
    const turn = (feedback: boolean | null) =>
      prisma.botTurn.create({
        data: { workspaceId: workspace.id, websiteId: website.id, question: "q", outcome: "ANSWERED", feedback },
      });
    await turn(true);
    await turn(true);
    await turn(false);
    await turn(null);
    await prisma.botUnanswered.create({
      data: {
        workspaceId: workspace.id,
        websiteId: website.id,
        normalized: "export order",
        sample: "How do I export orders?",
        count: 12,
      },
    });

    const i = await getInsights(t);
    assert.equal(i.started, 4);
    assert.equal(i.deflected, 2, "solved by the visitor and never handed to a person");
    assert.equal(i.deflectionRate, 0.5);
    assert.equal(i.handedOff, 2);
    assert.deepEqual([i.helpful, i.notHelpful], [2, 1]);
    assert.deepEqual(
      i.unanswered.map((u) => u.count),
      [12],
    );

    await createTextSource(t, { title: "Orders", content: "Orders can be exported from the Orders page as CSV." });
    const gap = i.unanswered[0];
    const draft = await draftArticleFromGap(t, gap.id);
    assert.equal(draft?.status, "DRAFT");
    const article = await prisma.helpArticle.findUniqueOrThrow({ where: { id: draft!.id } });
    assert.match(article.body, /How do I export orders\?/);
    assert.match(article.body, /exported from the Orders page/);
    assert.equal(await draftArticleFromGap(requireTenant({ workspaceId: "other", websiteId: website.id }), gap.id), null);
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
