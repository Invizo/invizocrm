import { test } from "node:test";
import assert from "node:assert/strict";
import { said } from "../../tests/support/ai";
import type { ModelCall } from "@/lib/ai/model";

test("a differently worded question still reaches the model with the passages it shares words with", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { answerQuestion } = await import("@/lib/support-bot/answer");
  const { retrievePassages } = await import("@/lib/support-bot/retrieval");
  const sources = await import("@/lib/support-bot/sources");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Wording test", slug: `wording-test-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Website", slug: `wording-app-${stamp}` },
  });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  try {
    await sources.createTextSource(t, {
      title: "Invoices",
      content: "## Where to find your invoice\n\nOpen Settings, then Billing. Each invoice can be downloaded as a PDF.",
    });
    await sources.createTextSource(t, {
      title: "Viewings",
      content: "## Book a viewing\n\nOpen the page of the home, choose Book a viewing and pick a time that suits you.",
    });

    for (const question of ["Where can I check my invoice?", "how would I arrange a viewing there"]) {
      assert.deepEqual(await retrievePassages(t, question), [], "too few shared words to be suggested as it is");
      assert.ok((await retrievePassages(t, question, { broad: true })).length > 0, question);
    }
    assert.match((await retrievePassages(t, "Where can I check my invoice?", { broad: true }))[0].heading, /invoice/i);
    assert.deepEqual(
      await retrievePassages(t, "I need help with the website please", { broad: true }),
      [],
      "words every question has do not count",
    );
    assert.deepEqual(await retrievePassages(t, "airspeed of a swallow", { broad: true }), [], "nothing shared finds nothing");

    for (const answerMode of ["assist", "ai_first"] as const) {
      let seen = "";
      const call = (async (req) => {
        seen = req.user;
        return {
          data: req.schema.parse(
            said({
              answer: "Open Settings, then Billing.",
            }),
          ),
          usage: { inputTokens: 1, outputTokens: 1 },
          model: "fake",
        };
      }) as ModelCall;
      const result = await answerQuestion(
        t,
        {
          question: "Where can I check my invoice?",
          test: true,
          profile: {
            name: "A",
            tone: "brief",
            topics: [],
            sensitiveTopics: [],
            minConfidence: 0.6,
            modelConsent: true,
            answerMode,
          },
        },
        { call },
      );
      assert.equal(result.outcome, "ANSWERED", answerMode);
      assert.match(seen, /Where to find your invoice/);
    }
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
