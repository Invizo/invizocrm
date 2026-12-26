import { headers } from "next/headers";
import { isVisitorLanguage, visitorLanguage, type Locale } from "@/lib/i18n/locales";

/** Search parameters as a page gets them. */
export type Query = Record<string, string | string[] | undefined>;

const chosenIn = (query: Query) => (typeof query.lang === "string" ? query.lang : null);

/**
 * The language of a public page: the visitor's choice in the address, the language they booked in, their browser's, then
 * the agency's first. The choice stays in the address, so nothing is stored on their device.
 */
export async function pageLanguage(offered: readonly string[], query: Query, booked?: string | null): Promise<Locale> {
  const chosen = chosenIn(query);
  const known = chosen && offered.includes(chosen) ? chosen : booked;
  return visitorLanguage(offered, known, (await headers()).get("accept-language"));
}

/** The same, with what the links of the page carry on once the visitor chose the language themselves. */
export async function keptLanguage(offered: readonly string[], query: Query): Promise<{ lang: Locale; kept: string }> {
  const lang = await pageLanguage(offered, query);
  return { lang, kept: chosenIn(query) === lang ? `?lang=${lang}` : "" };
}

/** For a redirect to the same page elsewhere. */
export const keptIn = (query: Query) => {
  const lang = chosenIn(query);
  return isVisitorLanguage(lang) ? `?lang=${lang}` : "";
};
