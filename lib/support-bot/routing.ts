export type RouteReason = "person_request" | "privacy" | "sensitive_topic" | "negative_sentiment";

const PERSON =
  /\b(talk|speak|chat|connect|transfer)\b.{0,20}\b(human|person|agent|someone|representative|support team)\b|\b(real|live)\s+(person|human|agent)\b|\bhuman\s+(agent|please)\b/i;
/** "Are you a real person?" asks what the chatbot is. It answers that itself, and offers a person. */
const IDENTITY =
  /\b(are|r)\s+(you|u)\s+(really\s+|actually\s+)?(an?\s+)?((real|live|actual|human)\s+)?(person|human|agent|being|bot|robot|machine)\b|\b(am\s+i|i\s+am|i'm)\s+(talking|speaking|chatting)\s+(to|with)\s+(an?\s+)?((real|live|actual|human)\s+)?(person|human|agent|being|bot|robot|machine)\b|\bis\s+this\s+(an?\s+)?((real|live|actual)\s+)?(person|human|agent|bot|robot)\b/gi;
const PRIVACY =
  /\b(gdpr|ccpa|data\s+(deletion|erasure|request|export)|delete\s+(all\s+)?my\s+(data|account|information)|personal\s+(data|information)|right\s+to\s+be\s+forgotten|erase\s+my)\b/i;
const NEGATIVE =
  /\b(unacceptable|furious|outraged|terrible|worst|scam|fraud|ripped\s+off|sue|lawyer|chargeback|useless|disgusting|fed\s+up|angry)\b|!{3,}/i;

/**
 * How visitors put the topics every new chatbot starts with. Nobody types "offer or price negotiation", so the name of
 * the topic alone would never match.
 */
const TOPIC_WORDS: Record<string, RegExp> = {
  complaint: /\b(complain(t|ts|ed|ing)?|(un|not )happy with|dissatisfied|let (me|us) down)\b/i,
  "offer or price negotiation":
    /\b(make|put in|submit|raise|increase|lower|withdraw|counter)\b.{0,20}\b(offer|bid)\b|\b(my|our|an)\s+(offer|bid)\s+(of|was|is|on|for)\b|\bnegotia(te|tes|ted|ting|tion|ble)\b|\b(lowest|best|final|minimum)\s+(price|offer)\b|\b(accept|take|settle for)\b.{0,20}\b(less|\d[\d,.]*)|\b(price|rent)\s+(reduction|drop)\b|\b(lower|reduce|bring down)\s+the\s+(price|rent)\b|\bdiscount\b/i,
  "contract terms":
    /\b(contracts?|clauses?|(tenancy|lease|rental|purchase|sales?) agreement|terms of the (lease|sale|tenancy|rental))\b/i,
  legal: /\b(legal(ly)?|lawsuit|solicitors?|attorneys?|liab(le|ility)|take (you|them) to court)\b/i,
};

/** Topics the workspace adds itself match as whole words. */
function matchesTopic(text: string, topic: string) {
  if (TOPIC_WORDS[topic.trim().toLowerCase()]?.test(text)) return true;
  const escaped = topic
    .trim()
    .toLowerCase()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return escaped.length > 0 && new RegExp(`\\b${escaped}`, "i").test(text);
}

export const asksForPerson = (text: string) => PERSON.test(text.replace(IDENTITY, " "));

/** Decides before any model call whether a person should handle the question. Privacy is checked first so it reaches the desk's flow. */
export function routeQuestion(question: string, sensitiveTopics: string[]): RouteReason | null {
  if (PRIVACY.test(question)) return "privacy";
  if (asksForPerson(question)) return "person_request";
  if (sensitiveTopics.some((topic) => matchesTopic(question, topic))) return "sensitive_topic";
  if (NEGATIVE.test(question)) return "negative_sentiment";
  return null;
}
