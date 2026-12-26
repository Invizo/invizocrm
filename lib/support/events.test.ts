import { test } from "node:test";
import assert from "node:assert/strict";
import { verifySignature, SIGNATURE_HEADER, DELIVERY_HEADER, EVENT_HEADER } from "@/lib/webhooks/signing";
import {
  EVENT_API_VERSION,
  SLACK_EVENTS,
  WEBHOOK_EVENTS,
  buildWebhookPayload,
  conversationUrl,
  isEventFor,
  publicAuthor,
  renderSlackEvent,
  sampleTicket,
  slackEscape,
} from "@/lib/support/events";

const now = new Date("2026-12-18T10:00:00Z");
const ticket = {
  ...sampleTicket("Harbour Homes"),
  id: "t1",
  websiteId: 7,
  number: 42,
  subject: "Viewing on Friday",
  requesterName: null,
  requesterEmail: "ana@homes.example",
  tags: ["billing"],
  createdAt: now,
};

test("events: notes and plain system lines never leave the workspace; visitor, agent and bot messages do", () => {
  assert.equal(publicAuthor({ authorType: "VISITOR", attachments: null }), "visitor");
  assert.equal(publicAuthor({ authorType: "AGENT", attachments: null }), "agent");
  assert.equal(publicAuthor({ authorType: "SYSTEM", attachments: { bot: { turnId: "x" } } }), "bot");
  assert.equal(publicAuthor({ authorType: "SYSTEM", attachments: null }), null);
  assert.equal(publicAuthor({ authorType: "NOTE", attachments: null }), null);
});

test("events: the webhook payload has the documented shape", () => {
  const message = { id: "m1", authorType: "VISITOR", body: "Can we come at 10?", attachments: null, createdAt: now };
  const payload = buildWebhookPayload({ id: "evt_1", type: "message.created", ticket, message, now });
  assert.deepEqual(payload, {
    id: "evt_1",
    type: "message.created",
    created: "2026-12-18T10:00:00.000Z",
    apiVersion: EVENT_API_VERSION,
    data: {
      conversation: {
        id: "t1",
        number: 42,
        subject: "Viewing on Friday",
        status: "open",
        priority: "normal",
        channel: "chat",
        website: { id: 7, name: "Harbour Homes" },
        visitor: { name: "ana@homes.example", email: "ana@homes.example" },
        assigneeId: null,
        tags: ["billing"],
        createdAt: "2026-12-18T10:00:00.000Z",
        url: conversationUrl("t1"),
      },
      message: { id: "m1", author: "visitor", text: "Can we come at 10?", createdAt: "2026-12-18T10:00:00.000Z" },
    },
  });
  // A note passed by mistake is dropped from the payload rather than sent.
  assert.equal(
    buildWebhookPayload({ id: "evt_2", type: "conversation.solved", ticket, message: { ...message, authorType: "NOTE" }, now })
      .data.message,
    undefined,
  );
  assert.equal(
    buildWebhookPayload({ id: "evt_3", type: "conversation.created", ticket: { ...ticket, requesterEmail: null }, now }).data
      .conversation.visitor.name,
    "Visitor",
  );
});

test("events: each kind of endpoint takes only its own events", () => {
  assert.ok(isEventFor("webhook", "message.created"));
  assert.ok(!isEventFor("slack", "message.created"));
  assert.ok(isEventFor("slack", "conversation.handover"));
  assert.ok(!isEventFor("webhook", "conversation.handover"));
  assert.equal(WEBHOOK_EVENTS.length, 5);
  assert.equal(SLACK_EVENTS.length, 4);
});

test("events: a Slack message links to the conversation and carries the visitor's words only with previews on", () => {
  const input = {
    type: "conversation.created" as const,
    ticket,
    preview: "Hello <!channel> & <https://evil.example|click>" + " x".repeat(200),
  };
  const on = JSON.stringify(renderSlackEvent({ ...input, includePreview: true }));
  const off = JSON.stringify(renderSlackEvent({ ...input, includePreview: false }));
  assert.match(on, /\/support\/inbox\?ticket=t1/);
  assert.match(on, /&lt;!channel&gt; &amp; &lt;https/);
  assert.doesNotMatch(on, /<!channel>/);
  assert.doesNotMatch(off, /Hello/);
  assert.match(off, /Harbour Homes/);
  const quote = renderSlackEvent({ ...input, includePreview: true }).blocks.find(
    (block) => "text" in block && block.text?.text.startsWith(">"),
  );
  assert.ok(
    quote && "text" in quote && quote.text!.text.length <= 1 + 200 + 40,
    "the preview is cut to 200 characters before escaping",
  );
  assert.equal(slackEscape("a<b>&c"), "a&lt;b&gt;&amp;c");
  assert.match(
    JSON.stringify(renderSlackEvent({ ...input, type: "conversation.assigned", assigneeName: "Nadia", includePreview: false })),
    /Assigned to\*\\nNadia/,
  );
});

test("events: each conversation change queues one delivery; deliveries are signed, retried, and pause the endpoint after 10 failures", async () => {
  const { systemDb } = await import("@/lib/db");
  const prisma = systemDb();
  const tickets = await import("@/lib/support/tickets");
  const { requireTenant } = await import("@/lib/support/tenant");
  const { createEndpoint, updateEndpoint, listEndpoints, rotateSecret, recentDeliveries, EndpointError } =
    await import("@/lib/support/event-endpoints");
  const { processEventDelivery, sendTestEvent, cleanupDeliveries, MAX_EVENT_FAILURES } =
    await import("@/lib/support/event-delivery");
  const { setEventEnqueue, forgetEndpoints, emitSupportEvent, MAX_ENDPOINTS } = await import("@/lib/support/events");

  const stamp = Date.now();
  const workspace = await prisma.workspace.create({ data: { name: "Events test", slug: `events-test-${stamp}` } });
  const website = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Website", slug: `events-app-${stamp}` },
  });
  const other = await prisma.website.create({
    data: { workspaceId: workspace.id, name: "Other", slug: `events-other-${stamp}` },
  });
  const tenant = requireTenant({ workspaceId: workspace.id, websiteId: website.id });
  const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const queued: string[] = [];
  setEventEnqueue(async (job) => void queued.push(job.deliveryId));
  const sent: { url: string; body: string; headers: Record<string, string> }[] = [];
  let answer = 200;
  const emails: string[] = [];
  const deps = {
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, body: String(init.body), headers: init.headers as Record<string, string> });
      return new Response(answer === 200 ? "ok" : "nope", { status: answer });
    }) as unknown as typeof fetch,
    lookup,
    sendEmail: async (mail: { to: string }) => void emails.push(mail.to) as never,
    now: () => now,
  };
  try {
    // Unsafe and wrong addresses are refused before anything is saved.
    const base = {
      kind: "webhook" as const,
      name: "CRM",
      events: [
        "conversation.created",
        "message.created",
        "conversation.assigned",
        "conversation.solved",
        "conversation.reopened",
      ],
      websiteId: website.id,
      includePreview: true,
    };
    await assert.rejects(() => createEndpoint(workspace.id, { ...base, url: "http://example.com/hook" }, lookup), /https/);
    await assert.rejects(
      () => createEndpoint(workspace.id, { ...base, url: "https://127.0.0.1/hook" }, lookup),
      /private or internal/,
    );
    await assert.rejects(
      () =>
        createEndpoint(
          workspace.id,
          { ...base, kind: "slack", url: "https://example.com/hook", events: ["conversation.created"] },
          lookup,
        ),
      /hooks\.slack\.com/,
    );
    await assert.rejects(
      () => createEndpoint(workspace.id, { ...base, url: "https://example.com/hook", events: ["conversation.handover"] }, lookup),
      EndpointError,
    );

    const { endpoint, secret } = await createEndpoint(
      workspace.id,
      { ...base, url: "https://example.com/hook?token=abc" },
      lookup,
    );
    assert.match(secret ?? "", /^whsec_/);
    assert.equal(endpoint.urlHint, "example.com");
    // Nothing a list returns holds the address or the secret.
    assert.doesNotMatch(JSON.stringify(await listEndpoints(workspace.id)), /token=abc|whsec_|example\.com\/hook/);
    forgetEndpoints(workspace.id);

    const t = await tickets.createTicket(tenant, {
      subject: "Help",
      channel: "CHAT",
      firstMessage: { authorType: "VISITOR", body: "Hi there" },
    });
    await tickets.appendMessage(tenant, t.id, { authorType: "NOTE", body: "internal only" });
    await tickets.appendMessage(tenant, t.id, { authorType: "SYSTEM", body: "The team is away" });
    await tickets.appendMessage(tenant, t.id, { authorType: "AGENT", body: "On it" });
    await tickets.assignTicket(tenant, t.id, "agent-1");
    await tickets.assignTicket(tenant, t.id, "agent-1");
    await tickets.changeStatus(tenant, t.id, "SOLVED");
    await tickets.changeStatus(tenant, t.id, "SOLVED");
    await tickets.appendMessage(tenant, t.id, { authorType: "VISITOR", body: "Still broken" });
    // Another website's conversation is not this endpoint's business; spam is nobody's.
    await tickets.createTicket(requireTenant({ workspaceId: workspace.id, websiteId: other.id }), {
      subject: "Elsewhere",
      channel: "CHAT",
    });
    const spam = await tickets.createTicket(tenant, { subject: "Spam", channel: "CHAT" });
    await prisma.supportTicket.update({ where: { id: spam.id }, data: { isSpam: true } });
    await tickets.appendMessage(tenant, spam.id, { authorType: "VISITOR", body: "buy now" });

    const rows = await prisma.supportEventDelivery.findMany({
      where: { endpointId: endpoint.id },
      orderBy: { createdAt: "asc" },
    });
    assert.deepEqual(
      rows.map((row) => row.eventType),
      [
        "conversation.created",
        "message.created",
        "conversation.assigned",
        "conversation.solved",
        "message.created",
        "conversation.reopened",
        "conversation.created",
      ],
    );
    assert.equal(queued.length, rows.length);
    assert.doesNotMatch(JSON.stringify(rows.map((row) => row.payload)), /internal only|The team is away/);

    // Delivered: signed with the endpoint's secret, with the event id that stays the same on a retry.
    answer = 500;
    await assert.rejects(() => processEventDelivery(rows[1].id, 1, deps));
    await assert.rejects(() => processEventDelivery(rows[1].id, 2, deps));
    answer = 200;
    assert.deepEqual(await processEventDelivery(rows[1].id, 3, deps), { delivered: true, attempt: 3 });
    const last = sent.at(-1)!;
    assert.equal(last.url, "https://example.com/hook?token=abc");
    assert.ok(verifySignature(secret!, last.body, last.headers[SIGNATURE_HEADER], Math.floor(now.getTime() / 1000)));
    assert.equal(last.headers[EVENT_HEADER], "message.created");
    assert.deepEqual(new Set(sent.map((s) => s.headers[DELIVERY_HEADER])).size, 1);
    assert.deepEqual(new Set(sent.map((s) => s.body)).size, 1, "every retry sends the same body");
    assert.equal(JSON.parse(last.body).data.message.text, "On it");
    const logged = (await recentDeliveries(workspace.id, endpoint.id)).find((d) => d.id === rows[1].id)!;
    assert.deepEqual([logged.status, logged.attempts, logged.lastStatusCode], ["delivered", 3, 200]);

    // A rotated secret signs what is sent next.
    const rotated = await rotateSecret(workspace.id, endpoint.id);
    await processEventDelivery(rows[0].id, 1, deps);
    assert.ok(
      verifySignature(rotated, sent.at(-1)!.body, sent.at(-1)!.headers[SIGNATURE_HEADER], Math.floor(now.getTime() / 1000)),
    );
    assert.ok(
      !verifySignature(secret!, sent.at(-1)!.body, sent.at(-1)!.headers[SIGNATURE_HEADER], Math.floor(now.getTime() / 1000)),
    );

    // A test send is logged and does not count against the endpoint.
    answer = 404;
    assert.deepEqual(
      await sendTestEvent(await prisma.supportEventEndpoint.findUniqueOrThrow({ where: { id: endpoint.id } }), deps),
      { ok: false, statusCode: 404, error: "HTTP 404" },
    );
    assert.equal((await prisma.supportEventEndpoint.findUniqueOrThrow({ where: { id: endpoint.id } })).consecutiveFailures, 0);

    // 404 is final at once; ten in a row pause the endpoint and email the managers once.
    await prisma.membership.create({
      data: {
        workspaceId: workspace.id,
        userId: (await prisma.user.create({ data: { name: "Owner", email: `events-owner-${stamp}@example.com` } })).id,
        kind: "ADMIN",
      },
    });
    for (let i = 0; i < MAX_EVENT_FAILURES; i += 1) {
      const d = await prisma.supportEventDelivery.create({
        data: {
          workspaceId: workspace.id,
          endpointId: endpoint.id,
          eventId: `evt_fail_${i}`,
          eventType: "conversation.solved",
          payload: {},
        },
      });
      await assert.rejects(() => processEventDelivery(d.id, 1, deps), /HTTP 404/);
    }
    const paused = await prisma.supportEventEndpoint.findUniqueOrThrow({ where: { id: endpoint.id } });
    assert.deepEqual([paused.active, emails.length], [false, 1]);
    assert.match(paused.pausedReason ?? "", /Paused after 10 failed deliveries/);
    // Paused: nothing new is queued, and what was queued is not sent.
    const before = await prisma.supportEventDelivery.count({ where: { endpointId: endpoint.id } });
    assert.equal(await emitSupportEvent(tenant, "conversation.solved", { ticketId: t.id }), 0);
    assert.equal(await prisma.supportEventDelivery.count({ where: { endpointId: endpoint.id } }), before);
    assert.deepEqual(await processEventDelivery(rows[2].id, 1, deps), { skipped: true });
    // Turned back on with a clean count.
    assert.deepEqual(
      [
        (await updateEndpoint(workspace.id, endpoint.id, { active: true })).active,
        (await prisma.supportEventEndpoint.findUniqueOrThrow({ where: { id: endpoint.id } })).consecutiveFailures,
      ],
      [true, 0],
    );

    // One delivery per endpoint for a deduplicated event, however often it is raised.
    forgetEndpoints(workspace.id);
    const slack = await createEndpoint(
      workspace.id,
      {
        kind: "slack",
        name: "#support",
        url: "https://hooks.slack.com/services/T000/B000/XXXX",
        events: ["conversation.first_reply_due", "conversation.created"],
        websiteId: null,
        includePreview: false,
      },
      lookup,
    );
    assert.equal(slack.secret, null);
    assert.equal(
      await emitSupportEvent(tenant, "conversation.first_reply_due", { ticketId: t.id, dedupeKey: `first_reply_due_${t.id}` }),
      1,
    );
    assert.equal(
      await emitSupportEvent(tenant, "conversation.first_reply_due", { ticketId: t.id, dedupeKey: `first_reply_due_${t.id}` }),
      0,
    );
    answer = 200;
    const due = await prisma.supportEventDelivery.findFirstOrThrow({ where: { endpointId: slack.endpoint.id } });
    await processEventDelivery(due.id, 1, deps);
    assert.match(sent.at(-1)!.url, /hooks\.slack\.com/);
    assert.match(sent.at(-1)!.body, /First reply due soon/);
    assert.doesNotMatch(sent.at(-1)!.body, /Still broken/, "previews are off for this connection");
    assert.equal(sent.at(-1)!.headers[SIGNATURE_HEADER], undefined);

    // The limit counts webhooks and Slack together.
    for (let i = 2; i < MAX_ENDPOINTS; i += 1)
      await createEndpoint(workspace.id, { ...base, name: `E${i}`, url: "https://example.com/hook" }, lookup);
    await assert.rejects(
      () => createEndpoint(workspace.id, { ...base, url: "https://example.com/hook" }, lookup),
      /10 webhooks and Slack connections/,
    );

    // Old deliveries are removed after 30 days.
    await prisma.supportEventDelivery.updateMany({
      where: { id: rows[4].id },
      data: { createdAt: new Date(now.getTime() - 31 * 86_400_000) },
    });
    await cleanupDeliveries(now);
    assert.equal(await prisma.supportEventDelivery.count({ where: { id: rows[4].id } }), 0);
  } finally {
    setEventEnqueue(null);
    forgetEndpoints(workspace.id);
    await prisma.user.deleteMany({ where: { email: `events-owner-${stamp}@example.com` } });
    await prisma.website.deleteMany({ where: { id: { in: [website.id, other.id] } } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
  }
});
