// Browser safe.
export const EVENT_TYPES = ["VIEWING", "VALUATION", "OPEN_HOUSE", "MEETING"] as const;
/** Used in the name an event gets by itself, and in emails. */
export const EVENT_WORDS: Record<(typeof EVENT_TYPES)[number], string> = {
  VIEWING: "Viewing",
  VALUATION: "Valuation",
  OPEN_HOUSE: "Open house",
  MEETING: "Meeting",
};
export const CALL_RESULTS = ["answered", "no_answer", "voicemail", "busy", "wrong_number"] as const;
export const PRIORITIES = ["LOW", "NORMAL", "HIGH"] as const;
