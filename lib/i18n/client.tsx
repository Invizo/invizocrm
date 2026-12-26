"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/locales";
import { createTranslator, type Messages, type Translate } from "@/lib/i18n/translate";
import type { Namespace, NamespaceMessages } from "@/messages";

type Provided = { locale: Locale; messages: Partial<Record<string, Messages>> };

const I18nContext = createContext<Provided>({ locale: DEFAULT_LOCALE, messages: {} });

/**
 * Hands the language and the message groups an area needs to its client components. A nested
 * provider adds its groups to the ones above it, so a section only ships its own text.
 */
export function I18nProvider({
  locale,
  messages,
  children,
}: {
  locale?: Locale;
  messages: Partial<Record<Namespace, Messages>>;
  children: ReactNode;
}) {
  const parent = useContext(I18nContext);
  const value = useMemo(
    () => ({ locale: locale ?? parent.locale, messages: { ...parent.messages, ...messages } }),
    [locale, messages, parent],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export const useLocale = () => useContext(I18nContext).locale;

/** Translator for a client component: `const t = useT("common")`. */
export function useT<N extends Namespace>(namespace: N): Translate<NamespaceMessages<N>> {
  const { locale, messages } = useContext(I18nContext);
  const found = messages[namespace];
  // eslint-disable-next-line no-restricted-properties -- also runs in the browser, where the server settings do not exist
  if (!found && process.env.NODE_ENV !== "production") {
    throw new Error(
      `[i18n] "${namespace}" messages were not provided: add the namespace to the I18nProvider of this area's layout.`,
    );
  }
  return useMemo(() => createTranslator(locale, (found ?? {}) as NamespaceMessages<N>), [locale, found]);
}
