// Browser safe. Languages are open: any BCP 47 code, named by the runtime.

const CODE = /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,2}$/i;

export const isLanguageCode = (value: unknown): value is string => typeof value === "string" && CODE.test(value.trim());

export const baseOf = (code: string) => code.trim().toLowerCase().split("-")[0];

export const sameLanguage = (a: string, b: string) => baseOf(a) === baseOf(b);

export function languageName(code: string, inLanguage = "en") {
  try {
    return new Intl.DisplayNames([inLanguage], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Offered in pickers. A detected language outside this list still works and is added to the picker it appears in. */
const OFFERED =
  "af am ar az be bg bn bs ca cs cy da de el en es et eu fa fi fil fr ga gl gu he hi hr hu hy id is it ja ka kk km kn ko ky lo lt lv mk ml mn mr ms my nb ne nl pa pl ps pt ro ru si sk sl so sq sr sv sw ta te tg th tk tr uk ur uz vi zh zh-TW zu".split(
    " ",
  );

export function languageOptions(include: readonly (string | null | undefined)[] = []) {
  const codes = new Set(OFFERED);
  for (const code of include) if (code && isLanguageCode(code)) codes.add(code);
  return [...codes].map((code) => ({ code, name: languageName(code) })).sort((a, b) => a.name.localeCompare(b.name, "en"));
}

/** Stored beside a message. `body` is what was exchanged with the visitor; `text` is the team's side of it. */
export type Translation = {
  status: "pending" | "done" | "same" | "failed" | "skipped";
  from?: string;
  to?: string;
  text?: string;
  reason?: string;
};

export function readTranslation(value: unknown): Translation | null {
  const found = value as Translation | null | undefined;
  return found && typeof found === "object" && ["pending", "done", "same", "failed", "skipped"].includes(found.status)
    ? found
    : null;
}

/** What a teammate reads for a message. */
export function teamText(body: string, translation: unknown) {
  const found = readTranslation(translation);
  return found?.status === "done" && found.text ? found.text : body;
}

const LINK = /(https?:\/\/[^\s<>()"']+|www\.[^\s<>()"']+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/gi;

/** Links and email addresses of the source that the translation no longer holds. */
export function missingLinks(source: string, translated: string) {
  const found = (source.match(LINK) ?? []).map((item) => item.replace(/[.,;:!?\]]+$/, ""));
  return [...new Set(found)].filter((item) => !translated.includes(item));
}
