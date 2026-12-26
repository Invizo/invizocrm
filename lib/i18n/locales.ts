// Browser safe. Two lists: what staff can use the app in, and what visitors can be offered on public pages, in the
// chat window and in emails. Adding a visitor language means a line in each list below, its wording in
// lib/support/widget-strings.ts and a file in messages/visitor/.
export const VISITOR_LANGUAGES = ["en", "de", "fr", "es", "it", "nl", "pt", "bn", "ar"] as const;
export type Locale = (typeof VISITOR_LANGUAGES)[number];
export const DEFAULT_LOCALE: Locale = "en";

export const LOCALES = ["en"] as const satisfies readonly Locale[];

export const isLocale = (value: unknown): value is (typeof LOCALES)[number] =>
  typeof value === "string" && (LOCALES as readonly string[]).includes(value);
export const isVisitorLanguage = (value: unknown): value is Locale =>
  typeof value === "string" && (VISITOR_LANGUAGES as readonly string[]).includes(value);

/** Written by a machine and not read by a native speaker yet. Settings say so next to the language. */
export const UNREVIEWED_LANGUAGES: readonly Locale[] = ["ar"];
export const directionOf = (lang: string): "rtl" | "ltr" => (lang === "ar" ? "rtl" : "ltr");

/** Each language by its own name, for the people who read it. */
export const OWN_NAMES: Record<Locale, string> = {
  en: "English",
  de: "Deutsch",
  fr: "Français",
  es: "Español",
  it: "Italiano",
  nl: "Nederlands",
  pt: "Português",
  bn: "বাংলা",
  ar: "العربية",
};

/** The languages in an Accept-Language header, best first, without their countries. */
function wantedOf(header: string | null | undefined): string[] {
  return (header ?? "")
    .split(",")
    .map((part, place) => {
      const [tag, ...rest] = part.trim().split(";");
      const q = Number(
        rest
          .find((entry) => entry.trim().startsWith("q="))
          ?.trim()
          .slice(2) ?? 1,
      );
      return { tag: tag.toLowerCase().split("-")[0], q: Number.isFinite(q) ? q : 0, place };
    })
    .filter(({ tag, q }) => tag && q > 0)
    .sort((a, b) => b.q - a.q || a.place - b.place)
    .map(({ tag }) => tag);
}

/** What a visitor reads: their own choice, else what their browser asks for, else the agency's first language. */
export function visitorLanguage(offered: readonly string[], chosen?: string | null, accepts?: string | null): Locale {
  const known = offered.filter(isVisitorLanguage);
  return (
    [chosen, ...wantedOf(accepts)].map((want) => known.find((lang) => lang === want)).find(Boolean) ?? known[0] ?? DEFAULT_LOCALE
  );
}

/**
 * Keeps a phone number, price or address in its own direction inside a right to left sentence. The marks are invisible
 * and are left out where the language reads left to right.
 */
export const isolated = (lang: string, value: string) => (directionOf(lang) === "rtl" && value ? `\u2068${value}\u2069` : value);
