// Runs published flows in real conversations. It decides and records; the chat pipeline does what it asks for next.
import type { Prisma } from "@prisma/client";
import { actWords, type Act } from "@/lib/assistant/acts";
import { searchProperties } from "@/lib/assistant/skills/homes";
import { personIn } from "@/lib/assistant/skills/people";
import { within, type Talk } from "@/lib/assistant/skills/talk";
import { workspaceDb } from "@/lib/db";
import { propertyCards, propertyOfPage, type PropertyCard } from "@/lib/properties/cards";
import { toInternational } from "@/lib/records/values";
import { asksForPerson } from "@/lib/support-bot/routing";
import { queueConversationAlert } from "@/lib/support/conversation-alert-queue";
import { setEarlyTyping } from "@/lib/support/early-typing";
import { findPlaceholder } from "@/lib/support/placeholders";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { appendMessage, createTicket, setPriority, setTags } from "@/lib/support/tickets";
import { pathAllowed } from "@/lib/support/widget";
import {
  FLOW_ASK_CONTACT,
  FLOW_ASK_NAME,
  FLOW_ASK_PLACE,
  FLOW_ASK_STREET,
  FLOW_NO_HOMES,
  WIDGET_STRINGS,
} from "@/lib/support/widget-strings";
import { definitionSchema, type Definition, type Detail, type HomesStep } from "./definition";
import { after, answer, choose, isEmail, isName, locate, optionNamed, start } from "./engine";
import type { Outcome, Turn, WaitingStep } from "./engine";
import { endRun, type Contact, type RunEntry, type RunState } from "./record";
import { advanceValuation, offerValuation, SHORTEST, valuationChoice, valuationQuestion, valuationWritten } from "./valuation";
import type { ValuationState, ValuationTurn } from "./valuation";
import { advanceViewing, offerViewing, viewingChoice, viewingWritten } from "./viewing";
import type { ViewingState, ViewingTurn } from "./viewing";

/** Where a step that books a visit stands: a viewing of a home on offer, or a valuation of the visitor's own. */
type Visit = ViewingState | ValuationState;
const valued = (visit: Visit): visit is ValuationState => "kind" in visit;

export const FLOW_TAG = "flow";
/** The button offered beside every flow step, whatever the flow says. */
export const ASK_PERSON = "person:ask";
const PERSON_LINE = "Talk to a person";
const TO_PERSON: Outcome = { end: "HANDED", step: { id: ASK_PERSON, type: "person" } };

export class FlowError extends Error {
  constructor(
    readonly code: "invalid_email" | "invalid_phone" | "invalid_contact" | "flow_changed",
    message: string,
  ) {
    super(message);
    this.name = "FlowError";
  }
}
const changed = () => new FlowError("flow_changed", "This step is no longer open.");
const REFUSED = {
  email: ["invalid_email", "Enter a valid email address"],
  phone: ["invalid_phone", "Enter a valid phone number"],
  contact: ["invalid_contact", "Enter a valid email address or phone number"],
} as const;
const refused = (kind: keyof typeof REFUSED) => {
  const [code, message] = REFUSED[kind];
  return new FlowError(code, message);
};

export type FlowArticle = { title: string; slug: string };
export type FlowSaid = { text: string; article?: FlowArticle; homes?: PropertyCard[]; act?: Act };
export type FlowWaiting = { stepId: string } & (
  | { kind: "buttons"; options: { id: string; label: string }[] }
  | { kind: "ask"; detail: Detail | "contact" }
  | { kind: "times"; timeZone: string; times: string[] }
  | { kind: "confirm" }
);
export type FlowOpening = { flowId: string; versionId: string; says: FlowSaid[]; waiting: FlowWaiting | null };

/**
 * What the chat does after the flow's part: wait for the visitor, nothing more, hand to a person, let the bot answer,
 * or treat the message as an ordinary one.
 */
export type FlowStep = { ticketId: string; email?: string } & (
  | { then: "wait" | "done" | "person" }
  | { then: "bot"; question: string }
  | { then: "normal"; /** The visitor's message is already in the conversation. */ stored: boolean }
);

export type Requester = {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  page?: string | null;
  propertyId?: string | null;
  visitorId?: string | null;
};

type Live = { flowId: string; versionId: string; name: string; definition: Definition };

async function liveFlows(tenant: Tenant): Promise<Live[]> {
  const db = workspaceDb(tenant.workspaceId);
  const flows = await db.supportFlow.findMany({
    where: { ...tenantWhere(tenant), enabled: true, publishedVersionId: { not: null } },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, name: true, publishedVersionId: true },
  });
  if (!flows.length) return [];
  const versions = await db.supportFlowVersion.findMany({
    where: { ...tenantWhere(tenant), id: { in: flows.map((f) => f.publishedVersionId as string) } },
    select: { id: true, definition: true },
  });
  const byId = new Map(versions.map((v) => [v.id, v.definition]));
  return flows.flatMap((flow) => {
    const definition = definitionSchema.safeParse(byId.get(flow.publishedVersionId as string));
    return definition.success
      ? [{ flowId: flow.id, versionId: flow.publishedVersionId as string, name: flow.name, definition: definition.data }]
      : [];
  });
}

const escaped = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Whole words only, so a flow listening for "hi" does not start on "this". */
const mentions = (message: string, words: string[]) =>
  words.some((word) => new RegExp(`(^|[^\\p{L}\\p{N}])${escaped(word)}($|[^\\p{L}\\p{N}])`, "iu").test(message));

/**
 * The first flow that fits, in the order the manager set. Without a message it is the one whose first lines a visitor
 * sees before writing, which a flow that waits for words cannot be.
 */
const fitting = (flows: Live[], path: string | null, message: string | null = null) =>
  flows.find(({ definition: { trigger } }) => {
    if (trigger.type === "new") return true;
    if (trigger.type === "words") return message !== null && mentions(message, trigger.values);
    return path !== null && trigger.values.length > 0 && pathAllowed(path, trigger.values);
  }) ?? null;

// ------------------------------------------------------------------------------------------------ What a turn says

type Line = { text: string; article?: FlowArticle; homes?: string[]; act?: Act };
/** A turn with everything looked up: what is said, which homes were shown, and where the flow stands after it. */
type Played = { lines: Line[]; homes: string[]; viewing?: Visit; outcome: Outcome };

const inEnglish = (said: { text: string } | { act: Act }): Line =>
  "act" in said ? { text: actWords(said.act, WIDGET_STRINGS.en, "en"), act: said.act } : said;

/** Homes that fit everything the step names. Close ones are not shown: nobody is there to say what differs. */
async function homesFor(tenant: Tenant, step: HomesStep): Promise<string[]> {
  const { purpose, area, bedrooms, maxPrice } = step;
  const found = await searchProperties(
    tenant.workspaceId,
    { purpose, places: area ? [area] : [], bedroomsMin: bedrooms, priceMax: maxPrice },
    { landmarks: false },
  );
  return found.exact ? found.homes.map(({ home }) => home.id) : [];
}

/** Articles resolved to what visitors can read now; one taken down or unfinished since is left out rather than linked. */
async function articlesOf(tenant: Tenant, turn: Turn): Promise<Map<string, FlowArticle>> {
  const ids = turn.says.flatMap((say) => ("articleId" in say ? [say.articleId] : []));
  if (!ids.length) return new Map();
  const found = await workspaceDb(tenant.workspaceId).helpArticle.findMany({
    where: { ...tenantWhere(tenant), id: { in: ids }, status: "PUBLISHED" },
    select: { id: true, title: true, slug: true, body: true },
  });
  const ready = found.filter((article) => !findPlaceholder(article.title, article.body));
  return new Map(ready.map(({ id, title, slug }) => [id, { title, slug }]));
}

/** Read only. `seen` are the homes shown before this turn, `page` the home the visitor is looking at. */
async function play(tenant: Tenant, turn: Turn, seen: string[], page: string | null): Promise<Played> {
  const articles = await articlesOf(tenant, turn);
  const lines: Line[] = [];
  let homes = seen;
  for (const say of turn.says) {
    if ("text" in say) lines.push({ text: say.text });
    else if ("homes" in say) {
      const shown = await homesFor(tenant, say.homes);
      if (shown.length) homes = shown;
      lines.push(shown.length ? { text: say.homes.text, homes: shown } : { text: FLOW_NO_HOMES });
    } else {
      const article = articles.get(say.articleId);
      if (article) lines.push({ text: `Shared article: ${article.title}`, article });
    }
  }
  const { outcome } = turn;
  const step = "waiting" in outcome ? outcome.waiting : null;
  if (step?.type !== "viewing" && step?.type !== "valuation") return { lines, homes, outcome };
  const offered =
    step.type === "viewing"
      ? await offerViewing(tenant.workspaceId, homes.length ? homes : page ? [page] : [])
      : await offerValuation(tenant.workspaceId);
  const says = offered.says.map(inEnglish);
  if ("state" in offered) return { lines: [...lines, ...says], homes, viewing: offered.state, outcome };
  // With nothing to offer, the step's own line, asking when they would like to come, is left out.
  return { lines: [...lines.slice(0, -1), ...says], homes, outcome: TO_PERSON };
}

function waitingAt(step: WaitingStep, viewing?: Visit): FlowWaiting | null {
  const stepId = step.id;
  if (step.type === "buttons") return { stepId, kind: "buttons", options: step.options.map(({ id, label }) => ({ id, label })) };
  if (step.type === "ask") return { stepId, kind: "ask", detail: step.detail };
  if (!viewing) return null;
  if (viewing.stage === "home")
    return { stepId, kind: "buttons", options: viewing.homes.map(({ id, name }) => ({ id, label: name })) };
  const { stage, timeZone, times } = viewing;
  if (stage === "time") return { stepId, kind: "times", timeZone, times };
  if (stage === "confirm") return { stepId, kind: "confirm" };
  return { stepId, kind: "ask", detail: stage === "street" || stage === "place" ? "answer" : stage };
}

const waitingIn = ({ outcome, viewing }: Played) => ("waiting" in outcome ? waitingAt(outcome.waiting, viewing) : null);

/** Read only: what to show before the visitor has done anything. Nothing is created by looking. */
export async function flowOpening(tenant: Tenant, path: string | null): Promise<FlowOpening | null> {
  const flow = fitting(await liveFlows(tenant), path);
  if (!flow) return null;
  const db = workspaceDb(tenant.workspaceId);
  const played = await play(tenant, start(flow.definition), [], await propertyOfPage(db, path));
  const cards = await propertyCards(
    db,
    played.lines.flatMap((line) => line.homes ?? []),
  );
  const says = played.lines.map(({ homes, ...line }): FlowSaid => ({
    ...line,
    ...(homes && { homes: homes.flatMap((id) => cards.get(id) ?? []) }),
  }));
  return { flowId: flow.flowId, versionId: flow.versionId, says, waiting: waitingIn(played) };
}

// ------------------------------------------------------------------------------------------------ What a run records

async function sayAll(talk: Talk, name: string, lines: Line[]) {
  for (const { text, article, homes, act } of lines) {
    await appendMessage(talk, talk.ticketId, {
      authorType: "SYSTEM",
      body: text,
      attachments: { flow: { name, ...(article && { article }) }, ...(act && { act }) },
      propertyIds: homes,
    });
  }
}

const visitorSays = (talk: Talk, body: string) => appendMessage(talk, talk.ticketId, { authorType: "VISITOR", body });

const talkIn = (tenant: Tenant, visitorKey: string, ticketId: string): Talk => ({
  ...{ workspaceId: tenant.workspaceId, websiteId: tenant.websiteId, channel: "chat", ticketId, visitorKey },
  actor: { kind: "VISITOR", id: null, name: "Chat flow" },
});

async function openConversation(
  tenant: Tenant,
  visitorKey: string,
  flow: Live,
  subject: string,
  requester: Requester | undefined,
): Promise<{ talk: Talk; state: RunState }> {
  const db = workspaceDb(tenant.workspaceId);
  const visitor = await db.supportVisitor.findFirst({
    where: { ...tenantWhere(tenant), tickets: { some: { visitorKey } } },
    orderBy: { createdAt: "desc" },
    select: { id: true, email: true, name: true },
  });
  const ticket = await createTicket(tenant, {
    subject: subject.replace(/\s+/g, " ").slice(0, 80),
    channel: "CHAT",
    visitorKey,
    visitorId: requester?.visitorId ?? visitor?.id ?? null,
    requesterPhone: requester?.phone ?? null,
    page: requester?.page ?? null,
    propertyId: requester?.propertyId ?? null,
    requesterEmail: requester?.email ?? visitor?.email ?? null,
    requesterName: requester?.name ?? visitor?.name ?? null,
    tags: [FLOW_TAG],
  });
  const state: RunState = { name: flow.name, at: null, log: [], opened: null };
  await db.supportFlowRun.create({
    data: {
      ...tenantWhere(tenant),
      flowId: flow.flowId,
      versionId: flow.versionId,
      ticketId: ticket.id,
      state: state as unknown as Prisma.InputJsonValue,
    },
  });
  await setEarlyTyping(tenant, visitorKey, false);
  await queueConversationAlert(tenant, ticket.id, "new");
  return { talk: talkIn(tenant, visitorKey, ticket.id), state };
}

const save = (talk: Talk, state: RunState) =>
  workspaceDb(talk.workspaceId).supportFlowRun.updateMany({
    where: { ticketId: talk.ticketId, ...tenantWhere(talk), status: "RUNNING" },
    data: { state: state as unknown as Prisma.InputJsonValue },
  });

/** Says what comes next in the flow and moves the run to where that ends. */
async function settle(talk: Talk, state: RunState, turn: Turn): Promise<FlowStep> {
  const ticket = await workspaceDb(talk.workspaceId).supportTicket.findFirst({
    where: { id: talk.ticketId, ...tenantWhere(talk) },
    select: { propertyId: true },
  });
  const played = await play(talk, turn, state.homes ?? [], ticket?.propertyId ?? null);
  await sayAll(talk, state.name, played.lines);
  return land(talk, { ...state, homes: played.homes, viewing: played.viewing }, played.outcome);
}

async function land(talk: Talk, state: RunState, outcome: Outcome): Promise<FlowStep> {
  const { ticketId } = talk;
  const db = workspaceDb(talk.workspaceId);
  if ("waiting" in outcome) {
    await save(talk, { ...state, at: outcome.waiting.id });
    return { ticketId, then: "wait" };
  }
  await save(talk, { ...state, at: null, viewing: undefined });
  if (outcome.end === "HANDED") {
    const { priority, tag } = outcome.step;
    if (priority) await setPriority(talk, ticketId, priority);
    if (tag?.trim()) {
      const ticket = await db.supportTicket.findFirst({
        where: { id: ticketId, ...tenantWhere(talk) },
        select: { tags: true },
      });
      await setTags(talk, ticketId, [...(ticket?.tags ?? []), tag]);
    }
  }
  await endRun(db, ticketId, outcome.end === "HANDED" ? "HANDED" : "FINISHED");
  if (outcome.end === "HANDED") return { ticketId, then: "person" };
  if (outcome.end === "FINISHED") return { ticketId, then: "done" };
  // The bot answers the last thing the visitor put in their own words, else what they chose.
  // Where their home is was the answer to a question of the flow, not something to answer.
  const written = [...state.log]
    .reverse()
    .find((entry) => "answered" in entry && !entry.detail && entry.asked !== FLOW_ASK_STREET && entry.asked !== FLOW_ASK_PLACE);
  const chosen = [...state.log].reverse().find((entry) => "chose" in entry);
  return {
    ticketId,
    then: "bot",
    question:
      (written && "answered" in written ? written.answered : null) ??
      state.opened ??
      (chosen && "chose" in chosen ? chosen.chose : ""),
  };
}

// ------------------------------------------------------------------------------------------------ What a visitor answers

type Given = Partial<Record<Contact, string>>;
/** A press or a text, read at the step the run waits at. `said` is the visitor's message when they wrote none. */
type Reply = { said?: string; entry: RunEntry; given?: Given } & ({ turn: Turn } | { choice: string | null });

function pressed(
  definition: Definition,
  step: WaitingStep,
  viewing: Visit | undefined,
  optionId: string,
  language?: string | null,
): Reply | null {
  if (optionId === ASK_PERSON)
    return { said: PERSON_LINE, entry: { chose: PERSON_LINE }, turn: { says: [], outcome: TO_PERSON } };
  if (step.type !== "viewing" && step.type !== "valuation") {
    const result = choose(definition, step.id, optionId);
    return result && { said: result.label, entry: { chose: result.label }, turn: result.turn };
  }
  if (!viewing) return null;
  const words = (inLanguage: string) =>
    valued(viewing) ? valuationChoice(viewing, optionId, inLanguage) : viewingChoice(viewing, optionId, inLanguage);
  const said = words(language ?? "en");
  return said ? { said, entry: { chose: words("en")! }, choice: optionId } : null;
}

const isQuestion = (text: string) => /[?？]/.test(text);
const wantsPerson = (text: string) =>
  asksForPerson(text) || Object.values(WIDGET_STRINGS).some(({ person }) => person.toLowerCase() === text.trim().toLowerCase());

/**
 * What a text means at this step: the words of a button press it, and a question of the flow takes it as the answer.
 * Null when it is something else, which the chatbot or the team answers while the step stays open.
 */
async function written(
  tenant: Tenant,
  definition: Definition,
  step: WaitingStep,
  viewing: Visit | undefined,
  text: string,
): Promise<Reply | null> {
  const country = async () =>
    (await workspaceDb(tenant.workspaceId).workspace.findFirstOrThrow({ select: { country: true } })).country;
  if (step.type === "buttons") {
    const option = optionNamed(step, text);
    if (option) return pressed(definition, step, viewing, option.id);
  }
  // Before anything else is made of it: "a person please" is not a name, nor the answer to the question at hand.
  if (wantsPerson(text)) return pressed(definition, step, viewing, ASK_PERSON);
  if (step.type === "buttons") return null;
  if (step.type === "ask") {
    const inCountry = step.detail === "phone" ? await country() : null;
    const result = answer(definition, step.id, text, (value) => toInternational(value, inCountry!));
    if (!result) throw changed();
    if ("invalid" in result) {
      // Whoever asks something back wants an answer, not a remark about their address.
      if (result.invalid === "name" || isQuestion(text)) return null;
      throw refused(result.invalid);
    }
    const { question: asked, value: answered, turn } = result;
    if (step.detail === "answer") return { entry: { asked, answered }, turn };
    return { entry: { asked, answered, detail: step.detail }, given: { [step.detail]: answered }, turn };
  }
  if (!viewing) return null;
  const answered = text.trim();
  if (valued(viewing) && (viewing.stage === "street" || viewing.stage === "place")) {
    // Whoever asks something back is answered first, and the question of the step stays open.
    if (isQuestion(text) || answered.length < SHORTEST[viewing.stage]) return null;
    return { entry: { asked: valuationQuestion(viewing), answered }, choice: answered };
  }
  if (viewing.stage === "name") {
    const asked = valued(viewing) ? valuationQuestion(viewing) : FLOW_ASK_NAME;
    return isName(text) ? { entry: { asked, answered, detail: "name" }, given: { name: answered }, choice: null } : null;
  }
  if (viewing.stage === "contact") {
    const asked = valued(viewing) ? valuationQuestion(viewing) : FLOW_ASK_CONTACT;
    const email = isEmail(text) ? answered.toLowerCase() : null;
    const phone = email ? null : toInternational(answered, await country());
    if (email) return { entry: { asked, answered: email, detail: "email" }, given: { email }, choice: null };
    if (phone) return { entry: { asked, answered: phone, detail: "phone" }, given: { phone }, choice: null };
    if (isQuestion(text)) return null;
    throw refused("contact");
  }
  const choice = valued(viewing) ? valuationWritten(viewing, text) : viewingWritten(viewing, text);
  return choice ? { ...pressed(definition, step, viewing, choice)!, choice } : null;
}

/** Records the reply and goes on. The visitor's own message is already in the conversation. */
async function goOn(talk: Talk, definition: Definition, before: RunState, reply: Reply): Promise<FlowStep> {
  let state: RunState = { ...before, log: [...before.log, reply.entry] };
  const { given } = reply;
  if (given)
    await workspaceDb(talk.workspaceId).supportTicket.updateMany({
      where: { id: talk.ticketId, ...tenantWhere(talk) },
      data: { requesterName: given.name, requesterEmail: given.email, requesterPhone: given.phone },
    });
  if ("asked" in reply.entry && (await keepLead(talk, state))) state = { ...state, lead: true };
  const next =
    "turn" in reply
      ? await settle(talk, state, reply.turn)
      : await settleViewing(talk, definition, state, await advance(talk, before.viewing!, reply.choice));
  return { ...next, ...(given?.email && { email: given.email }) };
}

const advance = (talk: Talk, visit: Visit, choice: string | null): Promise<ViewingTurn | ValuationTurn> =>
  valued(visit) ? advanceValuation(talk, visit, choice) : advanceViewing(talk, visit, choice);

async function settleViewing(
  talk: Talk,
  definition: Definition,
  state: RunState,
  turn: ViewingTurn | ValuationTurn,
): Promise<FlowStep> {
  await sayAll(talk, state.name, turn.says.map(inEnglish));
  if ("state" in turn) {
    await save(talk, { ...state, viewing: turn.state });
    return { ticketId: talk.ticketId, then: "wait" };
  }
  const rest = { ...state, viewing: undefined };
  if (turn.end === "person") return land(talk, rest, TO_PERSON);
  // Booking saves a lead too when the conversation knew how to reach them and the flow never had to ask.
  const lead = rest.lead || (await keepLead(talk, rest)) || undefined;
  return settle(talk, { ...rest, lead, booked: true }, after(definition, state.at!)!);
}

/** Whoever leaves an address or a number in a flow is a lead, and what else they answered belongs to it. */
async function keepLead(talk: Talk, state: RunState): Promise<boolean> {
  const reachable = state.log.some((entry) => "asked" in entry && (entry.detail === "email" || entry.detail === "phone"));
  const told = state.log.flatMap((entry) => ("asked" in entry && !entry.detail ? [`${entry.asked} ${entry.answered}`] : []));
  try {
    const ticket = await workspaceDb(talk.workspaceId).supportTicket.findFirst({
      where: { id: talk.ticketId, ...tenantWhere(talk) },
      select: { leadId: true },
    });
    if (!reachable && !ticket?.leadId) return false;
    const message = told.join("\n").slice(0, 2_000);
    const found = await within(talk, (db) => personIn(db, talk, { message }, { nameless: true }));
    return found.done && found.person.type === "lead";
  } catch (error) {
    // The answers stand in the conversation; the visitor goes on.
    console.error(`[support-flows] no lead saved for ${talk.ticketId}`, error instanceof Error ? error.message : error);
    return false;
  }
}

// ------------------------------------------------------------------------------------------------ A running conversation

async function runningRun(tenant: Tenant, ticketId: string) {
  const db = workspaceDb(tenant.workspaceId);
  const run = await db.supportFlowRun.findFirst({
    where: { ticketId, status: "RUNNING", ...tenantWhere(tenant) },
    include: { version: { select: { definition: true } } },
  });
  if (!run) return null;
  const definition = definitionSchema.safeParse(run.version.definition);
  if (!definition.success) return null;
  const state = run.state as unknown as RunState;
  const step = state.at ? locate(definition.data.steps, state.at)?.step : null;
  if (step?.type !== "buttons" && step?.type !== "ask" && step?.type !== "viewing" && step?.type !== "valuation") return null;
  return { id: run.id, updatedAt: run.updatedAt, ticketId, definition: definition.data, state, step };
}

/** Two presses of the same step must not both run it: the first to touch the run wins. */
async function claim(tenant: Tenant, run: { id: string; updatedAt: Date }) {
  const { count } = await workspaceDb(tenant.workspaceId).supportFlowRun.updateMany({
    where: { id: run.id, status: "RUNNING", updatedAt: run.updatedAt },
    data: { updatedAt: new Date(Math.max(Date.now(), run.updatedAt.getTime() + 1)) },
  });
  if (!count) throw changed();
}

/** What a running conversation is waiting for, so the chat window can offer it again after a reload. */
export async function flowWaiting(tenant: Tenant, ticketId: string): Promise<FlowWaiting | null> {
  const run = await runningRun(tenant, ticketId);
  return run && waitingAt(run.step, run.state.viewing);
}

/** Free text in a conversation a flow is running in. Null when no flow is running. */
export async function flowText(tenant: Tenant, visitorKey: string, ticketId: string, text: string): Promise<FlowStep | null> {
  const run = await runningRun(tenant, ticketId);
  if (!run) return null;
  const reply = await written(tenant, run.definition, run.step, run.state.viewing, text);
  if (!reply) return { ticketId, then: "normal", stored: false };
  await claim(tenant, run);
  const talk = talkIn(tenant, visitorKey, ticketId);
  await visitorSays(talk, text);
  return goOn(talk, run.definition, run.state, reply);
}

/** The first message of a new conversation. Null when no flow applies, and the chat carries on as it would without flows. */
export async function flowFirstMessage(
  tenant: Tenant,
  visitorKey: string,
  text: string,
  input: { path: string | null; requester?: Requester },
): Promise<FlowStep | null> {
  const flows = await liveFlows(tenant);
  if (!flows.length) return null;
  const flow = fitting(flows, input.path, text);
  if (!flow) return null;
  if (flow.definition.trigger.type === "words") {
    const { talk, state } = await openConversation(tenant, visitorKey, flow, text, input.requester);
    await visitorSays(talk, text);
    return settle(talk, { ...state, opened: text }, start(flow.definition));
  }
  const { played, step } = await shownFirst(tenant, flow, input.path);
  const reply = step && (await written(tenant, flow.definition, step, played.viewing, text));

  const { talk, state } = await openConversation(tenant, visitorKey, flow, text, input.requester);
  // The visitor saw these lines before they wrote, so they come first.
  await sayAll(talk, flow.name, played.lines);
  await visitorSays(talk, text);
  const here = { ...state, homes: played.homes, viewing: played.viewing, at: step?.id ?? null };
  if (reply) return goOn(talk, flow.definition, here, reply);
  if (step) {
    await save(talk, here);
    return { ticketId: talk.ticketId, then: "normal", stored: true };
  }
  const next = await land(talk, { ...here, opened: text }, played.outcome);
  // A flow that only greeted has not answered the message.
  return next.then === "done" ? { ticketId: talk.ticketId, then: "normal", stored: true } : next;
}

/** The lines a visitor saw before any conversation, worked out again: nothing of them was stored. */
async function shownFirst(tenant: Tenant, flow: Live, path: string | null) {
  const page = await propertyOfPage(workspaceDb(tenant.workspaceId), path);
  const played = await play(tenant, start(flow.definition), [], page);
  return { played, step: "waiting" in played.outcome ? played.outcome.waiting : null };
}

/** A pressed button: in a running conversation, or on the opening lines, which is what creates the conversation. */
export async function flowChoose(
  tenant: Tenant,
  visitorKey: string,
  input: {
    ticketId?: string | null;
    flowId?: string | null;
    versionId?: string | null;
    optionId: string;
    stepId: string;
    path: string | null;
    /** The language of the window: a time or a yes is said in it. */ lang?: string | null;
    requester?: Requester;
  },
): Promise<FlowStep> {
  if (input.ticketId) {
    const run = await runningRun(tenant, input.ticketId);
    // The position is the server's: a visitor cannot jump to a step they are not at.
    if (!run || run.state.at !== input.stepId) throw changed();
    const reply = pressed(run.definition, run.step, run.state.viewing, input.optionId, input.lang);
    if (!reply) throw changed();
    await claim(tenant, run);
    const talk = talkIn(tenant, visitorKey, input.ticketId);
    await visitorSays(talk, reply.said!);
    return goOn(talk, run.definition, run.state, reply);
  }
  const flow = fitting(await liveFlows(tenant), input.path);
  if (!flow || flow.flowId !== input.flowId || flow.versionId !== input.versionId) throw changed();
  const { played, step } = await shownFirst(tenant, flow, input.path);
  if (!step || step.id !== input.stepId) throw changed();
  const reply = pressed(flow.definition, step, played.viewing, input.optionId, input.lang);
  if (!reply) throw changed();
  const { talk, state } = await openConversation(tenant, visitorKey, flow, reply.said!, input.requester);
  await sayAll(talk, flow.name, played.lines);
  await visitorSays(talk, reply.said!);
  const here = { ...state, homes: played.homes, viewing: played.viewing, at: step.id };
  return goOn(talk, flow.definition, here, reply);
}
