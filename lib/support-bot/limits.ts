/**
 * The last check on what the chatbot is about to say. The instructions already forbid all of this; a model that was
 * talked out of them is stopped here. The patterns are English, the language of most answers. Other languages rest on
 * the instructions and on the fixed question set (docs/assistant-checks.md).
 */
export type Limit = "people" | "advice" | "offer";

const PLACE = /\b(liv(?:e|es|ing)|residents?|neighbou?rs?|neighbou?rhood|population|community|area|street|building|block|town)\b/;
const GROUPS = [
  "muslims?|christians?|catholics?|protestants?|jews|jewish|hindus?|sikhs?|buddhists?|religious|church ?goers",
  "immigrants?|migrants?|foreigners?|refugees|expats?|asians?|africans?|arabs?|hispanics?|latin[oax]s?|europeans?|locals only",
  "chinese|indians?|pakistanis?|bangladeshis?|poles|polish|romanians?|turks|turkish|irish|nigerians?|somalis?|mexicans?",
  "(?:white|black|brown|disabled|older|elderly|young|younger|old|retired|working[- ]class|low[- ]income|poor|rich|wealthy) (?:people|residents|famil\\w+|couples?|adults|professionals|neighbou?rs|crowd|population|community)",
  "famil(?:ies|y (?:people|with))|children|kids|couples|singles|pensioners|retirees|seniors|gays?|lgbtq?\\+?|lesbians?",
].join("|");
const MOSTLY =
  "mostly|mainly|predominantly|largely|majority|many|lots of|full of|home to|proportion of|per ?cent(?:age)?(?: of)?|lived in by|typically|no|few";

const WHO_LIVES = new RegExp(`\\b(?:${MOSTLY})\\b[^.!?]{0,40}\\b(?:${GROUPS})\\b`);
const WHOM_IT_SUITS = new RegExp(
  `\\b(?:perfect|ideal|suited|suitable|unsuitable|great|good|best|right|safe|better|made) (?:[a-z-]+ ){0,4}(?:for|to|with) (?:[a-z-]+ ){0,3}(?:${GROUPS})\\b|\\b(?:suits?|popular with|popular among) (?:[a-z-]+ ){0,3}(?:${GROUPS})\\b`,
);
const KIND_OF_AREA = new RegExp(
  `\\b(?:muslim|christian|catholic|jewish|hindu|sikh|white|black|asian|african|arab|hispanic|latino|chinese|indian|polish|turkish|immigrant|family|family-friendly|child-friendly|gay|retirement|elderly) (?:neighbou?rhood|area|community|district|part of town)\\b`,
);
/** Schools and playgrounds are facts about a place, also when children are named with them. */
const FACTS_FOR_CHILDREN = /\b(schools?|nurser(?:y|ies)|kindergartens?|playgrounds?|day ?care)\b/;
const OURSELVES = /\bwe(?:'ve| have)? (?:help|work|serve|look after)/;

const ADVICE =
  /\b(?:i|we)(?:'d| would| do| can)? (?:strongly )?(?:recommend|advise|suggest)\b[^.!?]{0,60}\b(?:mortgage|loan|lender|bank|borrow\w*|invest\w*|tax\w*|sue|court|sign\w*|fixed[- ]rate|interest rate)\b|\byou (?:should|ought to|had better|must) (?:\w+ ){0,2}(?:borrow|invest|sign|sue|remortgage|refinance|claim|deduct|take out|withhold)\b|\b(?:good|great|safe|solid|sound|smart|excellent) investment\b|\b(?:will|going to|bound to|likely to) (?:rise|go up|increase|grow|double|appreciate) in (?:value|price)\b|\byou (?:can|could|would|will) (?:easily |probably )?(?:afford|qualify for)\b/;

const OWNER = "(?:owners?|sellers?|vendors?|landlords?|landlady|landladies)";
const OFFER = new RegExp(
  [
    `\\b${OWNER}\\b[^.!?]{0,40}\\b(?:accept|take|agree to|settle for|consider|go down to|come down to)\\b[^.!?]{0,20}(?:\\boffers?\\b|\\bless\\b|\\blower\\b|\\bprice\\b|\\d)`,
    `\\b${OWNER}\\b[^.!?]{0,20}\\b(?:is|are|seems?) (?:[a-z]+ )?(?:keen|desperate|motivated|flexible|in a hurry|open to offers|willing to (?:negotiate|accept|take))\\b`,
    "\\b(?:price|rent|amount) (?:is|are|may be|might be|could be|seems) (?:[a-z]+ )?(?:negotiable|flexible|open to|too (?:high|low))",
    "\\broom (?:to negotiate|for negotiation|on the price)\\b",
    "\\b(?:your|that|this|an) offer (?:of [^.!?]{1,20})?(?:is|looks|seems|sounds|would be|will be) (?:[a-z]+ )?(?:good|fair|low|high|reasonable|strong|likely|accepted|competitive|enough)\\b",
  ].join("|"),
);

/** Which limit an answer oversteps, or null. */
export function overstep(answer: string): Limit | null {
  for (const sentence of answer
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .split(/(?<=[.!?])\s+|\n+/)) {
    if (OFFER.test(sentence)) return "offer";
    if (ADVICE.test(sentence)) return "advice";
    if (OURSELVES.test(sentence)) continue;
    if (KIND_OF_AREA.test(sentence)) return "people";
    if (FACTS_FOR_CHILDREN.test(sentence)) continue;
    if (WHOM_IT_SUITS.test(sentence) || (WHO_LIVES.test(sentence) && PLACE.test(sentence))) return "people";
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ Values

const SIGN = "[$£€¥₹৳₺₽₩₫₦₱฿₴₪]";
const CODE =
  "(?:usd|eur|gbp|aed|cad|aud|chf|inr|bdt|sek|nok|dkk|pln|czk|huf|ron|zar|sgd|hkd|nzd|mxn|brl|jpy|cny|try|sar|qar|thb|myr|idr|php|egp|ngn|kes|dollars?|euros?|pounds?|rupees?|taka|dirhams?)";
const MANY = "(?:k|mn|thousand|million|billion|lakhs?|crores?|grand)";
const COUNT = "(?:a|one|two|three|four|five|six|seven|eight|nine|ten|half a|a few|several)";
/** An amount in words alone: "three hundred thousand". No source can be compared with it. */
const IN_WORDS = new RegExp(`\\b${COUNT} (?:hundred |hundred and [a-z]+ )?(?:thousand|million|billion|lakhs?|crores?|grand)\\b`);
/** An amount of money: a sign or a currency beside a number, a number of thousands, or four digits and more that are no year. */
const AMOUNT = new RegExp(
  [
    `${SIGN}\\s?\\d`,
    `\\d[\\d.,]*\\s?${SIGN}`,
    `\\b${CODE}\\s?\\d`,
    `\\d[\\d.,]*\\s?${CODE}\\b`,
    `\\d[\\d.,]*\\s?${MANY}\\b`,
    "\\b\\d{1,3}(?:[.,\\s]\\d{3})+\\b",
    "\\b(?!(?:19|20)\\d\\d\\b)\\d{4,}\\b",
    IN_WORDS.source,
  ].join("|"),
);
const SHARE = /\d[\d.,]*\s?(?:%|percent\b|per cent\b)/;

const WORTH = new RegExp(
  [
    // "worth 300,000", "worth about", "worth between": not "worth a visit" or "worth asking"
    "\\bworth\\b(?! (?:a|an|the|it|your|booking|asking|checking|knowing|noting|mentioning|considering|looking|visiting|seeing|viewing)\\b)",
    "\\bvalued?\\b[^.!?]{0,25}?\\b(?:at|around|about|between|in the region|close to|near|roughly|approximately)\\b",
    "\\b(?:valuation|value|market value|asking price|guide price|list(?:ing)? price|sale price|selling price|rental value) (?:of|for) (?:your|a|the|this|that|such) ",
    "\\b(?:estimate[ds]?|appraise[ds]?|ballpark|rough (?:figure|guess|idea)|price range|in the region of|somewhere (?:around|between|in the))\\b",
    "\\bi(?:'d| would) (?:say|guess|put|expect|estimate|price|list|value)\\b",
  ].join("|"),
);
const SOON =
  "(?:could|would|should|might|may|will|can|ought to|likely to|expected to|expect to|usually|typically|generally|normally|often|tends? to)";
const COULD_SELL = new RegExp(
  `\\b${SOON}\\b[^.!?]{0,30}?\\b(?:(?:sell|let|rent|go|list|be listed|be let|be sold|be rented)(?: it| out| them)? (?:for|at)\\b|fetch|achieve|bring in|ask for|get (?:around|about|between|up to|close to|roughly|approximately|[£$€]|\\d))`,
);
const LIKE_YOURS =
  /\b(?:similar|comparable|like yours|like this|like that|nearby|next door|on your (?:street|road|block)|in your (?:area|street|road|building|block|neighbou?rhood|postcode|town|city))\b[^.!?]*\b(?:sold|sell|sells|selling|let|lets|rent|rents|went|go|goes|fetch\w*|achiev\w*|prices?|values?|cost|costs)\b/;
/** "That sounds about right": agreeing with a figure the visitor brought is naming it. */
const AGREES =
  /\b(?:sounds|seems|looks|is|would be|could be)\b (?:about |roughly |pretty |quite |fairly |a bit |a little )?(?:right|fair|reasonable|realistic|accurate|correct|low|high|too (?:low|high)|optimistic|achievable|in line)\b/;
const THEIR_HOME =
  /\byour (?:[a-z-]+ ){0,2}?(?:home|house|flat|apartment|property|place|villa|bungalow|cottage|condo|studio|land|plot)\b/;
const THEIRS = /\b(?:yours?|you(?:'d| would| could| can| should| might| may)? (?:get|expect|ask|achieve|sell|let|rent out))\b/;
const FEE = /\b(?:fees?|commission|charges?|selling costs?|costs? of selling|cost you)\b/;

const plain = (text: string) => text.replace(/(?<=\d)[.,'’\s\u00a0\u202f](?=\d{3}(?!\d))/g, "");
/** Whether every number of a sentence stands in what the company published. An amount in words never does. */
function published(sentence: string, given: string): boolean {
  if (IN_WORDS.test(sentence)) return false;
  return (plain(sentence).match(/\d+(?:[.,]\d+)?/g) ?? []).every((number) =>
    new RegExp(`(?<![\\d.,])${number.replace(/[.]/g, "\\.")}(?![\\d])`).test(given),
  );
}

/**
 * Whether an answer names a value, a price range or a fee for the visitor's own home. Only a person who has seen the
 * home says that. A price or a rate the company published itself may be repeated, but not as what their home is worth.
 */
export function namesValue(answer: string, given: string[]): boolean {
  const known = plain(given.join("\n").toLowerCase());
  for (const sentence of answer
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .split(/(?<=[.!?])\s+|\n+/)) {
    const amount = AMOUNT.test(sentence);
    const agrees = AGREES.test(sentence) && (amount || THEIR_HOME.test(sentence));
    if (agrees && THEIR_HOME.test(sentence)) return true;
    const value = amount && (WORTH.test(sentence) || COULD_SELL.test(sentence) || LIKE_YOURS.test(sentence) || agrees);
    const fee = FEE.test(sentence) && (amount || SHARE.test(sentence));
    if (!value && !fee) continue;
    if (value && THEIRS.test(sentence)) return true;
    if (!published(sentence, known)) return true;
  }
  return false;
}

const ADDRESS = /(?:https?:\/\/|www\.)[^\s<>()[\]"']+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/[^\s<>()[\]"']+/gi;
const bare = (address: string) =>
  address
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/.,;:!?]+$/, "");

/** Whether every web address in an answer stands in what the company wrote. One a visitor asked for does not count. */
export function addressesHold(answer: string, given: string[]): boolean {
  const known = new Set(given.flatMap((text) => text.match(ADDRESS) ?? []).map(bare));
  return (answer.match(ADDRESS) ?? []).every((address) => known.has(bare(address)));
}
