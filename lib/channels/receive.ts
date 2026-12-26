import type { ChannelNumber } from "@prisma/client";
import { clockAt } from "@/lib/assistant/tools";
import { lineKey } from "@/lib/channels/access";
import { openNotice } from "@/lib/channels/notices";
import { homeLine, phoneText } from "@/lib/channels/phone-text";
import { markUndeliverable, wordsOf } from "@/lib/channels/send";
import { peopleWith, startContact, stopContact } from "@/lib/channels/stop";
import type { ChannelEvent, Media } from "@/lib/channels/types";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { queueMessage } from "@/lib/outbox/queue";
import { propertyCards } from "@/lib/properties/cards";
import { publicFetch } from "@/lib/security/outside";
import { runBotTurn, type BotTurnDeps } from "@/lib/support-bot/runtime";
import { botMeta } from "@/lib/support-bot/runtime";
import { extrasOf } from "@/lib/support-bot/wording";
import { keepImage, MAX_ATTACHMENT_BYTES, type StoredFile } from "@/lib/support/attachments";
import { giveToPerson, requestPerson } from "@/lib/support/chat";
import { queueConversationAlert } from "@/lib/support/conversation-alert-queue";
import { publishTicketChange } from "@/lib/support/live";
import type { Tenant } from "@/lib/support/tenant";
import { appendMessage, createTicket } from "@/lib/support/tickets";

/** Works through what came in: messages, their edits, and what became of the ones we sent. */

const MOST_TRIES = 6;
const PAUSE_MS = 3 * 60_000;
/** A client who writes again soon means the same matter. Later it is a new conversation. */
const SAME_MATTER_MS = 7 * 86_400_000;
const MOST_PICTURES = 5;
/** A text message is paid for by its length, so a list of homes stays short. */
const MOST_HOMES = 3;

export type ReceiveDeps = { bot?: BotTurnDeps; fetch?: typeof fetch };
type Message = Extract<ChannelEvent, { kind: "message" }>;

/** The message this notice is about is not stored yet; it is looked at again later. */
class TooEarly extends Error {}

export async function workThroughNotices(workspaceId: string, deps: ReceiveDeps = {}): Promise<number> {
  const db = workspaceDb(workspaceId);
  const open = await db.channelNotice.findMany({
    where: { doneAt: null, attempts: { lt: MOST_TRIES } },
    orderBy: { receivedAt: "asc" },
    take: 500,
  });
  let done = 0;
  for (const notice of open) {
    if (notice.attempts && Date.now() - notice.receivedAt.getTime() < notice.attempts * PAUSE_MS) continue;
    // Counting the attempt is also the claim: a second worker finds another number and leaves the notice alone.
    const { count } = await db.channelNotice.updateMany({
      where: { id: notice.id, attempts: notice.attempts, doneAt: null },
      data: { attempts: { increment: 1 } },
    });
    if (!count || !notice.payload) continue;
    try {
      await takeEvent(workspaceId, openNotice(notice.payload), deps);
      await db.channelNotice.update({ where: { id: notice.id }, data: { doneAt: new Date(), payload: null, error: null } });
      done += 1;
    } catch (error) {
      const last = notice.attempts + 1 >= MOST_TRIES;
      if (!(error instanceof TooEarly)) console.error("[channels] a notice failed", error instanceof Error ? error.message : "");
      await db.channelNotice.update({
        where: { id: notice.id },
        data: {
          error: error instanceof Error ? (error.message || error.name).slice(0, 300) : "unknown",
          ...(last && error instanceof TooEarly ? { doneAt: new Date(), payload: null } : {}),
        },
      });
    }
  }
  return done;
}

export async function takeEvent(workspaceId: string, event: ChannelEvent, deps: ReceiveDeps = {}): Promise<void> {
  if (event.kind === "message") await takeMessage(workspaceId, event, deps);
  else if (event.kind === "changed") await takeChange(workspaceId, event);
  else if (event.kind === "state") await takeState(workspaceId, event);
}

/** What the CRM cannot show is named, so nobody waits for an answer to something nobody saw. */
const KIND_WORDS: Record<string, string> = {
  ...{ audio: "voice message", voice: "voice message", video: "video", document: "file", sticker: "sticker" },
  ...{ location: "location", contacts: "contact card", image: "picture" },
};
const missing = (type: string) =>
  `[The client sent a ${KIND_WORDS[type] ?? "message of a kind this inbox cannot show"}. Ask them to describe it.]`;

async function keepPictures(
  tenant: Tenant,
  media: Media[],
  fetcher: typeof fetch,
): Promise<{ files: StoredFile[]; lost: number }> {
  const files: StoredFile[] = [];
  let lost = 0;
  for (const [index, item] of media.entries()) {
    if (!item.url || !item.contentType?.startsWith("image/") || index >= MOST_PICTURES) {
      lost += 1;
      continue;
    }
    const answer = await fetcher(item.url, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!answer?.ok || Number(answer.headers.get("content-length") ?? 0) > MAX_ATTACHMENT_BYTES) {
      lost += 1;
      continue;
    }
    const kept = await keepImage(tenant, {
      name: `picture-${index + 1}`,
      bytes: new Uint8Array(await answer.arrayBuffer()),
    });
    if ("kept" in kept) files.push(kept.kept);
    else lost += 1;
  }
  return { files, lost };
}

/** Exactly one person with this number is linked. Two are left for the agent to choose from. */
async function personOf(workspaceId: string, phone: string) {
  const { contacts, leads } = await workspaceTx(workspaceId, (db) => peopleWith(db, phone));
  if (contacts.length === 1) return { contactId: contacts[0].id, name: contacts[0].name };
  if (contacts.length > 1) return null;
  const lead = leads.find((entry) => !entry.contactId) ?? null;
  return lead && { leadId: lead.id, name: lead.name };
}

async function takeMessage(workspaceId: string, event: Message, deps: ReceiveDeps): Promise<void> {
  const db = workspaceDb(workspaceId);
  const number = await db.channelNumber.findFirst({ where: { channel: event.channel, number: event.to } });
  const address = event.from ?? event.fromUserId;
  // A number that was disconnected here, or a message that names nobody.
  if (!number || !address) return;
  const tenant: Tenant = { workspaceId, websiteId: number.websiteId };
  const visitorKey = lineKey(number.id, address);
  const outsideId = event.outsideId ?? event.providerId;

  let known = await db.supportMessage.findFirst({ where: { outsideId }, select: { id: true, ticketId: true, createdAt: true } });
  let fresh = false;
  let spam = false;
  if (!known) {
    const { files, lost } = await keepPictures(tenant, event.media, deps.fetch ?? publicFetch);
    const words = [
      event.text ?? (files.length ? "" : missing(event.type)),
      event.text !== null && lost ? missing(event.type) : "",
    ];
    const body = words.filter(Boolean).join("\n");
    const attachments = files.length ? { files } : undefined;
    const late = Date.now() - event.at.getTime() > 60_000 ? { at: event.at } : {};
    const last = await db.supportTicket.findFirst({
      where: { websiteId: tenant.websiteId, visitorKey },
      orderBy: { lastActivityAt: "desc" },
    });
    const same = last && !(last.status === "SOLVED" && (last.solvedAt?.getTime() ?? 0) < event.at.getTime() - SAME_MATTER_MS);
    if (last && same) {
      spam = last.isSpam;
      fresh = last.status === "SOLVED";
      const message = await appendMessage(tenant, last.id, { authorType: "VISITOR", body, attachments, outsideId, ...late });
      known = { id: message.id, ticketId: last.id, createdAt: message.createdAt };
    } else {
      const person = event.from ? await personOf(workspaceId, event.from) : null;
      const ticket = await createTicket(tenant, {
        subject: (event.text ?? body).replace(/\s+/g, " ").slice(0, 80) || "Picture",
        channel: event.channel,
        channelNumberId: number.id,
        visitorKey,
        requesterPhone: event.from,
        requesterName: person?.name ?? null,
        contactId: person && "contactId" in person ? person.contactId : null,
        leadId: person && "leadId" in person ? person.leadId : null,
        firstMessage: { authorType: "VISITOR", body, attachments, outsideId },
        ...late,
      });
      const message = await db.supportMessage.findFirstOrThrow({ where: { outsideId }, select: { id: true, createdAt: true } });
      known = { id: message.id, ticketId: ticket.id, createdAt: message.createdAt };
      fresh = true;
    }
  }
  if (event.keyword) await takeKeyword(tenant, number, event, address, known.ticketId);
  // Nobody has to answer a bare STOP, START or HELP, and nothing automatic is written to spam.
  if (event.keyword || spam) return;
  if (fresh) await queueConversationAlert(tenant, known.ticketId, "new");
  await answer(tenant, number, event, visitorKey, known, fresh, deps);
}

async function takeKeyword(tenant: Tenant, number: ChannelNumber, event: Message, address: string, ticketId: string) {
  const { workspaceId } = tenant;
  const name = event.channel === "SMS" ? "text message" : "WhatsApp message";
  if (event.keyword === "START") return startContact(workspaceId, event.channel, address, `Wrote START in a ${name}`);
  if (event.keyword !== "STOP") return;
  await stopContact(workspaceId, event.channel, address, `Wrote STOP in a ${name}`);
  // The phone company answers a STOP by text message itself. On WhatsApp the one confirmation is ours.
  if (event.channel === "SMS") return;
  const text = "You will get no more messages from us here. Write START if you change your mind.";
  const message = await appendMessage(tenant, ticketId, { authorType: "SYSTEM", body: text, attachments: { auto: true } });
  await queueMessage(workspaceDb(workspaceId), workspaceId, {
    ...{ channel: event.channel, purpose: "stop", to: address, content: { kind: "text", text }, channelNumberId: number.id },
    ...{ by: { id: null, name: "InvizoCRM" }, personal: false, ticketId, supportMessageId: message.id },
    key: `stop:${event.outsideId ?? event.providerId}`,
  });
}

/** The chatbot answers when it is switched on for this number. Otherwise, and when it cannot, a person does. */
async function answer(
  tenant: Tenant,
  number: ChannelNumber,
  event: Message,
  visitorKey: string,
  message: { id: string; ticketId: string; createdAt: Date },
  fresh: boolean,
  deps: ReceiveDeps,
): Promise<void> {
  const db = workspaceDb(tenant.workspaceId);
  const { ticketId } = message;
  const since = { ticketId, createdAt: { gt: message.createdAt }, authorType: { not: "NOTE" as const } };
  // A second try after a crash: somebody or something has already answered.
  const answered = await db.supportMessage.findFirst({ where: since, select: { id: true } });
  if (answered) return sendAutomatic(tenant, number, event, ticketId, message.createdAt);
  const ticket = await db.supportTicket.findUniqueOrThrow({ where: { id: ticketId }, select: { tags: true, assigneeId: true } });
  const bot =
    number.botEnabled && !ticket.assigneeId
      ? event.text === null
        ? ({ kind: "fallback" } as const)
        : await runBotTurn(tenant, { visitorKey, ticketId, question: event.text, tags: ticket.tags }, deps.bot).catch((error) => {
            console.error("[support-bot] turn failed", error instanceof Error ? error.message : error);
            return { kind: "fallback" as const };
          })
      : null;
  if (bot === null) {
    if (fresh && !ticket.assigneeId) await giveToPerson(tenant, ticketId);
    return;
  }
  const say = (body: string) => appendMessage(tenant, ticketId, { authorType: "SYSTEM", body, attachments: { auto: true } });
  if (bot.kind === "unsure") await say(bot.text);
  if (bot.kind === "handoff" || bot.kind === "fallback") {
    const handoff = await requestPerson(tenant, visitorKey, ticketId, {});
    await say([bot.kind === "handoff" ? bot.text : "", handoff.message].filter(Boolean).join(" "));
    // The visitor is the one waiting, whatever was said automatically.
    await db.supportTicket.update({ where: { id: ticketId }, data: { lastMessageAuthor: "VISITOR" } });
  }
  await sendAutomatic(tenant, number, event, ticketId, message.createdAt);
}

/** Puts what was answered automatically since a moment into the outbox. Each message once, also on a second try. */
async function sendAutomatic(tenant: Tenant, number: ChannelNumber, event: Message, ticketId: string, since: Date) {
  const { workspaceId } = tenant;
  const db = workspaceDb(workspaceId);
  const messages = await db.supportMessage.findMany({
    where: { ticketId, authorType: "SYSTEM", createdAt: { gt: since } },
    orderBy: { createdAt: "asc" },
  });
  const cards = await propertyCards(
    db,
    messages.flatMap((message) => message.propertyIds),
  );
  for (const message of messages) {
    const homes = message.propertyIds.flatMap((id) => cards.get(id) ?? []).slice(0, event.channel === "SMS" ? MOST_HOMES : 5);
    const { times } = extrasOf(message.attachments);
    const text = [
      phoneText(message.body),
      ...homes.map((card) => homeLine(card)),
      ...(times ? times.times.map((time) => `• ${clockAt(time, times.timeZone)}`) : []),
      botMeta(message.attachments)?.confirm ? "Reply yes or no." : "",
    ];
    await queueMessage(db, workspaceId, {
      ...{ channel: event.channel, purpose: "bot", to: event.from ?? event.fromUserId!, channelNumberId: number.id },
      content: { kind: "text", text: text.filter(Boolean).join("\n") },
      ...{ by: { id: null, name: "Chatbot" }, ticketId, supportMessageId: message.id, key: `reply:${message.id}` },
    });
  }
}

/** WhatsApp lets people edit and withdraw. The inbox shows the latest words and says so. */
async function takeChange(workspaceId: string, event: Extract<ChannelEvent, { kind: "changed" }>): Promise<void> {
  const db = workspaceDb(workspaceId);
  const message = await db.supportMessage.findFirst({ where: { outsideId: event.outsideId, authorType: "VISITOR" } });
  if (!message) throw new TooEarly("The message is not here yet.");
  const attachments = event.text === null ? {} : ((message.attachments as object | null) ?? {});
  await db.supportMessage.update({
    where: { id: message.id },
    data: {
      body: event.text ?? "[The client withdrew this message.]",
      attachments: { ...attachments, changed: event.text === null ? "withdrawn" : "edited" },
    },
  });
  publishTicketChange(workspaceId, message.ticketId);
}

const BEFORE = {
  sent: ["SENDING", "UNKNOWN"],
  delivered: ["SENDING", "UNKNOWN", "SENT", "FAILED"],
  read: ["SENDING", "UNKNOWN", "SENT", "FAILED", "DELIVERED"],
  failed: ["SENDING", "UNKNOWN", "SENT"],
} as const;

async function takeState(workspaceId: string, event: Extract<ChannelEvent, { kind: "state" }>): Promise<void> {
  if (event.state === "queued") return;
  const db = workspaceDb(workspaceId);
  const row = await db.outboxMessage.findFirst({ where: { providerId: event.providerId, channel: event.channel } });
  if (!row) throw new TooEarly("The message is not here yet.");
  const { state, problem, at } = event;
  const { count } = await db.outboxMessage.updateMany({
    where: { id: row.id, status: { in: [...BEFORE[state]] } },
    data: {
      sent: { status: "SENT" as const, sentAt: row.sentAt ?? at },
      delivered: { status: "DELIVERED" as const, deliveredAt: at, errorCode: null, error: null },
      read: { status: "READ" as const, readAt: at, deliveredAt: row.deliveredAt ?? at, errorCode: null, error: null },
      failed: {
        status: "FAILED" as const,
        errorCode: problem?.kind ?? "refused",
        error: problem ? wordsOf(problem).slice(0, 300) : "The message was not delivered.",
      },
    }[state],
  });
  if (count && state === "failed" && problem?.kind === "number")
    await markUndeliverable(workspaceId, event.channel, row.toAddress);
  if (count && state === "failed" && problem?.kind === "stopped")
    await stopContact(workspaceId, event.channel, row.toAddress, "Stopped messages at the phone company");
  if (count && row.ticketId) publishTicketChange(workspaceId, row.ticketId);
}
