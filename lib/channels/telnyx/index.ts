/**
 * WhatsApp and SMS through the agency's own Telnyx account. Only the outbox may call `sendMessage`: it checks consent,
 * quiet hours and limits first. Nothing here reads or writes the database.
 */
import { z } from "zod";
import { askTelnyx, listTelnyx, type Result, type TelnyxAccess } from "@/lib/channels/telnyx/client";
import { profileOf, readEvent } from "@/lib/channels/telnyx/events";
import type { ChannelEvent, Outgoing, Problem } from "@/lib/channels/types";

export { checkSignature, readPublicKey, SIGNATURE_HEADER, TIMESTAMP_HEADER } from "@/lib/channels/telnyx/signature";
export { profileOf, readEvent };

const text = z.string().nullish();
const unreadable = (what: string): { ok: false; problem: Problem } => ({
  ok: false,
  problem: { kind: "refused", code: null, text: `Telnyx answered without ${what}` },
});
const each = <T>(items: unknown[], shape: z.ZodType<T>): T[] =>
  items.flatMap((item) => {
    const read = shape.safeParse(item);
    return read.success ? [read.data] : [];
  });

export async function sendMessage(
  access: TelnyxAccess,
  profileId: string,
  message: Outgoing,
): Promise<Result<{ providerId: string }>> {
  const base = { from: message.from, to: message.to, messaging_profile_id: profileId };
  let path = "/messages/whatsapp";
  let body: Record<string, unknown>;
  if ("templateId" in message) {
    if (message.channel === "SMS") throw new Error("An SMS has no template at the provider.");
    const parameters = message.values.map((value) => ({ type: "text", text: value }));
    const components = parameters.length ? [{ type: "body", parameters }] : [];
    body = { ...base, whatsapp_message: { type: "template", template: { template_id: message.templateId, components } } };
  } else if (message.channel === "WHATSAPP") {
    body = { ...base, whatsapp_message: { type: "text", text: { body: message.text, preview_url: false } } };
  } else {
    path = "/messages";
    body = { ...base, text: message.text, type: "SMS" };
  }
  const sent = await askTelnyx(access, path, { method: "POST", body, onceKey: message.id });
  if (!sent.ok) return sent;
  const read = z.looseObject({ data: z.looseObject({ id: z.string().min(1) }) }).safeParse(sent.value);
  return read.success ? { ok: true, value: { providerId: read.data.data.id } } : unreadable("a message id");
}

/** Shows that the key works and that the account can pay. */
export async function readBalance(access: TelnyxAccess): Promise<Result<{ available: number; currency: string }>> {
  const asked = await askTelnyx(access, "/balance");
  if (!asked.ok) return asked;
  const read = z
    .looseObject({ data: z.looseObject({ available_credit: z.coerce.number(), currency: z.string() }) })
    .safeParse(asked.value);
  return read.success
    ? { ok: true, value: { available: read.data.data.available_credit, currency: read.data.data.currency } }
    : unreadable("a balance");
}

/** Makes the messaging profile of this CRM, or brings it up to date: where messages go, and to which countries we send. */
export async function saveProfile(
  access: TelnyxAccess,
  input: { profileId: string | null; name: string; webhookUrl: string; failoverUrl?: string; countries: string[] },
): Promise<Result<{ profileId: string }>> {
  const body = {
    name: input.name,
    enabled: true,
    webhook_url: input.webhookUrl,
    ...(input.failoverUrl ? { webhook_failover_url: input.failoverUrl } : {}),
    webhook_api_version: "2",
    whitelisted_destinations: input.countries,
  };
  const saved = input.profileId
    ? await askTelnyx(access, `/messaging_profiles/${encodeURIComponent(input.profileId)}`, { method: "PATCH", body })
    : await askTelnyx(access, "/messaging_profiles", { method: "POST", body });
  if (!saved.ok) return saved;
  const read = z.looseObject({ data: z.looseObject({ id: z.string().min(1) }) }).safeParse(saved.value);
  return read.success ? { ok: true, value: { profileId: read.data.data.id } } : unreadable("a profile id");
}

export type SmsNumber = {
  id: string;
  number: string;
  country: string | null;
  /** Set when the number already belongs to a profile, perhaps of another system. Taking it over needs a yes. */
  profileId: string | null;
  canSend: boolean;
  /** Clients at home can answer. False in countries where a number only sends. */
  canReceive: boolean;
};

export async function listSmsNumbers(access: TelnyxAccess): Promise<Result<SmsNumber[]>> {
  const listed = await listTelnyx(access, "/phone_numbers/messaging");
  if (!listed.ok) return listed;
  const feature = z.looseObject({ domestic_two_way: z.boolean().nullish(), international_outbound: z.boolean().nullish() });
  const shape = z.looseObject({
    id: z.string(),
    phone_number: z.string(),
    country_code: text,
    messaging_profile_id: text,
    features: z.looseObject({ sms: feature.nullish() }).nullish(),
  });
  return {
    ok: true,
    value: each(listed.value.items, shape).map((n) => ({
      id: n.id,
      number: n.phone_number,
      country: n.country_code ?? null,
      profileId: n.messaging_profile_id || null,
      canSend: Boolean(n.features?.sms?.domestic_two_way || n.features?.sms?.international_outbound),
      canReceive: Boolean(n.features?.sms?.domestic_two_way),
    })),
  };
}

export type WhatsappNumber = {
  number: string;
  name: string | null;
  accountId: string | null;
  quality: string | null;
  status: string | null;
  ready: boolean;
  /** The agency kept the WhatsApp Business app on this number. */
  alsoInApp: boolean;
};

export async function listWhatsappNumbers(access: TelnyxAccess): Promise<Result<WhatsappNumber[]>> {
  const listed = await listTelnyx(access, "/whatsapp/phone_numbers");
  if (!listed.ok) return listed;
  const shape = z.looseObject({
    phone_number: z.string(),
    display_name: text,
    waba_id: text,
    quality_rating: text,
    status: text,
    enabled: z.boolean().nullish(),
    is_on_biz_app: z.boolean().nullish(),
    coexistence_state: text,
  });
  return {
    ok: true,
    value: each(listed.value.items, shape).map((n) => ({
      number: n.phone_number,
      name: n.display_name ?? null,
      accountId: n.waba_id ?? null,
      quality: n.quality_rating ?? null,
      status: n.status ?? null,
      // A number that is kept in the app can send only after the app and the account have been matched up.
      ready: n.status === "CONNECTED" && n.enabled !== false && (!n.is_on_biz_app || n.coexistence_state === "active"),
      alsoInApp: Boolean(n.is_on_biz_app),
    })),
  };
}

/** Sends what arrives at a number to this CRM. SMS wants the id of the number, WhatsApp the number itself. */
export async function connectNumber(
  access: TelnyxAccess,
  profileId: string,
  target: { channel: "SMS"; id: string } | { channel: "WHATSAPP"; number: string },
): Promise<Result<null>> {
  const done =
    target.channel === "SMS"
      ? await askTelnyx(access, `/phone_numbers/${encodeURIComponent(target.id)}/messaging`, {
          method: "PATCH",
          body: { messaging_profile_id: profileId },
        })
      : await askTelnyx(access, `/whatsapp/phone_numbers/${encodeURIComponent(target.number)}/profile`, {
          method: "PATCH",
          body: { profile_id: profileId },
        });
  return done.ok ? { ok: true, value: null } : done;
}

export type ProviderTemplate = {
  id: string;
  name: string;
  language: string;
  state: "waiting" | "approved" | "refused" | "paused";
  reason: string | null;
  /** The words of the message with `{{1}}` where values go. Null when Telnyx does not say. */
  text: string | null;
};

const bodyOf = (components: unknown): string | null => {
  const parts = each(Array.isArray(components) ? components : [], z.looseObject({ type: z.string(), text: z.string() }));
  return parts.find((part) => part.type.toUpperCase() === "BODY")?.text ?? null;
};

/** Telnyx sends no notice when Meta has decided, so waiting templates are asked for regularly. */
export async function listTemplates(access: TelnyxAccess, accountId: string): Promise<Result<ProviderTemplate[]>> {
  const listed = await listTelnyx(access, "/whatsapp/message_templates", { "filter[waba_id]": accountId });
  if (!listed.ok) return listed;
  const shape = z.looseObject({
    id: z.string(),
    name: z.string(),
    language: z.string(),
    status: text,
    rejection_reason: text,
    components: z.unknown().optional(),
  });
  const states: Record<string, ProviderTemplate["state"]> = {
    APPROVED: "approved",
    REJECTED: "refused",
    PAUSED: "paused",
    DISABLED: "paused",
  };
  return {
    ok: true,
    value: each(listed.value.items, shape).map((t) => ({
      id: t.id,
      name: t.name,
      language: t.language,
      state: states[t.status ?? ""] ?? "waiting",
      reason: t.rejection_reason || null,
      text: bodyOf(t.components),
    })),
  };
}

/**
 * What Telnyx could not deliver since a moment, oldest first. Telnyx tries twice at once and then gives up, so this is
 * how messages written during a restart are found. Events that did arrive can be among them: the caller keeps each
 * event id once. `complete` is false when there was more than could be read, and the inbox then names the gap.
 */
export async function missedEvents(
  access: TelnyxAccess,
  profileId: string,
  since: Date,
): Promise<Result<{ events: ChannelEvent[]; complete: boolean }>> {
  const listed = await listTelnyx(access, "/webhook_deliveries", {
    "filter[status][eq]": "failed",
    "filter[event_type]": "message.received,message.sent,message.finalized,message.read",
    "filter[started_at][gte]": since.toISOString(),
  });
  if (!listed.ok) return listed;
  const events = new Map<string, ChannelEvent>();
  for (const { webhook } of each(listed.value.items, z.looseObject({ webhook: z.unknown() }))) {
    if (profileOf(webhook) !== profileId) continue;
    const event = readEvent(webhook);
    if (event && event.kind !== "ignored") events.set(event.eventId, event);
  }
  return {
    ok: true,
    value: { events: [...events.values()].sort((a, b) => a.at.getTime() - b.at.getTime()), complete: listed.value.complete },
  };
}
