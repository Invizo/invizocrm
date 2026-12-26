import { cache } from "react";
import { readContext } from "@/lib/access/context";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/lib/i18n/locales";
import { createTranslator, type Translate } from "@/lib/i18n/translate";
import { loadMessages, type Namespace, type NamespaceMessages } from "@/messages";

/** Language of this request: the signed-in person's choice, else English. */
export const getLocale = cache(async (): Promise<Locale> => {
  const result = await readContext().catch(() => null);
  const saved = result?.state === "ok" ? result.context.user.locale : null;
  return isLocale(saved) ? saved : DEFAULT_LOCALE;
});

/** Translator for a server component: `const t = await getT("common")`. */
export async function getT<N extends Namespace>(namespace: N, locale?: Locale): Promise<Translate<NamespaceMessages<N>>> {
  const chosen = locale ?? (await getLocale());
  return createTranslator(chosen, await loadMessages(chosen, namespace));
}

/** Messages to hand to `I18nProvider` for the client components under a layout. */
export async function getMessages<N extends Namespace>(namespaces: readonly N[], locale?: Locale) {
  const chosen = locale ?? (await getLocale());
  const entries = await Promise.all(
    namespaces.map(async (namespace) => [namespace, await loadMessages(chosen, namespace)] as const),
  );
  return Object.fromEntries(entries) as unknown as { [K in N]: NamespaceMessages<K> };
}
