import type { ReactNode } from "react";
import { I18nProvider } from "@/lib/i18n/client";
import { directionOf, isVisitorLanguage, OWN_NAMES, type Locale } from "@/lib/i18n/locales";
import { getMessages, getT } from "@/lib/i18n/server";
import type { Namespace } from "@/messages";

/** A page for visitors in one language, with the agency's other languages to choose from. Works without scripts. */
export async function VisitorFrame({
  lang,
  languages,
  path,
  query = {},
  messages,
  children,
}: {
  lang: Locale;
  languages: readonly string[];
  path: string;
  /** What else belongs in the address of this page, such as its token. */
  query?: Record<string, string>;
  messages: readonly Namespace[];
  children: ReactNode;
}) {
  const t = await getT("visitor", lang);
  const others = languages.filter(isVisitorLanguage);
  return (
    <I18nProvider locale={lang} messages={await getMessages(messages, lang)}>
      <div className="visitor" lang={lang} dir={directionOf(lang)} data-choice={others.length > 1 || undefined}>
        {others.length > 1 ? (
          <details className="visitor-langs">
            <summary>
              <span className="sr-only">{t("language")}: </span>
              {OWN_NAMES[lang]}
            </summary>
            <ul>
              {others.map((other) => (
                <li key={other}>
                  <a
                    href={`${path}?${new URLSearchParams({ ...query, lang: other })}`}
                    lang={other}
                    hrefLang={other}
                    dir={directionOf(other)}
                    aria-current={other === lang ? "true" : undefined}
                  >
                    {OWN_NAMES[other]}
                  </a>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {children}
      </div>
    </I18nProvider>
  );
}
