/**
 * The viewing step of a flow: which home, when, who for, and a clear yes before anything is booked. It works without
 * an AI service. What is on offer is kept in the run, so showing it again never looks into a calendar.
 */
import { timeWords, yesOrNo, type Act } from "@/lib/assistant/acts";
import { liveHome } from "@/lib/assistant/skills/homes";
import { readSpeaker, within, type Talk } from "@/lib/assistant/skills/talk";
import { listFreeTimes, viewingTime } from "@/lib/assistant/skills/viewings";
import { carryOut, titleOf } from "@/lib/assistant/tools";
import { workspaceDb } from "@/lib/db";
import { MOST_CARDS } from "@/lib/properties/cards";
import { publicFacts } from "@/lib/properties/public";
import {
  CONFIRM_DECLINED,
  FLOW_ASK_CONTACT,
  FLOW_ASK_NAME,
  FLOW_NO_TIMES,
  stringsFor,
  WIDGET_LANGUAGES,
} from "@/lib/support/widget-strings";

export type ViewingState = {
  stage: "home" | "time" | "name" | "contact" | "confirm";
  /** The homes to choose from; empty once there is only one. */ homes: { id: string; name: string }[];
  home: string | null;
  timeZone: string;
  times: string[];
  start: string | null;
};

type Line = { text: string } | { act: Act };
/** What the visitor hears next, and whether the step still waits, is done, or needs a person. */
export type ViewingTurn = { says: Line[] } & ({ state: ViewingState } | { end: "booked" | "person" });

const nobody = (): ViewingTurn => ({ says: [{ text: FLOW_NO_TIMES }], end: "person" });

/** Starts the step with the homes the visitor has seen. Read only. */
export async function offerViewing(workspaceId: string, ids: readonly string[], now = new Date()): Promise<ViewingTurn> {
  const db = workspaceDb(workspaceId);
  const found = await Promise.all([...new Set(ids)].slice(0, MOST_CARDS).map((id) => liveHome(db, id)));
  // Without an agent nobody could show it.
  const homes = found.flatMap((home) => (home?.assignedToId ? [{ id: home.id, name: titleOf(publicFacts(home)) }] : []));
  if (!homes.length) return nobody();
  if (homes.length === 1) return offerTimes(workspaceId, homes[0].id, now);
  return { says: [], state: { stage: "home", homes, home: null, timeZone: "UTC", times: [], start: null } };
}

async function offerTimes(workspaceId: string, id: string, now?: Date, taken = false): Promise<ViewingTurn> {
  const free = await listFreeTimes(workspaceId, { propertyId: id }, now);
  if (!free.found || !free.times.length) return nobody();
  const times = free.times.map((time) => time.toISOString());
  const act: Act = taken
    ? { kind: "viewing", state: "taken", others: true }
    : { kind: "viewing", state: "times", home: titleOf(free.home) };
  return { says: [{ act }], state: { stage: "time", homes: [], home: id, timeZone: free.timeZone, times, start: null } };
}

/** The visitor's words for something they pressed; null when it is not on offer. */
export function viewingChoice(state: ViewingState, optionId: string, language: string): string | null {
  const { language: known, strings } = stringsFor(language);
  if (state.stage === "home") return state.homes.find((home) => home.id === optionId)?.name ?? null;
  // Any moment may be asked for; whether the agent is free then is looked up.
  if (state.stage === "time")
    return Number.isNaN(Date.parse(optionId)) ? null : timeWords(new Date(optionId), state.timeZone, known);
  if (state.stage === "confirm") return optionId === "yes" ? strings.confirmYes : optionId === "no" ? strings.confirmNo : null;
  return null;
}

/** Writing the words of a button is the same as pressing it. */
export function viewingWritten(state: ViewingState, text: string): string | null {
  const wanted = text.trim().toLowerCase();
  if (state.stage === "home") return state.homes.find((home) => home.name.toLowerCase() === wanted)?.id ?? null;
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

/** Goes on with a choice, or with a name or contact detail that was just added to the conversation. */
export async function advanceViewing(talk: Talk, state: ViewingState, choice: string | null): Promise<ViewingTurn> {
  const { workspaceId, now } = talk;
  if (state.stage === "home") {
    await turnTo(talk, choice!);
    return offerTimes(workspaceId, choice!, now);
  }
  const home = state.home!;
  if (state.stage === "time") {
    const wanted = await viewingTime(workspaceId, home, { start: new Date(choice!) }, now);
    if (!wanted.found) return nobody();
    if (!wanted.free) return offerTimes(workspaceId, home, now, true);
    await turnTo(talk, home);
    return askNext(talk, { ...state, start: wanted.start.toISOString() });
  }
  if (state.stage !== "confirm") return askNext(talk, state);
  if (choice === "no") {
    const again = await offerTimes(workspaceId, home, now);
    return { ...again, says: [{ text: CONFIRM_DECLINED }, ...again.says] };
  }
  const { ok, act } = await carryOut(
    talk,
    { key: "book_viewing", values: { propertyId: home, start: state.start! } },
    { consentText: "", requestKey: "" },
  );
  if (ok) return { says: [{ act }], end: "booked" };
  if (act.kind === "viewing" && act.state === "taken") return offerTimes(workspaceId, home, now, true);
  return { says: [{ act }], end: "person" };
}

/** A name and one way to reach them, unless the conversation has them, and then the question to say yes to. */
async function askNext(talk: Talk, state: ViewingState): Promise<ViewingTurn> {
  const { name, email, phone } = await within(talk, (db) => readSpeaker(db, talk));
  if (!name) return { says: [{ text: FLOW_ASK_NAME }], state: { ...state, stage: "name" } };
  const contact = email || phone;
  if (!contact) return { says: [{ text: FLOW_ASK_CONTACT }], state: { ...state, stage: "contact" } };
  const home = await liveHome(workspaceDb(talk.workspaceId), state.home!);
  if (!home) return { says: [{ act: { kind: "viewing", state: "gone" } }], end: "person" };
  const { timeZone, start } = state;
  const act: Act = {
    ...{ kind: "viewing", state: "ask", home: titleOf(publicFacts(home)), start: start!, timeZone, name, contact },
  };
  return { says: [{ act }], state: { ...state, stage: "confirm" } };
}

/** The team sees the home they are talking about, and its agent is asked first. */
const turnTo = (talk: Talk, propertyId: string) =>
  workspaceDb(talk.workspaceId).supportTicket.updateMany({
    where: { id: talk.ticketId, visitorKey: talk.visitorKey },
    data: { propertyId },
  });
