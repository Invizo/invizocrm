import type { InboxConversationTranslation, InboxTranslation } from "@/lib/support/inbox-types";
import { readTranslation } from "@/lib/support/languages";
import { replyLanguage, translationSettings } from "@/lib/support/ticket-translation";
import type { Tenant } from "@/lib/support/tenant";
import { translationAvailability, type TranslateDeps } from "@/lib/support/translate";
import { botMeta } from "@/lib/support-bot/runtime";

/** What the inbox needs to know about translating one conversation. */
export async function conversationTranslation(
  tenant: Tenant,
  ticket: { translateOff: boolean; visitorLanguage: string | null },
  deps: TranslateDeps = {},
): Promise<InboxConversationTranslation | null> {
  const settings = await translationSettings(tenant);
  if (!settings.enabled) return null;
  const availability = await translationAvailability(tenant.workspaceId, deps);
  const ready = availability === "ready";
  return {
    ready,
    off: ticket.translateOff,
    visitorLanguage: ticket.visitorLanguage,
    teamLanguage: settings.teamLanguage,
    replyTo: ready ? replyLanguage(ticket, settings) : null,
    review: settings.review,
  };
}

const REASONS: Record<string, string> = {
  consent: "AI use is not allowed for this workspace",
  unavailable: "no translation provider is configured",
  too_long: "the message is too long to translate",
  rate_limited: "too many translations just now",
  off: "translation was turned off",
};

export function messageTranslation(
  message: { authorType: string; body: string; translation: unknown; attachments: unknown },
  conversation: InboxConversationTranslation | null,
): InboxTranslation | null {
  if (message.authorType === "NOTE") return null;
  const found = readTranslation(message.translation);
  if (found?.status === "done" && found.text) {
    // What a teammate or the bot said went to the visitor; the visitor's own words came in.
    const out = message.authorType === "AGENT" || Boolean(botMeta(message.attachments));
    // A teammate's reply is translated into the visitor's language; everything else is translated out of it.
    return {
      state: "translated",
      direction: out ? "out" : "in",
      language: (message.authorType === "AGENT" ? found.to : found.from) ?? "und",
      other: message.body,
    };
  }
  if (!conversation || conversation.off) return null;
  if (found?.status === "pending") return { state: "pending" };
  if (found?.status === "failed" || found?.status === "skipped")
    return { state: "failed", reason: REASONS[found.reason ?? ""] ?? "the provider did not answer" };
  if (!found && conversation.ready && (message.authorType === "VISITOR" || botMeta(message.attachments)))
    return { state: "available" };
  return null;
}
