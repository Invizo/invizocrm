import { actWords, type Act, type OfferedTimes } from "@/lib/assistant/acts";
import { workspaceDb } from "@/lib/db";
import { baseOf } from "@/lib/support/languages";
import type { Tenant } from "@/lib/support/tenant";
import { activeTranslation, type TranslationDeps } from "@/lib/support/ticket-translation";
import { localize } from "@/lib/support/translate";
import { WIDGET_LANGUAGES, WIDGET_STRINGS, type WidgetLanguage } from "@/lib/support/widget-strings";

/** What a message of the assistant carries beside its text. */
export type Extras = { act?: Act; times?: OfferedTimes };

export function extrasOf(attachments: unknown): Extras {
  const { act, times } = (attachments ?? {}) as Extras;
  return { ...(act && { act }), ...(times && { times }) };
}

/** The language a conversation is translated to for the visitor, or null when it is not translated. */
export async function spokenLanguage(tenant: Tenant, ticketId: string, deps: TranslationDeps = {}): Promise<string | null> {
  if (!(await activeTranslation(tenant, deps))) return null;
  const ticket = await workspaceDb(tenant.workspaceId).supportTicket.findFirst({
    where: { id: ticketId, websiteId: tenant.websiteId },
    select: { translateOff: true, visitorLanguage: true },
  });
  return ticket && !ticket.translateOff ? ticket.visitorLanguage : null;
}

/**
 * The sentence for something the assistant did or asks. Without a known language the act goes along with it, and the
 * chat window words it in its own language.
 */
export async function wordAct(
  workspaceId: string,
  act: Act,
  language: string | null,
  deps: TranslationDeps = {},
): Promise<{ text: string; act?: Act }> {
  const english = actWords(act, WIDGET_STRINGS.en, "en");
  if (!language) return { text: english, act };
  const known = WIDGET_LANGUAGES.find((code): code is WidgetLanguage => code === baseOf(language));
  if (known) return { text: actWords(act, WIDGET_STRINGS[known], language) };
  return { text: await localize(workspaceId, english, language, deps) };
}
