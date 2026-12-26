import { test } from "node:test";
import assert from "node:assert/strict";
import type { ModelCall } from "@/lib/ai/model";
import { allowAi, giveProvider, said, standIn } from "../../tests/support/ai";

/** Knows a handful of sentences; anything else counts as English. */
const BOOK: [de: string, en: string][] = [
  ["Wie buche ich eine Besichtigung?", "How do I book a viewing?"],
  ["Ich möchte bitte mein Geld zurück haben", "I would like a refund of my money please"],
  ["Hallo, ich brauche Hilfe mit der Wohnung", "Hello, I need help with the flat"],
  ["Ich möchte mit einem Menschen sprechen", "I want to talk to a human"],
  ["Öffne die Seite der Wohnung und wähle eine Zeit.", "Open the page of the home and choose a time."],
];
const translator: ModelCall = (async (req) => {
  const text = /<message>\n([\s\S]*)\n<\/message>/.exec(req.user)![1];
  const toGerman = req.system.includes("(de)");
  const hit = BOOK.find(([de, en]) => text === (toGerman ? en : de));
  const language = hit ? (toGerman ? "en" : "de") : /[äöü]|\b(ich|der|die)\b/i.test(text) ? "de" : "en";
  const translation = hit
    ? hit[toGerman ? 0 : 1]
    : language === (toGerman ? "de" : "en")
      ? text
      : `[${toGerman ? "de" : "en"}] ${text}`;
  return { data: req.schema.parse({ language, translation }), usage: { inputTokens: 1, outputTokens: 1 }, model: "fake" };
}) as ModelCall;
const broken: ModelCall = async () => {
  throw new Error("provider down");
};
const reply = (value: unknown, seen?: string[]): ModelCall =>
  (async (req) => {
    seen?.push(req.user);
    return { data: req.schema.parse(value), usage: { inputTokens: 1, outputTokens: 1 }, model: "fake" };
  }) as ModelCall;

test("translation: settings, incoming messages, replies and chat window", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { requireTenant } = await import("@/lib/support/tenant");
  const chat = await import("@/lib/support/chat");
  const settings = await import("@/lib/support/settings");
  const { settingsSchema } = await import("@/lib/support/settings-schema");
  const tt = await import("@/lib/support/ticket-translation");
  const { appendMessage, getTicket, listTickets } = await import("@/lib/support/tickets");
  const { createLimiter } = await import("@/lib/support/rate-limit");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Translate test", slug: `translate-test-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "A", slug: `translate-a-${stamp}` } });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const visitorKey = "visitor-de";
  const queued: string[] = [];
  const deps = {
    call: translator,
    enqueue: async (d: { ticketId: string }) => {
      queued.push(d.ticketId);
    },
  };
  const bot = { translation: deps };
  const limiter = () => createLimiter({ limit: 100, windowMs: 60_000 });
  const value = (enabled: boolean, extra: Partial<{ review: boolean; mark: boolean }> = {}) =>
    settingsSchema.parse({
      firstReplyMinutes: { LOW: 60, NORMAL: 60, HIGH: 60, URGENT: 60 },
      businessHours: { timezone: "UTC", days: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null } },
      translation: { enabled, teamLanguage: "en", review: true, mark: true, ...extra },
    });
  try {
    assert.deepEqual(await tt.translationSettings(t), { enabled: false, teamLanguage: "en", review: true, mark: true });
    await assert.rejects(() => settings.saveSettings(t, value(true), deps), settings.TranslationBlockedError, "no consent yet");
    await allowAi(workspace.id, true);
    await assert.rejects(() => settings.saveSettings(t, value(true)), settings.TranslationBlockedError, "no provider");

    // Off: nothing is marked or queued.
    const before = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "Hallo, ich brauche Hilfe mit der Wohnung" },
      { limiter: limiter(), bot },
    );
    assert.equal((await getTicket(t, before.ticketId)).messages[0].translation, null);
    assert.equal(queued.length, 0);

    await settings.saveSettings(t, value(true), deps);
    const sent = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "Hallo, ich brauche Hilfe mit der Wohnung" },
      { limiter: limiter(), bot },
    );
    let found = await getTicket(t, sent.ticketId);
    assert.deepEqual(found.messages[0].translation, { status: "pending" });
    assert.deepEqual(queued, [sent.ticketId]);
    assert.equal(await tt.runPendingTranslations(t, sent.ticketId, deps), 1);
    found = await getTicket(t, sent.ticketId);
    assert.deepEqual(found.messages[0].translation, {
      status: "done",
      from: "de",
      to: "en",
      text: "Hello, I need help with the flat",
    });
    assert.equal(found.messages[0].body, "Hallo, ich brauche Hilfe mit der Wohnung", "what was exchanged is kept");
    assert.deepEqual([found.ticket.visitorLanguage, found.ticket.translatedSubject], ["de", "Hello, I need help with the flat"]);
    const searched = await listTickets(
      { workspaceId: workspace.id, websiteIds: [website.id] },
      { view: "inbox", userId: "u", filters: { search: "need help" } },
    );
    assert.deepEqual(
      searched.tickets.map((x) => x.id),
      [sent.ticketId],
    );

    // A short word does not change the language; a failure is kept as such and can be asked again.
    await chat.sendChatMessage(t, visitorKey, { message: "ok", ticketId: sent.ticketId }, { limiter: limiter(), bot });
    await tt.runPendingTranslations(t, sent.ticketId, { call: broken });
    found = await getTicket(t, sent.ticketId);
    assert.deepEqual(found.messages[1].translation, { status: "failed", reason: "failed" });
    await tt.requestTranslations(t, sent.ticketId, [found.messages[1].id], deps);
    found = await getTicket(t, sent.ticketId);
    assert.equal((found.messages[1].translation as { status: string }).status, "same");
    assert.equal(found.ticket.visitorLanguage, "de");

    // Replies: checking is required, failure sends nothing, as written stays as written.
    await assert.rejects(() => tt.outgoingReply(t, sent.ticketId, { body: "Hello" }, deps), tt.PreviewRequiredError);
    assert.equal((await tt.outgoingReply(t, sent.ticketId, { body: "Hello", asWritten: true }, deps)).body, "Hello");
    const preview = await tt.previewReply(
      t,
      sent.ticketId,
      { text: "Open the page of the home and choose a time.", backCheck: true },
      deps,
    );
    assert.deepEqual(
      [preview.to, preview.translation, preview.back],
      ["de", "Öffne die Seite der Wohnung und wähle eine Zeit.", "Open the page of the home and choose a time."],
    );
    const out = await tt.outgoingReply(
      t,
      sent.ticketId,
      { body: "Open the page of the home and choose a time.", translated: preview.translation },
      deps,
    );
    await appendMessage(t, sent.ticketId, { authorType: "AGENT", body: out.body, translation: out.translation ?? undefined });
    await settings.saveSettings(t, value(true, { review: false }), deps);
    await assert.rejects(
      () => tt.outgoingReply(t, sent.ticketId, { body: "Hello there" }, { call: broken }),
      /could not be made/,
    );
    assert.equal((await tt.outgoingReply(t, sent.ticketId, { body: "Hello there" }, deps)).body, "[de] Hello there");

    let polled = await chat.pollChat(t, visitorKey, sent.ticketId, null);
    const fromAgent = polled.messages.find((m) => m.from === "agent")!;
    assert.deepEqual(
      [fromAgent.body, fromAgent.translated],
      [
        "Öffne die Seite der Wohnung und wähle eine Zeit.",
        { original: "Open the page of the home and choose a time.", language: "de" },
      ],
    );
    assert.ok(polled.messages.filter((m) => m.from === "visitor").every((m) => !m.translated));
    await settings.saveSettings(t, value(true, { mark: false }), deps);
    polled = await chat.pollChat(t, visitorKey, sent.ticketId, null);
    assert.ok(
      !JSON.stringify(polled).includes("Open the page of the home and choose a time."),
      "the original does not reach the browser",
    );

    assert.equal(
      (await tt.outgoingReply(t, sent.ticketId, { body: "Hello there", translated: "Hallo" }, deps)).original,
      null,
      "with marking off nothing is added to an email",
    );

    // Notes are never translated.
    const note = await appendMessage(t, sent.ticketId, { authorType: "NOTE", body: "internal" });
    assert.equal(
      await tt.translateMessage(t, note.id, await tt.translationSettings(t), {
        call: async () => {
          throw new Error("must not be called");
        },
      }),
      null,
    );

    // Switched off for one conversation.
    await prisma.supportTicket.update({ where: { id: sent.ticketId }, data: { translateOff: true } });
    assert.equal((await tt.outgoingReply(t, sent.ticketId, { body: "Hello" }, deps)).body, "Hello");

    // Consent withdrawn: nothing more is sent anywhere.
    await allowAi(workspace.id, false);
    const count = queued.length;
    await chat.sendChatMessage(
      t,
      "visitor-other",
      { message: "Hallo, ich brauche Hilfe mit der Wohnung" },
      {
        limiter: limiter(),
        bot: {
          translation: {
            ...deps,
            call: async () => {
              throw new Error("must not be called");
            },
          },
        },
      },
    );
    assert.equal(queued.length, count);
  } finally {
    await prisma.workspace.delete({ where: { id: workspace.id } }).catch(() => null);
  }
});

test("AI-first bot in another language: answers, follow-ups, people, privacy, history and stepping back", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const { requireTenant } = await import("@/lib/support/tenant");
  const chat = await import("@/lib/support/chat");
  const sources = await import("@/lib/support-bot/sources");
  const profile = await import("@/lib/support-bot/profile");
  const { appendMessage, getTicket } = await import("@/lib/support/tickets");
  const { createLimiter } = await import("@/lib/support/rate-limit");
  const { runPendingTranslations } = await import("@/lib/support/ticket-translation");
  const { NO_ANSWER } = await import("@/lib/support/widget-strings");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "First test", slug: `first-test-${stamp}` } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "A", slug: `first-a-${stamp}` } });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const limiter = () => createLimiter({ limit: 100, windowMs: 60_000 });
  const translation = { call: translator, enqueue: async () => {} };
  const model = (value: Record<string, unknown>, seen?: string[]) => ({
    call: reply(said({ answer: "", used_sources: [], confidence: 0, kind: "cannot", ...value }), seen),
    monthlyAllowance: async () => null,
    limiter: limiter(),
    translation,
  });
  const passes = (reason: string) => ({
    ...model({}),
    call: standIn({ use: [["pass_to_team", { reason, summary: "They ask for a person." }]] }),
  });
  try {
    await allowAi(workspace.id, true);
    await prisma.supportSettings.create({
      data: { workspaceId: workspace.id, websiteId: website.id, translateCustom: true, translateEnabled: true },
    });
    await sources.createTextSource(t, {
      title: "Viewings",
      content: "## Book a viewing\n\nOpen the page of the home, choose Book a viewing and pick a time that suits you.",
    });
    await giveProvider(workspace.id);
    const base = {
      name: "Helper",
      greeting: "Hi",
      tone: "friendly",
      topics: [],
      sensitiveTopics: ["refund"],
      minConfidence: 0.6,
      accentColor: null,
    };
    await profile.saveProfile(t, base);
    assert.equal((await profile.toProfile(t)).answerMode, "assist", "assisting is the default");
    await profile.markTestPassed(t);
    await profile.setEnabled(t, true);

    // Assisting: a German refund request is routed on its English translation.
    const assisted = await chat.sendChatMessage(
      t,
      "visitor-assist",
      { message: "Ich möchte bitte mein Geld zurück haben" },
      { limiter: limiter(), bot: model({}) },
    );
    assert.equal(assisted.bot?.kind, "handoff");
    const failed = await chat.sendChatMessage(
      t,
      "visitor-failed",
      { message: "Wie buche ich eine Besichtigung?" },
      { limiter: limiter(), bot: { ...model({}), translation: { call: broken, enqueue: async () => {} } } },
    );
    assert.equal(failed.bot?.kind, "fallback", "a question that cannot be translated is not guessed at");

    await profile.saveProfile(t, { ...base, answerMode: "ai_first" });
    const visitorKey = "visitor-first";
    const seen: string[] = [];
    const answered = await chat.sendChatMessage(
      t,
      visitorKey,
      { message: "Wie buche ich eine Besichtigung?" },
      {
        limiter: limiter(),
        bot: model(
          { kind: "answer", answer: "Öffne die Seite der Wohnung und wähle eine Zeit.", used_sources: [1], confidence: 0.9 },
          seen,
        ),
      },
    );
    assert.equal(answered.bot?.kind, "answer");
    // With the account lookup on, a short "pick an action" call comes first; the answer call is the one that starts with the question.
    assert.match(
      seen.find((text) => !text.includes("<actions>")) ?? "",
      /<question>\nWie buche ich eine Besichtigung\?/,
      "the model sees what was really written",
    );
    let stored = await getTicket(t, answered.ticketId);
    assert.equal((stored.messages[0].translation as { text: string }).text, "How do I book a viewing?");
    assert.deepEqual(stored.messages[1].translation, { status: "pending" }, "the answer is translated for the team");
    assert.equal(
      (await prisma.botTurn.findFirstOrThrow({ where: { websiteId: website.id, ticketId: answered.ticketId } })).question,
      "How do I book a viewing?",
    );

    const id = answered.ticketId;
    const again = (message: string, deps: ReturnType<typeof model>) =>
      chat.sendChatMessage(t, visitorKey, { message, ticketId: id }, { limiter: limiter(), bot: deps });
    const unable = await again(
      "Hallo, ich brauche Hilfe mit der Wohnung",
      model({ answer: "Das kann nur eine Person.", kind: "cannot" }, seen),
    );
    assert.equal(unable.bot?.kind, "answer", "what it cannot do is said, not handed over by itself");
    const refund = await chat.sendChatMessage(
      t,
      "visitor-refund",
      { message: "Ich möchte bitte mein Geld zurück haben" },
      { limiter: limiter(), bot: model({}) },
    );
    assert.equal(refund.bot?.kind, "handoff", "a sensitive topic goes to a person before the model is asked");
    assert.match(seen.at(-1)!, /<history>\nvisitor: Wie buche/);

    const invented = await again(
      "Wie buche ich eine Besichtigung?",
      model({ kind: "answer", answer: "Erfunden.", used_sources: [], confidence: 1 }),
    );
    assert.ok(
      invented.bot?.kind === "answer" && invented.bot.text === `[de] ${NO_ANSWER}`,
      "an answer resting on nothing is not shown",
    );

    const gaps = await prisma.botUnanswered.count({ where: { websiteId: website.id } });
    const greeting = await again(
      "Hallo, ich brauche Hilfe mit der Wohnung",
      model({ kind: "chat", answer: "Gerne. Worum geht es?" }),
    );
    assert.ok(greeting.bot?.kind === "answer" && greeting.bot.text === "Gerne. Worum geht es?");
    assert.equal(await prisma.botUnanswered.count({ where: { websiteId: website.id } }), gaps, "a follow-up question is no gap");

    const person = await again("Ich möchte mit einem Menschen sprechen", passes("asked"));
    assert.ok(person.bot?.kind === "handoff" && person.bot.reason === "person_request");
    const privacy = await again("Hallo, ich brauche Hilfe mit der Wohnung", passes("privacy"));
    assert.ok(privacy.bot?.kind === "handoff" && privacy.bot.reason === "privacy");

    await appendMessage(t, id, { authorType: "AGENT", body: "I am here now." });
    const quiet = await again("Danke", model({ kind: "chat", answer: "no" }));
    assert.equal(quiet.bot, null, "the bot stops once a teammate has replied");

    // The handoff line is said in the visitor's language, the built-in one and the team's own.
    const told = await chat.requestPerson(t, visitorKey, id, { email: "kunde@example.test", translation });
    assert.deepEqual(
      [told.message, told.custom],
      ["[de] Nobody is here right now. The reply comes here and to kunde@example.test.", true],
    );
    const own = await chat.requestPerson(t, visitorKey, id, {
      email: "kunde@example.test",
      offlineMessage: "We are away.",
      translation,
    });
    assert.deepEqual([own.message, own.custom], ["[de] We are away.", true]);
    const unsaid = await chat.requestPerson(t, visitorKey, id, { email: "kunde@example.test", translation: { call: broken } });
    assert.equal(unsaid.mode, "email", "a failed translation never stops a handoff");

    // A worker with no provider leaves messages waiting for one that has it.
    const waiting = await appendMessage(t, id, {
      authorType: "VISITOR",
      body: "Noch eine Frage",
      translation: { status: "pending" },
    });
    await prisma.aiProvider.deleteMany({ where: { workspaceId: workspace.id } });
    await assert.rejects(() => runPendingTranslations(t, id, {}), /No AI provider/);
    assert.deepEqual((await prisma.supportMessage.findFirstOrThrow({ where: { id: waiting.id } })).translation, {
      status: "pending",
    });

    // Translation off: the model itself still recognises a request for a person.
    await prisma.supportSettings.update({ where: { websiteId: website.id }, data: { translateEnabled: false } });
    const plain = await chat.sendChatMessage(
      t,
      "visitor-plain",
      { message: "Quiero hablar con alguien" },
      {
        limiter: limiter(),
        bot: {
          ...passes("asked"),
          translation: {
            call: async () => {
              throw new Error("must not translate");
            },
          },
        },
      },
    );
    assert.equal(plain.bot?.kind, "handoff");
    stored = await getTicket(t, id);
    assert.ok(stored.messages.length > 5);
  } finally {
    await prisma.workspace.delete({ where: { id: workspace.id } }).catch(() => null);
  }
});
