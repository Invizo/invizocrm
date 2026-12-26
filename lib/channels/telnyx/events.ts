/**
 * Turns a Telnyx webhook into what the inbox understands. The two channels differ: an SMS has `to` as a list and the
 * words in `text`, a WhatsApp message has `to` as a string and the words in `body.text.body`.
 */
import { z } from "zod";
import { problemFrom } from "@/lib/channels/telnyx/problems";
import type { Channel, ChannelEvent, DeliveryState, Media } from "@/lib/channels/types";

const text = z.string().nullish();
const file = z.looseObject({ url: text, id: text, mime_type: text, content_type: text, caption: text });
const errors = z.array(z.looseObject({ code: z.union([z.string(), z.number()]).nullish(), title: text, detail: text })).nullish();
const envelope = z.looseObject({
  id: z.string().min(1),
  event_type: z.string(),
  occurred_at: text,
  payload: z.looseObject({}),
});
const party = z.looseObject({ phone_number: text, status: text });
const payloadShape = z.looseObject({
  id: z.string().min(1),
  type: text,
  messaging_profile_id: text,
  from: party.nullish(),
  to: z.union([z.string(), z.array(party)]).nullish(),
  text,
  media: z.array(file).nullish(),
  received_at: text,
  autoresponse_type: text,
  errors,
});
const whatsappBody = z.looseObject({
  from_user_id: text,
  foreign_id: text,
  timestamp: z.union([z.string(), z.number()]).nullish(),
  type: text,
  text: z.looseObject({ body: text }).nullish(),
  edit: z.looseObject({ original_message_id: z.string(), message: z.looseObject({}).nullish() }).nullish(),
  revoke: z.looseObject({ original_message_id: z.string() }).nullish(),
});

const STATES: Record<string, DeliveryState> = {
  queued: "queued",
  sending: "queued",
  sent: "sent",
  // The phone company gave no answer. Shown as sent, because nobody knows more.
  delivery_unconfirmed: "sent",
  delivered: "delivered",
  read: "read",
  sending_failed: "failed",
  delivery_failed: "failed",
  expired: "failed",
  undeliverable: "failed",
  failed: "failed",
};
const FILES = ["image", "video", "audio", "voice", "document", "sticker"] as const;

const date = (value: string | null | undefined, fallback: Date) => {
  const read = value ? new Date(value) : fallback;
  return Number.isNaN(read.getTime()) ? fallback : read;
};
const media = (value: z.infer<typeof file>): Media => ({
  url: value.url || null,
  id: value.id || null,
  contentType: value.mime_type || value.content_type || null,
});
const keywordOf = (named: string | null | undefined, words: string | null) => {
  const word = (named || words || "").trim().toUpperCase();
  return word === "STOP" || word === "START" || (word === "HELP" && named) ? (word as "STOP" | "START" | "HELP") : null;
};

/** The messaging profile an event belongs to. An account can hold other systems too, and their messages are not ours. */
export function profileOf(event: unknown): string | null {
  const read = z.looseObject({ payload: z.looseObject({ messaging_profile_id: text }) }).safeParse(event);
  return read.success ? (read.data.payload.messaging_profile_id ?? null) : null;
}

/** `event` is what stands in `data` of the webhook. Null means it is not a Telnyx event at all. */
export function readEvent(event: unknown, now = new Date()): ChannelEvent | null {
  const outer = envelope.safeParse(event);
  if (!outer.success) return null;
  const { id: eventId, event_type: type } = outer.data;
  const at = date(outer.data.occurred_at, now);
  const inner = payloadShape.safeParse(outer.data.payload);
  if (!inner.success) return { eventId, at, kind: "ignored", type };
  const p = inner.data;
  const channel: Channel = p.type === "WHATSAPP" ? "WHATSAPP" : "SMS";

  if (type === "message.received") {
    const received = date(p.received_at, at);
    const base = {
      eventId,
      kind: "message" as const,
      channel,
      providerId: p.id,
      from: p.from?.phone_number || null,
      to: (typeof p.to === "string" ? p.to : p.to?.[0]?.phone_number) ?? "",
    };
    if (channel === "SMS") {
      const words = p.text || null;
      return {
        ...base,
        at: received,
        outsideId: null,
        fromUserId: null,
        text: words,
        type: p.media?.length ? "media" : "text",
        media: (p.media ?? []).map(media),
        keyword: keywordOf(p.autoresponse_type, words),
      };
    }
    const read = whatsappBody.safeParse(p.body);
    const body = read.success ? read.data : {};
    const seconds = Number(body.timestamp);
    // WhatsApp's 24 hours count from the time at WhatsApp, which matters for a message fetched after an outage.
    const sent = seconds > 0 ? new Date(seconds * 1000) : received;
    if (body.revoke)
      return { eventId, at: sent, kind: "changed", channel, outsideId: body.revoke.original_message_id, text: null };
    if (body.edit) {
      const edited = whatsappBody.safeParse(body.edit.message);
      const words = edited.success ? edited.data.text?.body : null;
      // An edit whose new words cannot be read must not look like a withdrawn message.
      if (!words) return { eventId, at: sent, kind: "ignored", type: `${type}:edit` };
      return { eventId, at: sent, kind: "changed", channel, outsideId: body.edit.original_message_id, text: words };
    }
    const found = FILES.flatMap((name) => {
      const value = file.safeParse((body as Record<string, unknown>)[name]);
      return value.success ? [value.data] : [];
    });
    const words = body.text?.body || found.find((f) => f.caption)?.caption || null;
    return {
      ...base,
      at: sent,
      outsideId: body.foreign_id || null,
      fromUserId: body.from_user_id || null,
      text: words,
      type: body.type || "unknown",
      media: found.map(media),
      keyword: keywordOf(p.autoresponse_type, body.text?.body ?? null),
    };
  }

  if (["message.sent", "message.finalized", "message.read"].includes(type)) {
    const status = typeof p.to === "string" ? null : p.to?.[0]?.status;
    const state = type === "message.read" ? "read" : STATES[status ?? ""];
    if (!state) return { eventId, at, kind: "ignored", type: `${type}:${status ?? "no status"}` };
    const problem = state === "failed" ? problemFrom(p.errors?.[0], null) : null;
    return { eventId, at, kind: "state", channel, providerId: p.id, state, problem };
  }
  // `whatsapp.messages` repeats every incoming message, so taking it as well would show each one twice.
  return { eventId, at, kind: "ignored", type };
}
