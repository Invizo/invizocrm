import assert from "node:assert/strict";
import { after, test } from "node:test";
import { CHANNEL_SECRET } from "@/lib/channels/access";
import { takeChannelNotice } from "@/lib/channels/notices";
import { workThroughNotices } from "@/lib/channels/receive";
import { closeDb, systemDb } from "@/lib/db";
import { closeQueue } from "@/lib/queue/jobs";
import { encrypt } from "@/lib/security/encrypt";
import { closeRateLimit } from "@/lib/security/rate-limit";
import { makeWorkspace, stamp } from "@/tests/support/people";
import { makeWebsite } from "@/tests/support/support";
import { fakeTelnyx, incomingSms, incomingWhatsapp } from "@/tests/support/telnyx";

const db = systemDb();
const made: string[] = [];
const CLIENT = "+491713920042";

async function line() {
  const workspaceId = await makeWorkspace("Channels");
  made.push(workspaceId);
  const { websiteId } = await makeWebsite(workspaceId);
  const telnyx = fakeTelnyx();
  const token = stamp();
  await db.channelAccount.create({
    data: {
      ...{ workspaceId, apiKey: encrypt("KEY-test", CHANNEL_SECRET), keyHint: "test" },
      ...{ publicKey: telnyx.publicKey, hookToken: token, profileId: "profile-1", countries: ["US", "DE"] },
    },
  });
  for (const channel of ["SMS", "WHATSAPP"] as const)
    await db.channelNumber.create({ data: { workspaceId, websiteId, channel, number: "+14155550150", state: "ready" } });
  const arrive = async (event: unknown) => {
    const { body, headers } = telnyx.webhook(event);
    return takeChannelNotice(token, body, new Headers(headers));
  };
  return { workspaceId, telnyx, token, arrive };
}

after(async () => {
  await db.workspace.deleteMany({ where: { id: { in: made } } });
  await closeQueue();
  await closeRateLimit();
  await closeDb();
});

test("a forged notice and one signed for another workspace are refused", async () => {
  const [mine, other] = [await line(), await line()];
  const { body, headers } = other.telnyx.webhook(incomingSms("Hello"));
  assert.equal(await takeChannelNotice(mine.token, body, new Headers(headers)), false);
  assert.equal(await takeChannelNotice(other.token, body.replace("Hello", "Hacked"), new Headers(headers)), false);
  assert.equal(await takeChannelNotice(other.token, body, new Headers()), false);
  assert.equal(await db.channelNotice.count({ where: { workspaceId: { in: [mine.workspaceId, other.workspaceId] } } }), 0);
});

test("the same message twice is one message in one conversation", async () => {
  const { workspaceId, arrive } = await line();
  const event = incomingWhatsapp({ type: "text", text: { body: "Is the flat still free?" } });
  assert.equal(await arrive(event), true);
  assert.equal(await arrive(event), true);
  // The same message under another notice, as it comes when missed notices are fetched again.
  assert.equal(await arrive({ ...event, id: stamp() }), true);
  await workThroughNotices(workspaceId);
  await workThroughNotices(workspaceId);
  const tickets = await db.supportTicket.findMany({ where: { workspaceId }, include: { messages: true } });
  assert.equal(tickets.length, 1);
  assert.equal(tickets[0].channel, "WHATSAPP");
  assert.equal(tickets[0].messages.filter((message) => message.authorType === "VISITOR").length, 1);
});

test("STOP ends consent for this channel only and is confirmed once", async () => {
  const { workspaceId, arrive } = await line();
  const contact = await db.contact.create({ data: { workspaceId, name: "Mara Lind", phones: [CLIENT] } });
  const event = incomingWhatsapp({ type: "text", text: { body: "STOP" } });
  await arrive(event);
  await arrive({ ...event, id: stamp() });
  await workThroughNotices(workspaceId);
  const blocked = await db.blockedAddress.findMany({ where: { workspaceId, value: CLIENT } });
  assert.deepEqual(
    blocked.map((entry) => entry.channel),
    ["WHATSAPP"],
  );
  assert.equal(await db.outboxMessage.count({ where: { workspaceId, purpose: "stop" } }), 1);
  assert.equal(await db.consent.count({ where: { recordId: contact.id, channel: "WHATSAPP", allowed: false } }), 1);
});
