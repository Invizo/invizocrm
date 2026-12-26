import { test } from "node:test";
import assert from "node:assert/strict";
import type { Definition, Step } from "./definition";

const say = (id: string, text: string): Step => ({ id, type: "message", text });

test("flows run in real conversations without trapping the visitor or bothering the team early", async () => {
  process.env.INVIZO_INGEST_SECRET ||= "test-secret-for-widget";
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const widget = await import("@/lib/support/widget");
  const pub = await import("@/lib/support/public-chat");
  const help = await import("@/lib/support/help");
  const store = await import("./store");
  const { appendMessage } = await import("@/lib/support/tickets");
  const { recordBreaching } = await import("@/lib/support/notifications");
  const { signToken } = await import("@/lib/support/widget-token");
  const { requireTenant } = await import("@/lib/support/tenant");

  const stamp = Date.now();
  const origin = "https://homes.example.com";
  const workspace = await prisma.workspace.create({ data: { name: "Runs", slug: `runs-${stamp}` } });
  const user = await prisma.user.create({ data: { email: `runs-${stamp}@example.com`, name: "Agent" } });
  const website = await prisma.website.create({ data: { workspaceId: workspace.id, name: "r", slug: `runs-r-${stamp}` } });
  const t = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const base = {
    allowedDomains: ["homes.example.com"],
    prechatFields: [],
    autoMessages: {},
    quickReplies: [],
    autoCloseDays: null,
    botFirst: false,
    offlineMode: "bot" as const,
  };
  const never = { days: {}, timezone: "UTC" };
  const code = (wanted: string) => (e: { code?: string }) => e.code === wanted;
  try {
    const wa = await widget.ensureWidget(t);
    await widget.saveWidget(t, base);
    // Nobody online and no office hours, so a hand-over takes the offline road every time.
    await prisma.supportSettings.upsert({
      where: { websiteId: website.id },
      create: { workspaceId: workspace.id, websiteId: website.id, businessHours: never },
      update: { businessHours: never },
    });
    const article = await help.createArticle(t, { title: "Reinstalling", body: "Steps to reinstall." });
    await help.setArticleStatus(t, article.id, "PUBLISHED");

    const publish = async (name: string, definition: Definition) => {
      const { id } = await store.createFlow(t, name);
      await store.saveFlow(t, id, { draft: definition });
      await store.publishFlow(t, id);
      return id;
    };
    const welcome: Definition = {
      trigger: { type: "new" },
      steps: [
        say("hi", "Hi there"),
        {
          id: "pick",
          type: "buttons",
          text: "What do you need?",
          options: [
            {
              id: "inst",
              label: "Installing",
              steps: [
                { id: "art", type: "article", articleId: article.id },
                { id: "fin", type: "end" },
              ],
            },
            {
              id: "bill",
              label: "Billing",
              steps: [
                { id: "mail", type: "ask", text: "Your email?", detail: "email" },
                { id: "what", type: "ask", text: "Which invoice?", detail: "answer" },
                { id: "hand", type: "person", priority: "HIGH", tag: "billing" },
              ],
            },
            { id: "else", label: "Something else", steps: [{ id: "bot", type: "bot" }] },
          ],
        },
      ],
    };
    const welcomeId = await publish("Welcome", welcome);

    const open = async (extra: object = {}) => {
      const session = await pub.openSession(wa.key, { origin, ...extra });
      return { session, ctx: await pub.authenticatePublic(wa.key, session.token) };
    };
    const tickets = () => prisma.supportTicket.count({ where: { websiteId: website.id } });
    const runOf = (ticketId: string) => prisma.supportFlowRun.findUniqueOrThrow({ where: { ticketId } });
    const notes = async (ticketId: string) =>
      (await prisma.supportMessage.findMany({ where: { ticketId, authorType: "NOTE" }, orderBy: { createdAt: "asc" } })).map(
        (m) => m.body,
      );

    // Looking creates nothing.
    const ann = await open();
    const { opening } = await pub.publicOpening(ann.ctx, "/");
    assert.deepEqual(
      opening?.says.map((s) => s.text),
      ["Hi there", "What do you need?"],
    );
    assert.equal(opening?.waiting?.kind, "buttons");
    assert.equal(await tickets(), 0);
    assert.equal(await prisma.supportFlowRun.count({ where: { websiteId: website.id } }), 0);
    const press = (stepId: string, optionId: string, ticketId?: string) => ({
      ticketId: ticketId ?? null,
      flowId: opening!.flowId,
      versionId: opening!.versionId,
      stepId,
      optionId,
      path: "/",
    });

    // Billing: the first press creates the conversation, and nobody is told before the hand-over.
    const first = await pub.publicChoose(ann.ctx, press("pick", "bill"));
    assert.deepEqual(
      first.messages.map((m) => [m.from, m.body]),
      [
        ["bot", "Hi there"],
        ["bot", "What do you need?"],
        ["visitor", "Billing"],
        ["bot", "Your email?"],
      ],
    );
    assert.deepEqual(first.flow, { stepId: "mail", kind: "ask", detail: "email" });
    const quiet = await prisma.supportTicket.findUniqueOrThrow({ where: { id: first.ticketId } });
    assert.deepEqual([quiet.lastMessageAuthor, quiet.assigneeId, quiet.tags], ["SYSTEM", null, ["flow"]]);
    await recordBreaching(user.id, workspace.id, new Date(Date.now() + 3 * 86_400_000));
    assert.equal(
      await prisma.supportNotificationState.count({ where: { ticketId: first.ticketId } }),
      0,
      "a run in progress is not late",
    );

    // A bad address is refused and nothing is kept.
    const before = await prisma.supportMessage.count({ where: { ticketId: first.ticketId } });
    await assert.rejects(
      () => pub.publicSend(ann.ctx, { message: "not an address", ticketId: first.ticketId }),
      code("invalid_email"),
    );
    assert.equal(await prisma.supportMessage.count({ where: { ticketId: first.ticketId } }), before);

    const second = await pub.publicSend(ann.ctx, { message: "Ann@Example.com", ticketId: first.ticketId });
    assert.equal(second.flow?.stepId, "what");
    assert.equal(
      (await prisma.supportTicket.findUniqueOrThrow({ where: { id: first.ticketId } })).requesterEmail,
      "ann@example.com",
    );
    assert.equal(
      (await prisma.supportVisitor.findFirstOrThrow({ where: { tickets: { some: { id: first.ticketId } } } })).email,
      "ann@example.com",
    );

    const third = await pub.publicSend(ann.ctx, { message: "March", ticketId: first.ticketId });
    assert.equal(third.flow, null);
    assert.equal("handoff" in third && third.handoff?.mode, "email", "offline with a known address");
    const handed = await prisma.supportTicket.findUniqueOrThrow({ where: { id: first.ticketId } });
    assert.deepEqual([handed.priority, handed.lastMessageAuthor], ["HIGH", "VISITOR"]);
    assert.ok(handed.tags.includes("billing"));
    assert.equal((await runOf(first.ticketId)).status, "HANDED");
    const summary = (await notes(first.ticketId)).find((n) => n.startsWith("Chat flow"));
    assert.match(summary!, /Chose: Billing[\s\S]*Your email\? → ann@example\.com[\s\S]*Which invoice\? → March/);

    // Offline with no address: the window is told to ask for one.
    const nomail = await publish("Straight to a person", {
      trigger: { type: "words", values: ["human"] },
      steps: [{ id: "p", type: "person" }],
    });
    const early = await open();
    const greeted = await pub.publicSend(early.ctx, { message: "A human please", path: "/" });
    assert.equal((await runOf(greeted.ticketId)).flowId, welcomeId, "the flow higher in the list decides when both fit");
    assert.equal((await runOf(greeted.ticketId)).status, "HANDED", "and a person can be asked for in words at any step");
    await store.moveFlow(t, nomail, -1);
    const ned = await open();
    const wanted = await pub.publicSend(ned.ctx, { message: "A human please", path: "/" });
    assert.equal("needEmail" in wanted && wanted.needEmail, true);
    assert.equal((await pub.publicHandoff(ned.ctx, wanted.ticketId, "ned@example.com")).mode, "email");

    // Typing a button's words presses it; the article is shared and the flow finishes.
    const bea = await open();
    const typed = await pub.publicSend(bea.ctx, { message: "installing", path: "/" });
    assert.deepEqual(
      typed.messages?.map((m) => m.body),
      ["Hi there", "What do you need?", "installing", "Shared article: Reinstalling"],
    );
    assert.equal(typed.messages?.at(-1)?.article?.title, "Reinstalling");
    assert.equal((await runOf(typed.ticketId)).status, "FINISHED");
    await recordBreaching(user.id, workspace.id, new Date(Date.now() + 3 * 86_400_000));
    assert.equal(await prisma.supportNotificationState.count({ where: { ticketId: typed.ticketId } }), 0);

    const { loadInboxPage } = await import("@/lib/support/inbox-data");
    const { supportPermissions } = await import("@/lib/support/permissions");
    const websites = [{ id: website.id, name: "r", kind: "APP" as const, code: "RRR", archived: false }];
    const dueOf = async () =>
      (
        await loadInboxPage(
          { workspaceId: workspace.id, websiteIds: [website.id] },
          websites as never,
          user.id,
          { view: "inbox", q: "", breaching: false, ticket: null },
          supportPermissions("manager"),
        )
      ).rows;
    assert.equal((await dueOf()).find((r) => r.id === typed.ticketId)?.target, null, "a finished flow has no reply due");
    await pub.publicSend(bea.ctx, { message: "That did not help", ticketId: typed.ticketId });
    assert.ok((await dueOf()).find((r) => r.id === typed.ticketId)?.target, "once the visitor writes again, someone is waiting");

    // Writing something else is an ordinary message, and the buttons stay.
    const cal = await open();
    const other = await pub.publicSend(cal.ctx, { message: "My export is broken", path: "/" });
    assert.equal((await runOf(other.ticketId)).status, "RUNNING");
    assert.equal(other.flow?.stepId, "pick");
    assert.equal(
      (await prisma.supportTicket.findUniqueOrThrow({ where: { id: other.ticketId } })).lastMessageAuthor,
      "VISITOR",
      "the team hears of it",
    );
    assert.deepEqual(
      other.messages?.map((m) => m.body),
      ["Hi there", "What do you need?", "My export is broken"],
    );

    // Leaving part-way, in an existing run.
    const dee = await open();
    const mid = await pub.publicChoose(dee.ctx, press("pick", "bill"));
    await pub.publicSend(dee.ctx, { message: "dee@example.com", ticketId: mid.ticketId });
    await assert.rejects(
      () => pub.publicChoose(dee.ctx, press("pick", "inst", mid.ticketId)),
      code("flow_changed"),
      "no jumping back to an earlier step",
    );

    // A reply from a person ends the flow.
    await appendMessage(t, mid.ticketId, { authorType: "AGENT", body: "I can take this" });
    assert.equal((await runOf(mid.ticketId)).status, "HANDED");
    assert.equal((await pub.publicPoll(dee.ctx, mid.ticketId, null)).flow, null);

    // Two presses at once run one branch; someone else cannot press at all.
    const eve = await open();
    const fay = await open();
    const mine = await pub.publicChoose(eve.ctx, press("pick", "bill"));
    await assert.rejects(() => pub.publicChoose(fay.ctx, press("mail", "x", mine.ticketId)), code("not_found"));
    const twice = await open();
    const asking: Definition = {
      trigger: { type: "pages", values: ["/pricing*"] },
      steps: [
        {
          id: "q",
          type: "buttons",
          text: "Plan?",
          options: [
            { id: "a", label: "Basic", steps: [say("b1", "Basic it is"), { id: "b2", type: "end" }] },
            { id: "b", label: "Pro", steps: [say("p1", "Pro it is"), { id: "p2", type: "end" }] },
          ],
        },
      ],
    };
    const pricingId = await publish("Pricing", asking);
    assert.equal((await pub.publicOpening(twice.ctx, "/pricing/all")).opening?.flowId, welcomeId, "it is last in the list");
    await store.moveFlow(t, pricingId, -1);
    const priced = (await pub.publicOpening(twice.ctx, "/pricing/all")).opening!;
    assert.equal(priced.flowId, pricingId, "moved up, its page comes first");
    assert.equal((await pub.publicOpening(twice.ctx, "/")).opening?.flowId, welcomeId);
    await assert.rejects(
      () =>
        pub.publicChoose(twice.ctx, {
          ticketId: null,
          flowId: priced.flowId,
          versionId: priced.versionId,
          stepId: "q",
          optionId: "a",
          path: "/",
        }),
      code("flow_changed"),
    );

    // Republishing leaves a visitor inside on the version they started with.
    await store.saveFlow(t, welcomeId, {
      draft: { trigger: { type: "new" }, steps: [say("new", "Brand new"), { id: "over", type: "end" }] },
    });
    await store.publishFlow(t, welcomeId);
    const kept = await pub.publicSend(eve.ctx, { message: "eve@example.com", ticketId: mine.ticketId });
    assert.equal(kept.messages?.at(-1)?.body, "Which invoice?");
    await assert.rejects(() => pub.publicChoose(fay.ctx, press("pick", "inst")), code("flow_changed"), "the opening moved on");

    // With the bot off, "let the bot answer" offers a person instead of leaving the visitor waiting.
    await store.saveFlow(t, welcomeId, { draft: welcome });
    await store.publishFlow(t, welcomeId);
    const gil = await open();
    const again = (await pub.publicOpening(gil.ctx, "/")).opening!;
    const botted = await pub.publicChoose(gil.ctx, {
      ticketId: null,
      flowId: again.flowId,
      versionId: again.versionId,
      stepId: "pick",
      optionId: "else",
      path: "/",
    });
    assert.equal("offerPerson" in botted && botted.offerPerson, true);

    // The person beside the buttons works before there is a conversation, and ends the flow.
    const jo = await open();
    const now = (await pub.publicOpening(jo.ctx, "/")).opening!;
    const asked = await pub.publicChoose(jo.ctx, {
      ticketId: null,
      flowId: now.flowId,
      versionId: now.versionId,
      stepId: "pick",
      optionId: "person:ask",
      path: "/",
    });
    assert.equal(asked.messages.at(-1)?.body, "Talk to a person");
    assert.equal("needEmail" in asked && asked.needEmail, true);
    assert.equal((await runOf(asked.ticketId)).status, "HANDED");

    // An emailed link and the leave-a-message form start no flow.
    const link = signToken({ k: wa.key, sub: `ticket:${first.ticketId}`, exp: Date.now() + 60_000 }, "support-widget-continue");
    const emailed = await open({ continueToken: link });
    assert.equal((await pub.publicOpening(emailed.ctx, "/")).opening, null);
    await widget.saveWidget(t, { ...base, offlineMode: "form" });
    const hal = await open();
    assert.equal((await pub.publicOpening(hal.ctx, "/")).opening, null);
    const left = await pub.publicSend(hal.ctx, { message: "A human please", path: "/" });
    assert.equal(await prisma.supportFlowRun.count({ where: { ticketId: left.ticketId } }), 0);
    await assert.rejects(
      () =>
        pub.publicChoose(hal.ctx, {
          ticketId: null,
          flowId: again.flowId,
          versionId: again.versionId,
          stepId: "pick",
          optionId: "else",
          path: "/",
        }),
      code("flow_changed"),
    );

    // With no published flow, the chat is as it was.
    await widget.saveWidget(t, base);
    for (const id of [welcomeId, pricingId, nomail]) await store.deleteFlow(t, id);
    const ivy = await open();
    const plain = await pub.publicSend(ivy.ctx, { message: "Just a question", path: "/" });
    assert.equal(plain.flow, null);
    assert.deepEqual((await prisma.supportTicket.findUniqueOrThrow({ where: { id: plain.ticketId } })).tags, []);
  } finally {
    await prisma.supportTicket.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.website.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  }
});
