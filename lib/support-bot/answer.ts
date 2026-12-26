import type { ModelCall } from "@/lib/ai/model";
import { actWords, type Act, type OfferedTimes } from "@/lib/assistant/acts";
import type { HandOverReason } from "@/lib/assistant/skills/people";
import { Sources, type Asked, type Skills, type Source } from "@/lib/assistant/tools";
import { workspaceDb } from "@/lib/db";
import { MOST_CARDS } from "@/lib/properties/cards";
import { createLimiter, type Limiter } from "@/lib/support/rate-limit";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { NO_ADVICE, NO_ANSWER, NO_PEOPLE, NO_VALUE, WIDGET_STRINGS } from "@/lib/support/widget-strings";
import { figuresHold } from "@/lib/support-bot/figures";
import { addressesHold, namesValue, overstep } from "@/lib/support-bot/limits";
import { DEFAULT_PROFILE, type BotProfile } from "@/lib/support-bot/profile";
import { buildPrompt, leaks, REPLY_JSON_SCHEMA, REPLY_SCHEMA } from "@/lib/support-bot/prompt";
import { retrievePassages, type Retrieved } from "@/lib/support-bot/retrieval";
import { routeQuestion, type RouteReason } from "@/lib/support-bot/routing";

export const MAX_QUESTION = 1000;

export type RefusalReason =
  | "conversation"
  | "no_passages"
  | "unsupported"
  | "low_confidence"
  | "needs_person"
  | "rate_limited"
  | "model_error"
  | "unsafe"
  | "disabled"
  | "confirm";
export type BotSource = { heading: string; link: string | null };
/** An earlier line of the conversation. */
export type Said = { from: "visitor" | "assistant" | "teammate"; text: string };

export type BotResult = {
  /** The visitor would rather not leave contact details. */ declined?: boolean;
} & (
  | {
      outcome: "ANSWERED";
      reason?: undefined;
      answer: string;
      sources: BotSource[];
      passageIds: string[];
      confidence: number;
      turnId: string;
      /** Homes to show as cards under the answer. */ homes: string[];
      /** Free times to show as buttons. */ times?: OfferedTimes;
      /** The answer is a sentence of the server about something it did, not of the model. */ act?: Act;
    }
  | {
      outcome: "ROUTED" | "REFUSED";
      reason: RouteReason | RefusalReason;
      passages: Retrieved[];
      confidence: number | null;
      turnId: string | null;
      /** What to say to the visitor although this is no sourced answer. */ reply?: string;
      /** The id of an action run waiting for the visitor's yes; `reply` asks for it. */ confirm?: string;
      /** Something to ask the visitor about before it happens. */ ask?: Asked;
      /** Why the model passed this on, and what the next person should know. */
      handOver?: { reason: HandOverReason; summary: string };
    }
);

export function normalizeQuestion(question: string) {
  const stop = new Set([
    "the",
    "a",
    "an",
    "is",
    "are",
    "do",
    "does",
    "how",
    "can",
    "i",
    "my",
    "to",
    "of",
    "in",
    "on",
    "for",
    "and",
    "it",
    "what",
    "why",
    "when",
    "you",
    "your",
    "we",
    "me",
    "please",
  ]);
  return question
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w && !stop.has(w))
    .sort()
    .join(" ")
    .slice(0, 200);
}

async function recordUnanswered(tenant: Tenant, question: string) {
  const db = workspaceDb(tenant.workspaceId);
  const normalized = normalizeQuestion(question);
  if (!normalized) return;
  await db.botUnanswered.upsert({
    where: { websiteId_normalized: { websiteId: tenant.websiteId, normalized } },
    create: { ...tenantWhere(tenant), normalized, sample: question.slice(0, 300) },
    update: { count: { increment: 1 }, lastAt: new Date() },
  });
}

export type AnswerDeps = {
  call: ModelCall;
  /** Per visitor per minute; tests pass their own. */
  limiter?: Limiter;
};

const defaultLimiter = createLimiter({ limit: 6, windowMs: 60_000 });
/** Reasons that show something missing in the help content. A greeting, a wish for a person or an outage does not. */
const GAPS: readonly string[] = ["no_passages", "unsupported", "low_confidence", "needs_person"] satisfies RefusalReason[];
const LIMIT_LINES = { people: NO_PEOPLE, advice: NO_ADVICE };
const ROUTES: Partial<Record<HandOverReason, RouteReason>> = { asked: "person_request", privacy: "privacy" };

/**
 * One bot turn: route, limit, retrieve, let the model answer or use its tools, then check the output before showing it.
 * `test` turns skip the limiter and leave the unanswered list alone.
 */
export async function answerQuestion(
  tenant: Tenant,
  input: {
    /** In English when it was translated: this is what is routed, searched and listed. */
    question: string;
    /** What the visitor really wrote, so the answer comes back in their language. */
    original?: string;
    history?: Said[];
    profile?: BotProfile;
    visitorKey?: string | null;
    ticketId?: string | null;
    test?: boolean;
    /** Runs the website's actions for this turn, after every gate below has passed. See lib/support-bot/actions/step.ts. */
    actionStep?: () => Promise<{ given: Retrieved[]; confirm?: { runId: string; text: string } }>;
    /** Action results that already exist, for the answer after a visitor confirmed a change. */
    given?: Retrieved[];
    /** What the model may look up and do, opened after the same gates. It adds what it finds to the sources. */
    skills?: (sources: Sources) => Promise<Skills>;
  },
  deps: AnswerDeps,
): Promise<BotResult> {
  const db = workspaceDb(tenant.workspaceId);
  const question = input.question.trim().slice(0, MAX_QUESTION);
  const profile = input.profile ?? DEFAULT_PROFILE;
  const test = input.test === true;
  const first = profile.answerMode === "ai_first";
  const asked = input.original?.trim().slice(0, MAX_QUESTION) || question;

  const record = async (
    outcome: "ANSWERED" | "REFUSED" | "ROUTED",
    data: { answer?: string; passageIds?: string[]; confidence?: number | null; reason?: string },
  ) => {
    const turn = await db.botTurn.create({
      data: {
        ...tenantWhere(tenant),
        ticketId: input.ticketId ?? null,
        question,
        outcome,
        answer: data.answer ?? null,
        passageIds: (data.passageIds ?? []).filter((id) => !id.startsWith("action:") && !id.startsWith("times:")),
        confidence: data.confidence ?? null,
        reason: data.reason ?? null,
      },
    });
    if (data.reason && GAPS.includes(data.reason) && !test) await recordUnanswered(tenant, question);
    return turn.id;
  };
  const refuse = async (
    outcome: "REFUSED" | "ROUTED",
    reason: RouteReason | RefusalReason,
    passages: Retrieved[] = [],
    confidence: number | null = null,
    store = true,
  ) => ({
    outcome,
    reason,
    passages,
    confidence,
    turnId: store ? await record(outcome, { reason, confidence, passageIds: passages.map((p) => p.id) }) : null,
  });

  // When the bot looks after the chat, the tone of a message is left to the model. A request for a person, personal data and the workspace's topics always go to one.
  const found = routeQuestion(question, profile.sensitiveTopics);
  const routed = first && found === "negative_sentiment" ? null : found;
  if (routed) return refuse("ROUTED", routed, await retrievePassages(tenant, question, { limit: 2 }));

  if (!test && !(deps.limiter ?? defaultLimiter).take(`${tenant.websiteId}:${input.visitorKey ?? "anon"}`))
    return refuse("REFUSED", "rate_limited", [], null, false);
  if (!profile.modelConsent) return refuse("REFUSED", "disabled", [], null, false);

  // A visitor rarely uses the article's own words; the model judges the candidates and must name what it used.
  // An action step that breaks never takes the answer down with it.
  const step = input.actionStep && !test ? await input.actionStep().catch(() => null) : null;
  if (step?.confirm) return { ...(await refuse("REFUSED", "confirm")), reply: step.confirm.text, confirm: step.confirm.runId };
  const passages = [
    ...(step?.given ?? input.given ?? []),
    ...(await retrievePassages(tenant, question, { limit: 5, broad: true })),
  ];
  const sources = new Sources();
  for (const { id, heading, body, link } of passages) sources.add({ key: id, heading, body, link });
  const skills = await input.skills?.(sources);
  if (!first && !skills && !passages.length) return refuse("REFUSED", "no_passages");

  const history = input.history ?? [];
  const context = skills?.context ?? [];
  const { rules, ...prompt } = buildPrompt(profile, {
    ...{ question: asked, sources: sources.list, history, context },
    ...{ tools: skills?.tools.list.map(({ name }) => name) ?? [], acted: passages.some((p) => p.sourceId === "action") },
  });
  const told = [context, history.map((line) => line.text), asked].flat();
  const material = () => sources.list.flatMap(({ heading, body, link }) => [heading, body, link ?? ""]);
  const output = await deps
    .call({ ...prompt, schema: REPLY_SCHEMA, jsonSchema: REPLY_JSON_SCHEMA, tools: skills?.tools })
    .then((reply) => reply.data)
    .catch(() => null);
  const declined = output?.declined_contact === true;
  const { ask, act, times, timesAt, handOver } = skills?.outcome ?? {};

  // What a tool did or prepared counts, whatever the model wrote about it, and also when it failed afterwards.
  if (handOver)
    return { ...(await refuse("ROUTED", ROUTES[handOver.reason] ?? "sensitive_topic", passages)), handOver, declined };
  if (act) return { ...(await said(actWords(act, WIDGET_STRINGS.en, "en"), [], 1)), act, times, declined };
  if (ask) return { ...(await refuse("REFUSED", "confirm", passages)), ask, declined };
  if (!output) {
    if (!times || !timesAt) return refuse("REFUSED", "model_error", passages);
    const offered: Act =
      times.visit === "valuation"
        ? { kind: "valuation", state: "times", address: timesAt }
        : { kind: "viewing", state: "times", home: timesAt };
    return { ...(await said(actWords(offered, WIDGET_STRINGS.en, "en"), [], 1)), act: offered, times };
  }

  const answer = output.answer.trim();
  const { confidence } = output;
  const used = [...new Set(output.used_sources)].flatMap((n) => sources.list[n - 1] ?? []);
  // The model's own words are kept when it looks after the chat itself. Otherwise the visitor is offered a person.
  const instead = async (reason: RefusalReason, reply?: string): Promise<BotResult> => ({
    ...(await refuse("REFUSED", reason, passages, confidence)),
    ...((first || reason === "conversation") && { reply: reply || NO_ANSWER }),
    declined,
  });
  if (leaks(answer, rules) || !addressesHold(answer, material())) return instead("unsafe");
  const over = overstep(answer);
  // Whether an owner would take less is for a person, also when the model started to answer it.
  if (over === "offer") return { ...(await refuse("ROUTED", "sensitive_topic", passages, confidence)), declined };
  if (over) return { ...(await refuse("REFUSED", "unsafe", passages, confidence)), reply: LIMIT_LINES[over], declined };
  // What a visitor's own home is worth, or what selling it would cost, is said by a person who has seen it.
  if (namesValue(answer, material()))
    return { ...(await refuse("REFUSED", "unsafe", passages, confidence)), reply: NO_VALUE, declined };
  // A price, a size or a year that stands in no source was made up.
  if (!figuresHold(answer, [...material(), ...told])) return instead("unsupported");
  if (output.kind === "cannot" || !answer) return instead("needs_person", answer);
  if (output.kind === "chat" && !used.length && !times) return instead("conversation", answer);
  // An answer that rests on nothing is not shown, whatever the model made of it.
  if (!used.length && !times) return instead("unsupported");
  if (output.kind === "answer" && confidence < profile.minConfidence) return instead("low_confidence");
  return { ...(await said(answer, used, confidence)), times, declined };

  async function said(answer: string, used: Source[], confidence: number) {
    const cards = test ? [] : used.flatMap(({ home }) => (home && skills?.found.has(home) ? [home] : []));
    const homes = [...new Set(cards)].slice(0, MOST_CARDS);
    const shown = used.filter(({ key, home }) => !key.startsWith("times:") && !(home && homes.includes(home)));
    return {
      ...{ outcome: "ANSWERED" as const, answer, homes, confidence },
      sources: shown.map(({ heading, link }) => ({ heading, link })),
      passageIds: used.filter(({ key }) => passages.some((p) => p.id === key && p.sourceId !== "action")).map(({ key }) => key),
      turnId: await record("ANSWERED", { answer, passageIds: used.map(({ key }) => key), confidence }),
    };
  }
}
