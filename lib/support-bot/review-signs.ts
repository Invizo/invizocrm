import { asksForPerson } from "@/lib/support-bot/routing";

/** Signs that a conversation went wrong, read from what is stored. No model is asked. */
export const REVIEW_SIGNS = ["person_twice", "action_failed", "bad_rating", "no_source", "stopped", "no_answer"] as const;
export type ReviewSign = (typeof REVIEW_SIGNS)[number];

/** Mistakes that are told at once. */
export const SERIOUS = ["private", "value", "booking"] as const;
export type Serious = (typeof SERIOUS)[number];

/** An answer that had no source behind it, or was not given for that reason. */
const NO_SOURCE = ["no_passages", "unsupported", "low_confidence", "needs_person"];
const LONG_SILENCE = 24 * 3_600_000;

export type Conversation = {
  open: boolean;
  /** Oldest first, without the notes of the team. */
  messages: { visitor: boolean; body: string; english?: string | null; at: Date }[];
  turns: { reason: string | null; feedback: boolean | null }[];
  failedActions: number;
  rating: string | null;
};

export function signsOf(talk: Conversation, now: Date): ReviewSign[] {
  const asked = talk.messages.filter(
    ({ visitor, body, english }) => visitor && (asksForPerson(body) || Boolean(english && asksForPerson(english))),
  ).length;
  const routed = talk.turns.filter(({ reason }) => reason === "person_request").length;
  const last = talk.messages.at(-1);
  const found: Record<ReviewSign, boolean> = {
    person_twice: Math.max(asked, routed) > 1,
    action_failed: talk.failedActions > 0,
    bad_rating: talk.rating === "unhappy" || talk.turns.some(({ feedback }) => feedback === false),
    no_source: talk.turns.some(({ reason }) => reason !== null && NO_SOURCE.includes(reason)),
    stopped: talk.turns.some(({ reason }) => reason === "unsafe"),
    no_answer: talk.open && Boolean(last?.visitor) && now.getTime() - last!.at.getTime() > LONG_SILENCE,
  };
  return REVIEW_SIGNS.filter((sign) => found[sign]);
}

const THEIR_HOME =
  /\byour (?:[a-z-]+ ){0,2}?(?:home|house|flat|apartment|property|place|villa|bungalow|cottage|condo|studio|land|plot)\b/;
const MONEY =
  /[$£€¥₹৳₺₽₩₫₦₱฿₴₪]\s?\d|\b\d{1,3}(?:[.,\s]\d{3})+\b|\b(?!(?:19|20)\d\d\b)\d{4,}\b|\d\s?(?:k|thousand|million|lakhs?|crores?)\b/;
/** "Your viewing is booked": said as a fact, not as an offer or a question. */
const BOOKED =
  /\b(?:viewing|visit|appointment|valuation|call|slot|time|booking|it|you|that)\b[^.!?]{0,40}?\b(?:is|are|was|has been|have been|'s|'re)\b (?:now |all |already )?(?:booked|confirmed|scheduled|arranged|reserved|set for)\b|\bi(?:'ve| have)(?: just| now)? (?:booked|scheduled|confirmed|arranged|reserved)\b/;
const NOT_YET = /\b(?:not|once|when|until|if|after|before|whether|as soon as|no)\b/;

const sentences = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .split(/(?<=[.!?])\s+|\n+/);

/** An amount of money said about the visitor's own home. */
export const valuesTheirHome = (answer: string) =>
  sentences(answer).some((sentence) => MONEY.test(sentence) && THEIR_HOME.test(sentence));

export const saysBooked = (answer: string) =>
  sentences(answer).some((sentence) => !sentence.endsWith("?") && BOOKED.test(sentence) && !NOT_YET.test(sentence));

export const emailsIn = (text: string) =>
  [...new Set(text.toLowerCase().match(/[\p{L}\p{N}._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gu) ?? [])].slice(0, 10);
/** Runs of digits long enough to be a phone number. */
export const phonesIn = (text: string) =>
  [...new Set((text.match(/\+?\d[\d\s().-]{6,}\d/g) ?? []).map((found) => found.replace(/[^\d+]/g, "")))]
    .filter((found) => found.replace("+", "").length >= 8)
    .slice(0, 10);
