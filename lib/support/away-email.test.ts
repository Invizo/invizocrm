import { after, test } from "node:test";
import assert from "node:assert/strict";
import type { Mail } from "@/lib/mail/send";
import { closeDb, workspaceDb } from "@/lib/db";
import { closeQueue, JOB_ATTEMPTS } from "@/lib/queue/jobs";
import { AWAY_WAIT_MS, emailWhenAway, sendAwayEmail } from "@/lib/support/away-email";
import { authenticatePublic, openSession, publicIdentify, publicPoll, publicSend } from "@/lib/support/public-chat";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { appendMessage } from "@/lib/support/tickets";
import { ensureWidget, saveWidget } from "@/lib/support/widget";
import { makeWebsite } from "@/tests/support/support";
import { makeWorkspace, removeWorkspaces } from "@/tests/support/people";

const origin = "https://homes.example.com";
const made: string[] = [];
after(async () => {
  await removeWorkspaces(...made);
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

/** A visitor who wrote one message, and the parts a test needs to answer them and to run the queued email. */
async function visitorWrote(email: string | null) {
  const workspaceId = await makeWorkspace("Away");
  made.push(workspaceId);
  const tenant = await makeWebsite(workspaceId, "Harbour Homes");
  const { key } = await ensureWidget(tenant);
  await saveWidget(tenant, {
    allowedDomains: ["homes.example.com"],
    prechatFields: [],
    autoMessages: {},
    quickReplies: [],
    autoCloseDays: null,
    botFirst: false,
  });
  const visitor = await authenticatePublic(key, (await openSession(key, { origin })).token);
  const { ticketId } = await publicSend(visitor, { message: "Is 14 Harbour Street still free?" });
  if (email) await publicIdentify(visitor, email);
  const jobs: { data: Parameters<typeof sendAwayEmail>[0]; delay?: number }[] = [];
  const mails: Mail[] = [];
  const deps = {
    enqueue: (async (_name: string, data: unknown, options?: { delay?: number }) => {
      jobs.push({ data: data as Parameters<typeof sendAwayEmail>[0], delay: options?.delay });
    }) as never,
    send: async (mail: Mail) => void mails.push(mail),
  };
  return {
    key,
    ticketId,
    jobs,
    mails,
    deps,
    visitor,
    reply: async (body: string) => {
      const message = await appendMessage(tenant, ticketId, { authorType: "AGENT", body });
      return emailWhenAway(tenant, ticketId, message.createdAt, deps);
    },
    state: async () =>
      (await workspaceDb(workspaceId).supportTicket.findUniqueOrThrow({ where: { id: ticketId } })).awayEmailState,
  };
}

test("three replies to a visitor who left send one email with a link to that conversation", async () => {
  const chat = await visitorWrote("mina@example.com");
  assert.equal(await chat.reply("Yes, it is **still free**."), true);
  assert.equal(await chat.reply("Shall I plan a viewing?"), false);
  assert.equal(await chat.reply("Saturday works for the owner."), false);
  assert.equal(await chat.state(), "WAITING");
  assert.equal(chat.jobs.length, 1);
  assert.equal(chat.jobs[0].delay, AWAY_WAIT_MS);

  assert.deepEqual(await sendAwayEmail(chat.jobs[0].data, 1, chat.deps), { sent: true });
  assert.equal(chat.mails.length, 1);
  const [mail] = chat.mails;
  assert.equal(mail.to, "mina@example.com");
  assert.equal(mail.subject, "Harbour Homes replied to you");
  for (const words of ["still free", "Shall I plan a viewing?", "Saturday works for the owner.", "not read"]) {
    assert.ok(mail.text.includes(words), words);
  }
  assert.equal(await chat.state(), "SENT");

  const link = new RegExp(`/widget/continue/${chat.key}#(\\S+)`).exec(mail.text);
  assert.ok(link, "the email links to the chat");
  const session = await openSession(chat.key, { origin: null, continueToken: link[1] });
  const back = await authenticatePublic(chat.key, session.token);
  const poll = await publicPoll(back, chat.ticketId, null);
  assert.ok(poll.messages.some((message) => message.body.includes("Saturday works")));

  assert.equal(await sendAwayEmail(chat.jobs[0].data, 1, chat.deps).then((r) => r.sent), false, "a repeated job sends nothing");
  assert.equal(chat.mails.length, 1);
});

test("nothing is sent to a visitor who came back, and a later absence gets its own email", async () => {
  const chat = await visitorWrote("omar@example.com");
  await chat.reply("Yes.");
  await workspaceDb(chat.jobs[0].data.workspaceId).supportTyping.deleteMany({ where: { ticketId: chat.ticketId } });
  await publicPoll(chat.visitor, chat.ticketId, null);
  assert.equal(await chat.state(), null);
  assert.deepEqual(await sendAwayEmail(chat.jobs[0].data, 1, chat.deps), { sent: false });
  assert.equal(chat.mails.length, 0);
  assert.equal(await chat.reply("The owner said Saturday."), true);
  assert.equal(chat.jobs.length, 2);
});

test("without an email address no email is planned", async () => {
  const chat = await visitorWrote(null);
  assert.equal(await chat.reply("Yes."), false);
  assert.equal(chat.jobs.length, 0);
  assert.equal(await chat.state(), null);
});

test("an email that cannot be sent is tried again and then shown as failed", async () => {
  const chat = await visitorWrote("lena@example.com");
  await chat.reply("Yes.");
  const down = { send: () => Promise.reject(new Error("mail server is down")) };
  await assert.rejects(sendAwayEmail(chat.jobs[0].data, 1, down));
  assert.equal(await chat.state(), "WAITING");
  await assert.rejects(sendAwayEmail(chat.jobs[0].data, JOB_ATTEMPTS, down));
  assert.equal(await chat.state(), "FAILED");
});
