/**
 * The valuation step of a flow: where the home is, when, who for, and a clear yes before anything is booked. It works
 * without an AI service. Where nobody values homes, the wish is still saved and a person is told.
 */
import { timeWords, yesOrNo, type Act } from "@/lib/assistant/acts";
import { readSpeaker, within, type Talk } from "@/lib/assistant/skills/talk";
import { listValuationTimes, saveValuationWish, valuationTime } from "@/lib/assistant/skills/valuations";
import { carryOut } from "@/lib/assistant/tools";
import { addressLine, hasValuers } from "@/lib/calendar/valuers";
import { workspaceDb } from "@/lib/db";
import {
  CONFIRM_DECLINED,
  FLOW_ASK_PLACE,
  FLOW_ASK_STREET,
  FLOW_VISIT_CONTACT,
  FLOW_VISIT_ELSEWHERE,
  FLOW_VISIT_NAME,
  FLOW_WISH_CONTACT,
  FLOW_WISH_NAME,
  FLOW_WISH_SAVED,
  stringsFor,
  WIDGET_LANGUAGES,
} from "@/lib/support/widget-strings";

export type ValuationState = {
  kind: "valuation";
  stage: "street" | "place" | "time" | "name" | "contact" | "confirm";
  street: string | null;
  place: string | null;
  /** Nobody visits this address: a name and a way to reach them are taken for a colleague. */ elsewhere?: true;
  timeZone: string;
  times: string[];
  start: string | null;
};

type Line = { text: string } | { act: Act };
/** What the visitor hears next, and whether the step still waits, is done, or needs a person. */
export type ValuationTurn = { says: Line[] } & ({ state: ValuationState } | { end: "booked" | "person" });

const nobody = (): ValuationTurn => ({ says: [{ act: { kind: "valuation", state: "none" } }], end: "person" });
const homeOf = (state: ValuationState) => ({ street: state.street!, place: state.place! });

/** A street has at least three characters and a place two, as the booking itself asks. */
export const SHORTEST = { street: 3, place: 2 } as const;

/** Starts the step by asking where the home is. Read only. */
export async function offerValuation(workspaceId: string): Promise<ValuationTurn> {
  if (!(await hasValuers(workspaceDb(workspaceId)))) return nobody();
  return {
    says: [{ text: FLOW_ASK_STREET }],
    state: { kind: "valuation", stage: "street", street: null, place: null, timeZone: "UTC", times: [], start: null },
  };
}

/** What the step asks at a stage where the visitor writes, so the team reads the question with the answer. */
export function valuationQuestion(state: ValuationState): string {
  if (state.stage === "street") return FLOW_ASK_STREET;
  if (state.stage === "place") return FLOW_ASK_PLACE;
  if (state.stage === "name") return state.elsewhere ? FLOW_WISH_NAME : FLOW_VISIT_NAME;
  return state.elsewhere ? FLOW_WISH_CONTACT : FLOW_VISIT_CONTACT;
}

async function offerTimes(talk: Talk, state: ValuationState, taken = false): Promise<ValuationTurn> {
  const free = await listValuationTimes(talk.workspaceId, homeOf(state), {}, talk.now);
  if (!free.found) {
    if (free.reason === "nobody") return nobody();
    const turn = await askNext(talk, { ...state, elsewhere: true });
    // Whoever is asked for a name hears first why no time is offered.
    return "state" in turn ? { ...turn, says: [{ text: FLOW_VISIT_ELSEWHERE }, ...turn.says] } : turn;
  }
  if (!free.times.length) return nobody();
  const times = free.times.map((time) => time.toISOString());
  const act: Act = taken
    ? { kind: "valuation", state: "taken", others: true }
    : { kind: "valuation", state: "times", address: addressLine(homeOf(state)) };
  return { says: [{ act }], state: { ...state, stage: "time", timeZone: free.timeZone, times, start: null } };
}

/** The visitor's words for something they pressed; null when it is not on offer. */
export function valuationChoice(state: ValuationState, optionId: string, language: string): string | null {
  const { language: known, strings } = stringsFor(language);
  // Any moment may be asked for; whether someone is free then is looked up.
  if (state.stage === "time")
    return Number.isNaN(Date.parse(optionId)) ? null : timeWords(new Date(optionId), state.timeZone, known);
  if (state.stage === "confirm") return optionId === "yes" ? strings.confirmYes : optionId === "no" ? strings.confirmNo : null;
  return null;
}

/** Writing the words of a button is the same as pressing it. */
export function valuationWritten(state: ValuationState, text: string): string | null {
  const wanted = text.trim().toLowerCase();
  if (state.stage === "time")
    return (
      state.times.find((time) =>
        WIDGET_LANGUAGES.some((language) => timeWords(time, state.timeZone, language).toLowerCase() === wanted),
      ) ?? null
    );
  if (state.stage !== "confirm") return null;
  const agreed = yesOrNo(text);
  return agreed === null ? null : agreed ? "yes" : "no";
}

/**
 * Goes on with what was written or pressed, or with a name or contact detail that was just added to the conversation.
 */
export async function advanceValuation(talk: Talk, state: ValuationState, choice: string | null): Promise<ValuationTurn> {
  if (state.stage === "street")
    return { says: [{ text: FLOW_ASK_PLACE }], state: { ...state, stage: "place", street: choice!.slice(0, 200) } };
  if (state.stage === "place") return offerTimes(talk, { ...state, place: choice!.slice(0, 200) });
  if (state.stage === "time") {
    const wanted = await valuationTime(talk.workspaceId, homeOf(state), { start: new Date(choice!) }, talk.now);
    if (!wanted.found) return offerTimes(talk, state);
    if (!wanted.free) return offerTimes(talk, state, true);
    return askNext(talk, { ...state, start: wanted.start.toISOString() });
  }
  if (state.stage !== "confirm") return askNext(talk, state);
  if (choice === "no") {
    const again = await offerTimes(talk, state);
    return { ...again, says: [{ text: CONFIRM_DECLINED }, ...again.says] };
  }
  const { ok, act } = await carryOut(
    talk,
    { key: "book_valuation", values: { ...homeOf(state), start: state.start! } },
    { consentText: "", requestKey: "" },
  );
  if (ok) return { says: [{ act }], end: "booked" };
  if (act.kind === "valuation" && act.state === "taken") return offerTimes(talk, state, true);
  return { says: [{ act }], end: "person" };
}

/** A name and one way to reach them, unless the conversation has them, and then the question to say yes to. */
async function askNext(talk: Talk, state: ValuationState): Promise<ValuationTurn> {
  const { name, email, phone } = await within(talk, (db) => readSpeaker(db, talk));
  if (!name) {
    const asking: ValuationState = { ...state, stage: "name" };
    return { says: [{ text: valuationQuestion(asking) }], state: asking };
  }
  const contact = email || phone;
  if (!contact) {
    const asking: ValuationState = { ...state, stage: "contact" };
    return { says: [{ text: valuationQuestion(asking) }], state: asking };
  }
  if (state.elsewhere) {
    const saved = await saveValuationWish(talk, homeOf(state));
    // Someone began to value homes there in the meantime: the times are offered after all.
    if (!saved.done && "reason" in saved && saved.reason === "bookable")
      return offerTimes(talk, { ...state, elsewhere: undefined });
    if (!saved.done) return { says: [{ act: { kind: "failed" } }], end: "person" };
    // With nothing asked, the visitor has not yet heard that no visit is on offer.
    const asked = state.stage === "name" || state.stage === "contact";
    return { says: [asked ? { text: FLOW_WISH_SAVED } : { act: { kind: "valuation", state: "outside" } }], end: "person" };
  }
  const { timeZone, start } = state;
  const act: Act = {
    ...{ kind: "valuation", state: "ask", address: addressLine(homeOf(state)), start: start!, timeZone, name, contact },
  };
  return { says: [{ act }], state: { ...state, stage: "confirm" } };
}
