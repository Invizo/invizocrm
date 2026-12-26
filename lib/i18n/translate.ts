// Browser safe. Message lookup shared by server (`getT`) and client (`useT`).
import type { Locale } from "@/lib/i18n/locales";

/** Wording per plural category of the language; `other` is always present. */
export type Plural = { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string };
export type Message = string | Plural;
export type Messages = Record<string, Message>;

/** What a translation of an English namespace must provide: the same keys, text or plural alike. */
export type Translated<T extends Messages> = { [K in keyof T]: T[K] extends string ? string : Plural };

export type Values = Record<string, string | number>;
export type Translate<T extends Messages = Messages> = (key: keyof T & string, values?: Values) => string;

export const isPlural = (message: unknown): message is Plural =>
  typeof message === "object" && message !== null && typeof (message as Plural).other === "string";

const PLACEHOLDER = /\{(\w+)\}/g;

export const placeholdersOf = (text: string) => [...new Set([...text.matchAll(PLACEHOLDER)].map((match) => match[1]))].sort();

const usable = (message: Message | undefined): message is Message =>
  typeof message === "string" ? message.length > 0 : isPlural(message);

/** The chosen language's messages over English, key by key, so a gap shows English (never a key). */
export function mergeMessages<T extends Messages>(english: T, translated: Partial<Record<keyof T, Message>> | undefined): T {
  if (!translated) return english;
  const merged: Messages = { ...english };
  for (const key of Object.keys(english)) {
    const found = translated[key];
    if (usable(found) && isPlural(found) === isPlural(english[key])) merged[key] = found;
  }
  return merged as T;
}

/** `count` picks the plural wording; every `{name}` is filled, and a value that was not given leaves nothing behind. */
export function createTranslator<T extends Messages>(locale: Locale, messages: T): Translate<T> {
  let rules: Intl.PluralRules | null = null;
  return (key, values = {}) => {
    const message = messages[key];
    let text: string;
    if (isPlural(message)) {
      rules ??= new Intl.PluralRules(locale);
      const count = Number(values.count ?? 0);
      text = message[rules.select(count) as keyof Plural] ?? message.other;
    } else if (typeof message === "string") {
      text = message;
    } else {
      // eslint-disable-next-line no-restricted-properties -- also runs in the browser, where the server settings do not exist
      if (process.env.NODE_ENV !== "production") console.warn(`[i18n] no message for "${key}"`);
      return "";
    }
    return text.replace(PLACEHOLDER, (_, name: string) => (name in values ? String(values[name]) : ""));
  };
}
