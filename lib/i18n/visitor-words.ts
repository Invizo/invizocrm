import type { Event } from "@prisma/client";
import { EVENT_WORDS } from "@/lib/calendar/words";
import type { Tx } from "@/lib/db";
import { formatDate } from "@/lib/i18n/format";
import { isVisitorLanguage, visitorLanguage, type Locale } from "@/lib/i18n/locales";
import { createTranslator, type Translate } from "@/lib/i18n/translate";
import { loadMessages, type Namespace, type NamespaceMessages } from "@/messages";

/** Wording in a visitor's language outside a page: emails and calendar files. */
export async function wordsIn<N extends Namespace>(lang: Locale, namespace: N): Promise<Translate<NamespaceMessages<N>>> {
  return createTranslator(lang, await loadMessages(lang, namespace));
}

/** The agency's languages for visitors; the first is its own. */
export async function languagesOf(db: Tx): Promise<Locale[]> {
  const { visitorLanguages } = await db.workspace.findFirstOrThrow({ select: { visitorLanguages: true } });
  return visitorLanguages.filter(isVisitorLanguage);
}

/** What somebody reads who used the page or chat in `saved`, or whose language nobody knows. */
export const mailLanguage = async (db: Tx, ...saved: (string | null | undefined)[]): Promise<Locale> =>
  saved.find(isVisitorLanguage) ?? visitorLanguage(await languagesOf(db));

/** The language a conversation is held in: what the visitor writes, else the language of the chat window. */
export async function chatLanguage(db: Tx, ticketId: string | null | undefined): Promise<Locale | null> {
  if (!ticketId) return null;
  const ticket = await db.supportTicket.findFirst({
    where: { id: ticketId },
    select: { visitorLanguage: true, chatLanguage: true },
  });
  return [ticket?.visitorLanguage, ticket?.chatLanguage].find(isVisitorLanguage) ?? null;
}

/** "Viewing, 14 Mill Lane" with its first word translated. A name that somebody wrote stays as it is. */
export function eventName(event: Pick<Event, "type" | "name">, t: Translate<NamespaceMessages<"visitor">>): string {
  const word = EVENT_WORDS[event.type];
  return event.name === word || event.name.startsWith(`${word}, `)
    ? t(`type_${event.type}`) + event.name.slice(word.length)
    : event.name;
}

/** "Thursday, December 24, 2026 at 3:00 PM EST", in the zone the event was planned in. */
export function whenIn(lang: Locale, event: Pick<Event, "startsAt" | "timeZone">, t: Translate<NamespaceMessages<"visitor">>) {
  const { startsAt, timeZone } = event;
  return t("mailAt", {
    day: formatDate(lang, startsAt, { dateStyle: "full", timeZone }),
    time: formatDate(lang, startsAt, { hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone }),
  });
}
