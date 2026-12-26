import type { ModelCall } from "@/lib/ai/model";
import { actWords, yesOrNo, type Act, type OfferedTimes } from "@/lib/assistant/acts";
import { passedOnNote } from "@/lib/assistant/skills/people";
import { clockAt, openSkills } from "@/lib/assistant/tools";
import { workspaceDb } from "@/lib/db";
import { propertyCards, type PropertyCard } from "@/lib/properties/cards";
import { sameLanguage } from "@/lib/support/languages";
import { HANDED_OFF_TAG } from "@/lib/support/permissions";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { activeTranslation, recordIncoming, rememberLanguage, type TranslationDeps } from "@/lib/support/ticket-translation";
import { appendMessage, setTags } from "@/lib/support/tickets";
import { localize, translate, TranslateError, type Translated } from "@/lib/support/translate";
import { isServerLine, WIDGET_STRINGS } from "@/lib/support/widget-strings";
import type { CallDeps } from "@/lib/support-bot/actions/call";
import { verifiedVisitor } from "@/lib/support-bot/actions/identity";
import {
  dropWaitingRuns,
  finishRun,
  hasActionRoom,
  runQuestion,
  runValues,
  startRun,
  waitingRun,
} from "@/lib/support-bot/actions/runs";
import { offeredActions, runActionStep } from "@/lib/support-bot/actions/step";
import { answerQuestion, type AnswerDeps, type BotSource, type Said } from "@/lib/support-bot/answer";
import { toProfile } from "@/lib/support-bot/profile";
import { watchAnswer } from "@/lib/support-bot/review";
import type { Retrieved } from "@/lib/support-bot/retrieval";
import type { RouteReason } from "@/lib/support-bot/routing";
import { extrasOf, wordAct, type Extras } from "@/lib/support-bot/wording";

export const BOT_TAG = "bot";
export { HANDED_OFF_TAG };

export type BotReply =
  | {
      kind: "answer";
      messageId: string;
      at: string;
      text: string;
      sources: BotSource[];
      turnId: string;
      /** An action run waiting for the visitor's yes or no. */ confirm?: string;
      /** Homes the answer is about, shown as cards. */ homes?: PropertyCard[];
      /** The text is one of the server's own sentences: the window words it in its own language. */ act?: Act;
      /** Free times to choose from. */ times?: OfferedTimes;
    }
  /** The visitor answered an open question in words: the conversation itself holds what came of it. */
  | { kind: "thread" }
  | { kind: "handoff"; reason: RouteReason; text: string }
  | { kind: "unsure"; text: string }
  /** The bot cannot be used right now (flood, no model); the widget falls back to articles and a person. */
  | { kind: "fallback" }
  | null;

type BotMeta = { bot: { turnId: string; sources: BotSource[]; confirm?: string } };

export function botMeta(attachments: unknown): BotMeta["bot"] | null {
  const bot = (attachments as { bot?: BotMeta["bot"] } | null)?.bot;
  return bot && typeof bot.turnId === "string" ? bot : null;
}

async function defaultCall(workspaceId: string): Promise<ModelCall> {
  const { supportBotModelCall } = await import("@/lib/support-bot/model-chain");
  return (
    (await supportBotModelCall(workspaceId)) ??
    (() => {
      throw new Error("no model key");
    })
  );
}

export type BotTurnDeps = Partial<AnswerDeps> & {
  translation?: TranslationDeps;
  /** No action runs in this turn: the conversation was opened from an emailed link, which proves an inbox and not a session. */
  noActions?: boolean;
  actionCall?: CallDeps;
};

const HISTORY_LINES = 20;
/** Written for the team when the visitor would rather not leave details, and read back so they are not asked twice. */
const DECLINED_NOTE = "The visitor prefers not to share contact details.";

/**
 * The latest lines of the conversation before this question. Notes are the team's and are never included. What the
 * visitor saw beside the text is named, so "the second one" and "the later time" mean something.
 */
async function history(tenant: Tenant, ticketId: string, question: string): Promise<Said[]> {
  const db = workspaceDb(tenant.workspaceId);
  const rows = await db.supportMessage.findMany({
    where: { ticketId, ...tenantWhere(tenant), authorType: { not: "NOTE" } },
    orderBy: { createdAt: "desc" },
    take: HISTORY_LINES + 1,
    select: { authorType: true, body: true, attachments: true, propertyIds: true },
  });
  if (rows[0]?.authorType === "VISITOR" && rows[0].body === question) rows.shift();
  const lines = rows.slice(0, HISTORY_LINES).reverse();
  const cards = await propertyCards(
    db,
    lines.flatMap(({ propertyIds }) => propertyIds),
  );
  return lines.flatMap(({ authorType, body, attachments, propertyIds }): Said[] => {
    if (authorType === "VISITOR") return [{ from: "visitor", text: body }];
    const { auto, flow } = (attachments ?? {}) as { auto?: boolean; flow?: unknown };
    if (authorType !== "AGENT" && !botMeta(attachments) && !auto && !flow) return [];
    const homes = propertyIds.flatMap((id) => (cards.get(id)?.live ? `id ${id}: ${cards.get(id)!.name}` : []));
    const { times } = extrasOf(attachments);
    const shown = [
      homes.length > 0 && `[homes shown, in this order: ${homes.join("; ")}]`,
      times &&
        `[times offered for ${times.visit === "valuation" ? "a valuation visit" : `the home with id ${times.propertyId}`}: ${times.times.map((time) => clockAt(time, times.timeZone)).join(", ")}]`,
    ].filter(Boolean);
    return [{ from: authorType === "AGENT" ? "teammate" : "assistant", text: [body, ...shown].join(" ") }];
  });
}

/**
 * A question in another language is put into English, which routing and search need. Null when this conversation
 * is not translated; "failed" when it should be and could not.
 */
async function inEnglish(tenant: Tenant, ticketId: string, question: string, deps: TranslationDeps) {
  const db = workspaceDb(tenant.workspaceId);
  const settings = await activeTranslation(tenant, deps);
  if (!settings) return null;
  const ticket = await db.supportTicket.findFirst({
    where: { id: ticketId, ...tenantWhere(tenant) },
    select: { translateOff: true },
  });
  if (!ticket || ticket.translateOff) return null;
  let found: Translated;
  try {
    found = await translate(tenant.workspaceId, { text: question, to: "en" }, deps);
  } catch (error) {
    if (!(error instanceof TranslateError)) throw error;
    return "failed" as const;
  }
  const message = await db.supportMessage.findFirst({
    where: { ticketId, ...tenantWhere(tenant), authorType: "VISITOR", body: question },
    orderBy: { createdAt: "desc" },
    select: { id: true, ticketId: true, body: true },
  });
  const team = settings.teamLanguage;
  // For an English-reading team this translation is also theirs, so the message is not translated twice.
  if (message && sameLanguage(team, "en"))
    await recordIncoming(
      tenant,
      message,
      found.same
        ? { status: "same", from: found.language, to: team }
        : { status: "done", from: found.language, to: team, text: found.text },
      deps,
    );
  else if (message && sameLanguage(team, found.language))
    await recordIncoming(tenant, message, { status: "same", from: found.language, to: team }, deps);
  else await rememberLanguage(tenant, ticketId, found.language, question.length);
  return { text: found.text, language: found.language };
}

/** Null means the bot is off for this website, the conversation was handed to a person, or, in AI-first mode, a teammate has stepped in. */
export async function runBotTurn(
  tenant: Tenant,
  input: {
    visitorKey: string;
    ticketId: string;
    question: string;
    tags: string[];
    /** Results of an action the visitor just confirmed. */ given?: Retrieved[];
  },
  deps: BotTurnDeps = {},
): Promise<BotReply> {
  const db = workspaceDb(tenant.workspaceId);
  const bot = await db.supportBot.findUnique({
    where: { websiteId: tenant.websiteId },
    select: { enabled: true, answerMode: true },
  });
  if (!bot?.enabled || input.tags.includes(HANDED_OFF_TAG)) return null;
  const first = bot.answerMode === "ai_first";
  if (
    first &&
    (await db.supportMessage.findFirst({
      where: { ticketId: input.ticketId, ...tenantWhere(tenant), authorType: "AGENT" },
      select: { id: true },
    }))
  )
    return null;

  const waiting = input.given || deps.noActions ? null : await waitingRun(tenant, input.ticketId);
  const typed = waiting && yesOrNo(input.question);
  if (waiting && typeof typed === "boolean") {
    const { answerConfirm } = await import("@/lib/support-bot/actions/confirm");
    await answerConfirm(tenant, input.visitorKey, { ticketId: input.ticketId, runId: waiting.id, yes: typed, typed: true }, deps);
    return { kind: "thread" };
  }
  // Writing something else instead of pressing yes or no withdraws what was waiting.
  if (!input.given) await dropWaitingRuns(tenant, input.ticketId);

  const tag = async (extra: string[] = []) => {
    if (extra.length || !input.tags.includes(BOT_TAG))
      await setTags(tenant, input.ticketId, [...new Set([...input.tags, BOT_TAG, ...extra])]);
  };
  const english = await inEnglish(tenant, input.ticketId, input.question, deps.translation ?? {});
  // Searching help content with words it cannot read would only guess, so a person is offered instead.
  if (english === "failed") {
    await tag();
    return { kind: "fallback" };
  }
  const say = async (sentence: string) =>
    english ? localize(tenant.workspaceId, sentence, english.language, deps.translation) : sentence;

  const call = deps.call ?? (await defaultCall(tenant.workspaceId));
  const said = await history(tenant, input.ticketId, input.question);
  // Actions are for a verified visitor only, and only while the conversation has room this hour.
  const actionStep = async () => {
    const visitor = await verifiedVisitor(tenant, input.ticketId, input.visitorKey);
    if (!visitor || !(await hasActionRoom(tenant, input.ticketId))) return { given: [] };
    const offered = await offeredActions(tenant);
    if (!offered.length) return { given: [] };
    return runActionStep(
      tenant,
      { ticketId: input.ticketId, question: english?.text ?? input.question, history: said, visitor, offered },
      { call, callDeps: deps.actionCall },
    );
  };

  const declined = Boolean(
    await db.supportMessage.findFirst({
      where: { ticketId: input.ticketId, ...tenantWhere(tenant), authorType: "NOTE", body: DECLINED_NOTE },
      select: { id: true },
    }),
  );
  const talk = { ...tenant, channel: "chat" as const, ticketId: input.ticketId, visitorKey: input.visitorKey };
  const open = waiting && !waiting.actionId;

  const result = await answerQuestion(
    tenant,
    {
      question: english?.text ?? input.question,
      original: input.question,
      history: said,
      actionStep: deps.noActions || input.given ? undefined : actionStep,
      given: input.given,
      // The answer after a confirmed action only reports it.
      skills: input.given
        ? undefined
        : async (sources) => {
            const skills = await openSkills(tenant, sources, {
              talk,
              readOnly: deps.noActions,
              waiting: open
                ? {
                    ...{ id: waiting.id, key: waiting.actionKey, values: runValues(waiting.arguments) },
                    consentText: runQuestion(waiting.arguments) ?? waiting.actionKey,
                  }
                : null,
            });
            if (declined)
              skills.context.push(
                "They would rather not leave contact details: do not ask for any. If a viewing or a call needs one, say so once and offer a person.",
              );
            return skills;
          },
      profile: await toProfile(tenant),
      visitorKey: input.visitorKey,
      ticketId: input.ticketId,
    },
    { ...deps, call },
  );
  await tag();

  const note = (body: string) => appendMessage(tenant, input.ticketId, { authorType: "NOTE", body });
  if (result.declined && !declined) await note(DECLINED_NOTE);

  const post = async (
    text: string,
    turnId: string,
    { sources = [], confirm, homes = [], ...extras }: Extras & { sources?: BotSource[]; confirm?: string; homes?: string[] } = {},
  ): Promise<BotReply> => {
    const message = await appendMessage(tenant, input.ticketId, {
      authorType: "SYSTEM",
      body: text,
      attachments: { bot: { turnId, sources, ...(confirm ? { confirm } : {}) }, ...extras } satisfies BotMeta & Extras,
      propertyIds: homes,
    });
    const cards = await propertyCards(db, homes);
    return {
      ...{ kind: "answer", messageId: message.id, at: message.createdAt.toISOString(), text, sources, turnId },
      ...(confirm ? { confirm } : {}),
      ...(homes.length ? { homes: homes.flatMap((id) => cards.get(id) ?? []) } : {}),
      ...extras,
    };
  };
  const wordIt = (act: Act) => wordAct(tenant.workspaceId, act, english ? english.language : null, deps.translation);

  if (result.outcome === "ANSWERED") {
    const { answer, turnId, act, times, sources, homes } = result;
    if (!act) {
      const reply = await post(answer, turnId, { sources, homes, ...(times && { times }) });
      await watchAnswer(tenant, { ticketId: input.ticketId, turnId, answer, homes });
      return reply;
    }
    if (waiting && "state" in act && act.state !== "times")
      await finishRun(tenant, waiting.id, { ok: ["booked", "moved", "asked"].includes(act.state) });
    const words = await wordIt(act);
    return post(words.text, turnId, { ...(words.act && { act: words.act }), ...(times && { times }) });
  }
  if (result.ask && result.turnId) {
    const { key, values, act } = result.ask;
    const question = actWords(act, WIDGET_STRINGS.en, "en");
    const run = await startRun(tenant, {
      ...{ actionId: null, actionKey: key, ticketId: input.ticketId, values },
      waiting: { question, now: new Date() },
    });
    const words = await wordIt(act);
    return post(words.text, result.turnId, { confirm: run.id, ...(words.act && { act: words.act }) });
  }
  if (result.outcome === "ROUTED") {
    const privacy = result.reason === "privacy";
    if (privacy) await tag(["privacy"]);
    if (result.handOver) await note(passedOnNote(result.handOver.reason, result.handOver.summary));
    return {
      kind: "handoff",
      reason: result.reason as RouteReason,
      text: await say(
        privacy
          ? "Privacy requests are handled by the team directly. I am passing this on."
          : "This one is best handled by a person. I am passing it on.",
      ),
    };
  }
  if (["rate_limited", "model_error", "disabled"].includes(result.reason)) return { kind: "fallback" };
  // The fixed sentence is worded by the chat window, or translated when the visitor's language is known.
  if (result.confirm && result.reply && result.turnId)
    return post(await say(result.reply), result.turnId, { confirm: result.confirm });
  if (result.reply && result.turnId)
    return post(isServerLine(result.reply) ? await say(result.reply) : result.reply, result.turnId);
  return { kind: "unsure", text: await say("I am not sure about that one. You can rephrase it, or talk to a person.") };
}

/** True while the chatbot is on and set to look after chats itself. */
export async function botAnswersFirst(tenant: Tenant) {
  const db = workspaceDb(tenant.workspaceId);
  const bot = await db.supportBot.findUnique({
    where: { websiteId: tenant.websiteId },
    select: { enabled: true, answerMode: true },
  });
  return Boolean(bot?.enabled && bot.answerMode === "ai_first");
}
