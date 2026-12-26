import { test } from "node:test";
import assert from "node:assert/strict";
import type { ModelCall } from "@/lib/ai/model";
import { allowAi, giveProvider, said } from "../../tests/support/ai";

const answer = (reply: unknown): ModelCall =>
  (async (req) => ({ data: req.schema.parse(reply), usage: { inputTokens: 1, outputTokens: 1 }, model: "fake" })) as ModelCall;

test("bot-first chat: answer with sources, rating, routing, hand-off stops the bot, off falls back", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const chat = await import("@/lib/support/chat");
  const sources = await import("@/lib/support-bot/sources");
  const profile = await import("@/lib/support-bot/profile");
  const { createLimiter } = await import("@/lib/support/rate-limit");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Runtime test", slug: `runtime-test-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Website", slug: `runtime-app-${stamp}` },
  });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const visitorKey = "visitor-runtime";
  const limiter = () => createLimiter({ limit: 100, windowMs: 60_000 });
  const good = answer(
    said({
      answer: "Open the page of the home and choose a time.",
    }),
  );
  try {
    await sources.createTextSource(t, {
      title: "Viewings",
      content: "## Book a viewing\n\nOpen the page of the home, choose Book a viewing and pick a time that suits you.",
    });

    const off = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "How do I book a viewing?" },
      { limiter: limiter(), bot: { call: good, limiter: limiter() } },
    );
    assert.equal(off.bot, null, "a bot that is off does not answer");

    await giveProvider(t.workspaceId);
    await profile.saveProfile(t, {
      name: "Helper",
      greeting: "Hi",
      tone: "friendly",
      topics: [],
      sensitiveTopics: ["refund"],
      minConfidence: 0.6,
      accentColor: null,
    });
    await profile.markTestPassed(t);
    await profile.setEnabled(t, true);

    // Once the workspace takes its agreement back, nothing is sent and the chatbot does not answer.
    await allowAi(t.workspaceId, false);
    const { call: _none, ...ownModel } = { call: good, limiter: limiter() };
    const noConsent = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "How do I book a viewing?" },
      { limiter: limiter(), bot: ownModel },
    );
    assert.notEqual(noConsent.bot?.kind, "answer", "without the agreement of the workspace the chatbot does not answer");
    await allowAi(t.workspaceId, true);
    const on = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "How do I book a viewing?" },
      { limiter: limiter(), bot: { call: good, limiter: limiter() } },
    );
    assert.equal(on.bot?.kind, "answer");
    if (on.bot?.kind !== "answer") return;
    const turnId = on.bot.turnId;
    assert.match(on.bot.sources[0].heading, /Book a viewing/);
    assert.deepEqual(on.suggestions, [], "a bot answer replaces article suggestions");

    const polled = await chat.pollChat(t, visitorKey, on.ticketId, null);
    const fromBot = polled.messages.find((m) => m.from === "bot");
    assert.equal(fromBot?.id, on.bot.messageId);
    assert.equal(fromBot?.turnId, on.bot.turnId);
    assert.ok(!polled.messages.some((m) => m.from === "system"), "the bot's reply is not shown as a system line");

    await chat.rateBotAnswer(t, visitorKey, on.ticketId, on.bot.turnId, true);
    assert.equal((await prisma.botTurn.findUniqueOrThrow({ where: { id: on.bot.turnId } })).feedback, true);
    await assert.rejects(() => chat.rateBotAnswer(t, "visitor-other", on.ticketId, turnId, false), chat.ChatError);

    const refund = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "I want a refund", ticketId: on.ticketId },
      { limiter: limiter(), bot: { call: good, limiter: limiter() } },
    );
    assert.equal(refund.bot?.kind, "handoff");

    const person = await chat.requestPerson(t, visitorKey, on.ticketId, { email: "visitorKey@example.com" });
    assert.equal(person.mode === "live" || person.mode === "email", true);
    const after = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "How do I book a viewing?", ticketId: on.ticketId },
      { limiter: limiter(), bot: { call: good, limiter: limiter() } },
    );
    assert.equal(after.bot, null, "after a hand-off the bot stops answering");

    const unsure = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "What is the airspeed of a swallow" },
      { limiter: limiter(), bot: { call: good, limiter: limiter() } },
    );
    assert.equal(unsure.bot?.kind, "unsure");
  } finally {
    await prisma.website.deleteMany({ where: { id: website.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
