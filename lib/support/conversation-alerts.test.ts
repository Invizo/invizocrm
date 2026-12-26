import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { systemDb } from "@/lib/db";
import type { sendMail } from "@/lib/mail/send";
import type { AlertJob } from "@/lib/support-bot/queue";
import { supportWorld } from "@/tests/support/support";

type Mail = Parameters<typeof sendMail>[0];

const base = {
  event: "new" as const,
  website: "Harbour Homes",
  from: "Lena Moreau",
  reference: "HH-1042",
  message: "Hi, is the flat on Mill Lane still free?",
  url: "https://app.test/support/inbox?ticket=t1",
  settingsUrl: "https://app.test/settings/notifications",
  viaAdmin: false,
};

test("alert email: a message that needed no translation is shown once", async () => {
  const { buildAlertEmail } = await import("@/lib/support/conversation-alerts");
  const email = buildAlertEmail(base);
  assert.equal(email.subject, "New chat in Harbour Homes: HH-1042 from Lena Moreau");
  assert.match(email.text, /Website: Harbour Homes\nVisitor: Lena Moreau\nConversation: HH-1042/);
  assert.match(email.text, /Message:\nHi, is the flat on Mill Lane still free\?/);
  assert.doesNotMatch(email.text, /Original/);
  assert.match(email.text, /Open the conversation: https:\/\/app\.test\/support\/inbox\?ticket=t1/);
  assert.match(email.text, /responsible for Harbour Homes/);
});

test("alert email: a translated message shows the team's language first, then the original", async () => {
  const { buildAlertEmail } = await import("@/lib/support/conversation-alerts");
  const email = buildAlertEmail({
    ...base,
    original: { text: "Hallo, ist die Wohnung noch frei?", language: "German", teamLanguage: "English" },
  });
  const english = email.text.indexOf("Message (English):");
  const german = email.text.indexOf("Original (German):");
  assert.ok(english > 0 && german > english);
  assert.match(email.html ?? "", /Original \(German\)/);
});

test("alert email: handover wording, administrators as the fallback", async () => {
  const { buildAlertEmail } = await import("@/lib/support/conversation-alerts");
  const handover = buildAlertEmail({ ...base, event: "handover", viaAdmin: true });
  assert.equal(handover.subject, "Needs a person: HH-1042 from Lena Moreau");
  assert.match(handover.text, /handed this conversation to your team/);
  assert.match(handover.text, /you are an administrator and nobody is responsible for Harbour Homes/);
});

test("alert email: the visitor's text is cut and can never add markup or a second subject line", async () => {
  const { buildAlertEmail, MAX_ALERT_MESSAGE } = await import("@/lib/support/conversation-alerts");
  const email = buildAlertEmail({
    ...base,
    from: "evil\r\nBcc: x@y.z",
    message: `<script>alert("x")</script>${"a".repeat(3000)}`,
  });
  assert.doesNotMatch(email.subject, /[\r\n]/);
  assert.doesNotMatch(email.html ?? "", /<script>/);
  assert.match(email.html ?? "", /&lt;script&gt;/);
  assert.match(email.text, /… \(cut\)/);
  assert.ok(email.text.length < MAX_ALERT_MESSAGE + 900);
});

test("alert queue: one job per conversation and event, delayed and retried", async () => {
  const { enqueueAlert, alertJobId, ALERT_DELAY_MS } = await import("@/lib/support-bot/queue");
  const added: Array<{ name: string; data: unknown; opts: { jobId?: string; delay?: number; attempts?: number } }> = [];
  const q = {
    add: async (name: string, data: unknown, opts: object) => void added.push({ name, data, opts }),
  } as unknown as Parameters<typeof enqueueAlert>[1];
  await enqueueAlert({ workspaceId: "o", websiteId: 1, ticketId: "t1", event: "handover" }, q);
  assert.equal(alertJobId({ ticketId: "t1", event: "handover" }), "alert-handover-t1");
  assert.deepEqual(
    [added[0].name, added[0].opts.jobId, added[0].opts.delay, added[0].opts.attempts],
    ["support.alert", "alert-handover-t1", ALERT_DELAY_MS, 5],
  );
  assert.deepEqual(added[0].data, { workspaceId: "o", websiteId: 1, ticketId: "t1", event: "handover" });
});

test("alert queue: a queue that is down or slow never fails the caller", async () => {
  const { queueConversationAlert } = await import("@/lib/support/conversation-alert-queue");
  const tenant = { workspaceId: "o", websiteId: 1 };
  const original = console.error;
  console.error = () => undefined;
  try {
    assert.equal(
      await queueConversationAlert(tenant, "t1", "new", {
        enqueueAlert: async () => {
          throw new Error("redis down");
        },
      }),
      false,
    );
    assert.equal(await queueConversationAlert(tenant, "t1", "new", { enqueueAlert: () => new Promise(() => undefined) }), false);
    assert.equal(await queueConversationAlert(tenant, "t1", "new", { enqueueAlert: async () => undefined }), true);
  } finally {
    console.error = original;
  }
});

test("bot Test tab: its route starts no conversation, hands nothing over and queues no alert", () => {
  for (const file of ["app/api/support/bot/test/route.ts", "lib/support-bot/answer.ts"]) {
    const source = readFileSync(file, "utf8");
    for (const name of ["createTicket", "requestPerson", "sendChatMessage", "queueConversationAlert", "conversation-alert"])
      assert.ok(!source.includes(name), `${file} must not use ${name}`);
  }
});

const turnOff = (workspaceId: string, userId: string, notifyByEmail = false) =>
  systemDb().supportAgentProfile.upsert({
    where: { workspaceId_userId: { workspaceId, userId } },
    create: { workspaceId, userId, notifyByEmail },
    update: { notifyByEmail },
  });

test("alert recipients: the responsible people, administrators as the fallback, and each person's own switch", async () => {
  const { alertRecipients } = await import("@/lib/support/conversation-alerts");
  const w = await supportWorld();
  try {
    const admin = await w.member("admin", "admin");
    const emails = async () => (await alertRecipients(w.tenant)).map((r) => r.email).sort();
    assert.deepEqual(await emails(), [await w.emailOf(admin)], "nobody is responsible: the administrator");
    assert.equal((await alertRecipients(w.tenant))[0].viaAdmin, true);

    const sara = await w.member("sara", "manager");
    const tom = await w.member("tom", "agent");
    await w.responsible([sara, tom]);
    await turnOff(w.workspaceId, tom);
    assert.deepEqual(
      await emails(),
      [await w.emailOf(sara)],
      "the administrator is left out once someone is responsible, and Tom turned the email off",
    );
    await turnOff(w.workspaceId, sara);
    assert.deepEqual(await emails(), [], "everyone responsible has it off: nobody, and not the administrator in their place");
    await turnOff(w.workspaceId, sara, true);
    assert.deepEqual(await emails(), [await w.emailOf(sara)]);
  } finally {
    await w.cleanup();
  }
});

test("alert send: one email per person, never twice; a failure is retried for that person only", async () => {
  const { sendConversationAlert } = await import("@/lib/support/conversation-alerts");
  const { createTicket, appendMessage } = await import("@/lib/support/tickets");
  const db = systemDb();
  const w = await supportWorld();
  try {
    await w.member("admin", "admin");
    const sara = await w.member("sara", "manager");
    const tom = await w.member("tom", "agent");
    const [saraMail, tomMail] = [await w.emailOf(sara), await w.emailOf(tom)];
    await w.responsible([sara, tom]);
    const ticket = await createTicket(w.tenant, {
      subject: "Flat",
      channel: "CHAT",
      requesterName: "Lena Moreau",
      visitorKey: "guest:lena",
      firstMessage: { authorType: "VISITOR", body: "Hallo, ist die Wohnung noch frei?" },
    });
    const first = await db.supportMessage.findFirstOrThrow({ where: { ticketId: ticket.id } });
    await db.supportMessage.updateMany({
      where: { id: first.id },
      data: { translation: { status: "done", from: "de", to: "en", text: "Hello, is the flat still free?" } },
    });

    const sent: Mail[] = [];
    const send = async (message: Mail) => void sent.push(message);
    assert.deepEqual(await sendConversationAlert(w.tenant, ticket.id, "new", { send }), { sent: 2, already: 0 });
    assert.deepEqual(sent.map((m) => m.to).sort(), [saraMail, tomMail].sort());
    assert.match(sent[0].subject, /^New chat in Harbour Homes: \S+ from Lena Moreau$/);
    assert.match(
      sent[0].text,
      /Message \(English\):\nHello, is the flat still free\?[\s\S]*Original \(German\):\nHallo, ist die Wohnung noch frei\?/,
    );
    assert.match(sent[0].text, new RegExp(`/support/inbox\\?ticket=${ticket.id}`));

    // A second run, as after a retry or a repeated event, emails nobody.
    assert.deepEqual(await sendConversationAlert(w.tenant, ticket.id, "new", { send }), { sent: 0, already: 2 });
    assert.equal(sent.length, 2);

    // Handover is its own event and quotes the visitor's latest words. Tom's send fails: Sara is still emailed.
    await appendMessage(w.tenant, ticket.id, { authorType: "VISITOR", body: "A person, please." });
    sent.length = 0;
    const flaky = async (message: Mail) => {
      if (message.to === tomMail) throw new Error("mail server said no");
      return send(message);
    };
    await assert.rejects(() => sendConversationAlert(w.tenant, ticket.id, "handover", { send: flaky }), /mail server said no/);
    assert.deepEqual(
      sent.map((m) => m.to),
      [saraMail],
    );
    assert.match(sent[0].subject, /^Needs a person: /);
    assert.match(sent[0].text, /Message:\nA person, please\./);
    assert.deepEqual(await sendConversationAlert(w.tenant, ticket.id, "handover", { send }), { sent: 1, already: 1 });
    assert.deepEqual(
      sent.map((m) => m.to),
      [saraMail, tomMail],
      "the retry reaches Tom only",
    );
  } finally {
    await w.cleanup();
  }
});

test("alert send: skips spam and a missing conversation", async () => {
  const { sendConversationAlert } = await import("@/lib/support/conversation-alerts");
  const w = await supportWorld();
  try {
    await w.member("admin", "admin");
    const send = async () => assert.fail("nothing is sent");
    const chat = await w.ticket();
    await systemDb().supportTicket.update({ where: { id: chat }, data: { isSpam: true } });
    assert.deepEqual(await sendConversationAlert(w.tenant, chat, "new", { send }), { skipped: "spam" });
    assert.deepEqual(await sendConversationAlert(w.tenant, "nope", "new", { send }), { skipped: "missing" });
  } finally {
    await w.cleanup();
  }
});

test("alert call sites: the first chat message and both handover paths queue once; the rest queue nothing", async () => {
  const chat = await import("@/lib/support/chat");
  const { createLimiter } = await import("@/lib/support/rate-limit");
  const { chatAvailability } = await import("@/lib/support/presence");
  const w = await supportWorld();
  const jobs: AlertJob[] = [];
  const alerts = { enqueueAlert: async (job: AlertJob) => void jobs.push(job) };
  const limiter = createLimiter({ limit: 100, windowMs: 1000 });
  const visitorKey = "guest:lena";
  const events = () => jobs.map((j) => `${j.event}:${j.ticketId}`);
  try {
    const first = await chat.sendChatMessage(
      w.tenant,
      visitorKey,
      { message: "Hello there" },
      { limiter, alerts, skipBot: true },
    );
    assert.deepEqual(events(), [`new:${first.ticketId}`]);
    await chat.sendChatMessage(
      w.tenant,
      visitorKey,
      { message: "Anyone?", ticketId: first.ticketId },
      { limiter, alerts, skipBot: true },
    );
    assert.equal(jobs.length, 1, "a later message does not queue the alert again");

    await chat.requestPerson(w.tenant, visitorKey, first.ticketId, { email: "lena@example.com", alerts });
    assert.deepEqual(events().slice(1), [`handover:${first.ticketId}`], "nobody online");

    const second = await chat.sendChatMessage(
      w.tenant,
      visitorKey,
      { message: "Another one" },
      { limiter, alerts, skipBot: true },
    );
    await w.online(await w.member("sara", "agent"));
    if ((await chatAvailability(w.tenant)).online) {
      await chat.requestPerson(w.tenant, visitorKey, second.ticketId, { alerts });
      assert.deepEqual(events().slice(-1), [`handover:${second.ticketId}`]);
    }

    // A queue that throws does not fail the visitor's message.
    const original = console.error;
    console.error = () => undefined;
    try {
      const third = await chat.sendChatMessage(
        w.tenant,
        visitorKey,
        { message: "Third" },
        {
          limiter,
          skipBot: true,
          alerts: {
            enqueueAlert: async () => {
              throw new Error("redis down");
            },
          },
        },
      );
      assert.ok(third.ticketId);
    } finally {
      console.error = original;
    }
  } finally {
    await w.cleanup();
  }
});
