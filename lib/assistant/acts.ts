/**
 * What the assistant asks before it books or saves something, and what it says once that is done. The server writes
 * these sentences from the facts it stored, so a model can never confirm a home, a day or a number that is not in the
 * calendar. Safe in the browser: the chat window words the same act in the visitor's language.
 */
import { isolated } from "@/lib/i18n/locales";
import type { WidgetStrings } from "@/lib/support/widget-strings";

export type Act =
  | { kind: "viewing"; state: "ask"; home: string; start: string; timeZone: string; name: string; contact: string }
  | { kind: "viewing"; state: "booked" | "moved"; home: string; start: string; timeZone: string; email: string | null }
  | { kind: "viewing"; state: "times"; home: string }
  | { kind: "viewing"; state: "taken"; others: boolean }
  | { kind: "viewing"; state: "gone" }
  | { kind: "viewing"; state: "tooMany"; most: number }
  | { kind: "valuation"; state: "ask"; address: string; start: string; timeZone: string; name: string; contact: string }
  | { kind: "valuation"; state: "booked" | "moved"; address: string; start: string; timeZone: string; email: string | null }
  | { kind: "valuation"; state: "times"; address: string }
  | { kind: "valuation"; state: "taken"; others: boolean }
  /** No visit can be offered at the address: the wish is saved and a person was told. */
  | { kind: "valuation"; state: "outside" }
  | { kind: "valuation"; state: "none" }
  | { kind: "valuation"; state: "tooMany"; most: number }
  | { kind: "valuation"; state: "moveAsk" | "cancelAsk" | "cancelled"; address: string; start: string; timeZone: string }
  /** The person could not show that the booking is theirs. */
  | { kind: "valuation"; state: "refused" }
  | { kind: "callback"; state: "ask"; phone: string; company: string }
  | { kind: "callback"; state: "asked"; phone: string }
  | { kind: "failed" };

/** Free times a visitor can press instead of typing one: to view a home, or for a valuation visit at their own. */
export type OfferedTimes = { propertyId?: string; visit?: "valuation"; timeZone: string; times: string[] };

/** A day and a time on the clock where the home is. */
export const timeWords = (start: string | Date, timeZone: string, language: string) =>
  new Intl.DateTimeFormat(language, {
    ...{ weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone },
  }).format(new Date(start));

export const dayWords = (start: string | Date, timeZone: string, language: string) =>
  new Intl.DateTimeFormat(language, { weekday: "long", day: "numeric", month: "long", timeZone }).format(new Date(start));

export const clockWords = (start: string | Date, timeZone: string, language: string) =>
  new Intl.DateTimeFormat(language, { hour: "numeric", minute: "2-digit", timeZone }).format(new Date(start));

const fill = (language: string, sentence: string, values: Record<string, string>) =>
  sentence.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? isolated(language, values[name]) : whole));

export function actWords(act: Act, strings: WidgetStrings, language: string): string {
  if (act.kind === "failed") return strings.actFailed;
  if (act.kind === "callback") {
    if (act.state === "asked") return fill(language, strings.callDone, { phone: act.phone });
    return fill(language, strings.callAsk, { phone: act.phone, company: act.company });
  }
  if (act.kind === "valuation") return visitWords(act, strings, language);
  if (act.state === "times") return fill(language, strings.viewTimes, { home: act.home });
  if (act.state === "taken") return act.others ? strings.viewTaken : strings.viewTakenNone;
  if (act.state === "gone") return strings.viewGone;
  if (act.state === "tooMany") return fill(language, strings.viewLimit, { n: act.most.toLocaleString(language) });
  const said = { home: act.home, time: timeWords(act.start, act.timeZone, language) };
  if (act.state === "ask") return fill(language, strings.viewAsk, { ...said, name: act.name, contact: act.contact });
  const done = fill(language, act.state === "moved" ? strings.viewMoved : strings.viewBooked, said);
  return act.email ? `${done} ${fill(language, strings.viewMail, { email: act.email })}` : done;
}

function visitWords(act: Extract<Act, { kind: "valuation" }>, strings: WidgetStrings, language: string): string {
  if (act.state === "times") return fill(language, strings.valTimes, { address: act.address });
  if (act.state === "taken") return act.others ? strings.viewTaken : strings.viewTakenNone;
  if (act.state === "outside") return strings.valOutside;
  if (act.state === "none") return strings.valNone;
  if (act.state === "refused") return strings.valRefused;
  if (act.state === "tooMany") return fill(language, strings.valLimit, { n: act.most.toLocaleString(language) });
  const said = { address: act.address, time: timeWords(act.start, act.timeZone, language) };
  if (act.state === "ask") return fill(language, strings.valAsk, { ...said, name: act.name, contact: act.contact });
  if (!("email" in act)) {
    const change = { moveAsk: strings.valMoveAsk, cancelAsk: strings.valCancelAsk, cancelled: strings.valCancelled };
    return fill(language, change[act.state], said);
  }
  const done = fill(language, act.state === "moved" ? strings.valMoved : strings.valBooked, said);
  return act.email ? `${done} ${fill(language, strings.viewMail, { email: act.email })}` : done;
}

// ------------------------------------------------------------------------------------------------ Yes and no

const bare = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’']/g, "'")
    // Arabic vowel signs, which people place differently or leave out.
    .replace(/[\u064b-\u0652]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}']+/gu, " ")
    .trim();

const list = (words: string) => new Set(words.split("|").map(bare));
const YES = list(
  [
    "yes|y|yeah|yep|yup|sure|ok|okay|yes please|please do|go ahead|yes go ahead|sounds good|that works|perfect|correct|confirm|confirmed",
    "ja|ja bitte|gerne|ja gerne|genau|passt|einverstanden|ja einverstanden|in ordnung",
    "oui|oui merci|oui s'il vous plaît|d'accord|c'est bon|parfait|je confirme",
    "sí|si|sí por favor|si por favor|claro|vale|de acuerdo|perfecto|confirmo",
    "sì|sì grazie|si grazie|va bene|certo|d'accordo|perfetto|confermo",
    "graag|ja graag|akkoord|prima|goed|ja prima",
    "sim|sim por favor|está bem|de acordo|perfeito|pode ser",
    "হ্যাঁ|হ্যা|হা|জি|জ্বি|জি হ্যাঁ|হ্যাঁ প্লিজ|ঠিক আছে|আচ্ছা",
    "نعم|نعم تابع|نعم من فضلك|أجل|حسنا|حسنًا|تمام|موافق|موافقة|أكيد|طبعا|طبعًا|أؤكد",
  ].join("|"),
);
const NO = list(
  [
    "no|n|nope|no thanks|no thank you|cancel|no cancel|don't|do not",
    "nein|nein danke|abbrechen|nein abbrechen|lieber nicht",
    "non|non merci|annuler|non annuler",
    "no gracias|cancelar|no cancelar",
    "no grazie|annulla|no annulla",
    "nee|nee bedankt|annuleren|nee annuleren",
    "não|nao|não obrigado|não obrigada|não cancelar",
    "না|না ধন্যবাদ|বাতিল|না বাতিল করুন",
    "لا|لا شكرا|لا شكرًا|إلغاء|ألغ|ألغِ|لا ألغ|لا ألغِ",
  ].join("|"),
);

/** A message that is nothing but a yes or a no. Anything longer may hold a condition, so it is not one. */
export function yesOrNo(text: string): boolean | null {
  const said = bare(text);
  return YES.has(said) ? true : NO.has(said) ? false : null;
}
