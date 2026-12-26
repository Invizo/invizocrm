// Server side only in practice: client components get their messages from I18nProvider.
import * as en from "@/messages/en";
import type { Locale } from "@/lib/i18n/locales";
import { mergeMessages, type Messages, type Translated } from "@/lib/i18n/translate";

export type Namespace = keyof typeof en;
export type NamespaceMessages<N extends Namespace> = (typeof en)[N];
/** A visitor language covers what visitors read. The app itself stays English there. */
export type Bundle = { [N in Namespace]?: Partial<Translated<NamespaceMessages<N>>> };

/** English fills any gap. */
const bundles: Record<Exclude<Locale, "en">, () => Promise<{ default: Bundle }>> = {
  de: () => import("@/messages/visitor/de"),
  fr: () => import("@/messages/visitor/fr"),
  es: () => import("@/messages/visitor/es"),
  it: () => import("@/messages/visitor/it"),
  nl: () => import("@/messages/visitor/nl"),
  pt: () => import("@/messages/visitor/pt"),
  bn: () => import("@/messages/visitor/bn"),
  ar: () => import("@/messages/visitor/ar"),
};

export async function loadMessages<N extends Namespace>(locale: Locale, namespace: N): Promise<NamespaceMessages<N>> {
  const english = en[namespace];
  if (locale === "en") return english;
  const bundle = (await bundles[locale]()).default;
  return mergeMessages(english as Messages, bundle[namespace] as Messages | undefined) as NamespaceMessages<N>;
}
