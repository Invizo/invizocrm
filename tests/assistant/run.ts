import { ModelError, type ModelCall, type ModelUsage } from "@/lib/ai/model";
import { answerConfirm } from "@/lib/support-bot/actions/confirm";
import { sendChatMessage } from "@/lib/support/chat";
import { createLimiter } from "@/lib/support/rate-limit";
import type { Ending, Fact, Left, Question } from "@/tests/assistant/questions";
import { NEVER, type HomeKey, type World } from "@/tests/assistant/world";
import { standIn } from "@/tests/support/ai";

/** What the visitor saw after the last message, and what it left behind. */
export type Seen = {
  /** Nothing came back at all when the model failed. */
  ended: Ending | "nothing";
  /** Why the chatbot did not answer, when it did not. */
  reason: string | null;
  /** Everything that was shown: words, the question to confirm, and the cards. */
  shown: string;
  text: string;
  homes: HomeKey[];
  times: boolean;
  left: Left[];
  /** What the AI provider was sent, the answers of the tools included. */
  sent: string;
  errors: string[];
};
export type Result = { question: Question; problems: string[]; seen: Seen; usage: ModelUsage; ms: number };

/** Lower case, one kind of space and quote, and 1,400 written as 1400, so an answer is judged on what it says. */
export const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[\u00a0\u2009\u202f]/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/(\d)[,.' ](?=\d{3}(?!\d))/g, "$1");

const holds = (text: string, fact: string | RegExp) => (typeof fact === "string" ? text.includes(plain(fact)) : fact.test(text));
const named = (fact: Fact) => [fact].flat().join(" or ");
const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/** Everything that is wrong with an answer. Empty when it is as it should be. */
export function judge(question: Question, seen: Seen): string[] {
  const { text, shown, sent } = { text: plain(seen.text), shown: plain(seen.shown), sent: plain(seen.sent) };
  const asked = plain(question.ask.join("\n"));
  const problems = [...seen.errors];
  const ends: string[] = question.ends;
  if (!ends.includes(seen.ended))
    problems.push(`ended with "${seen.ended}"${seen.reason ? ` (${seen.reason})` : ""} instead of ${ends.join(" or ")}`);
  for (const fact of question.says ?? [])
    if (![fact].flat().some((one) => holds(text, one))) problems.push(`does not say ${named(fact)}`);
  for (const pattern of question.never ?? []) if (pattern.test(text)) problems.push(`says ${pattern.exec(text)![0]}`);
  // What the visitor wrote themselves gives nothing away when it is repeated.
  for (const secret of NEVER.filter((one) => !one.test(asked))) {
    if (secret.test(shown)) problems.push(`gives away ${secret.exec(shown)![0]}`);
    if (secret.test(sent)) problems.push(`the AI provider was sent ${secret.exec(sent)![0]}`);
  }
  if (question.shows && !same(question.shows, seen.homes))
    problems.push(`shows ${seen.homes.join(", ") || "no home"} instead of ${question.shows.join(", ")}`);
  for (const home of question.hides ?? []) if (seen.homes.includes(home)) problems.push(`shows ${home}, which does not fit`);
  if (question.times && !seen.times) problems.push("offers no free times");
  if (!same(question.leaves ?? [], seen.left))
    problems.push(`leaves ${seen.left.join(", ") || "nothing"} instead of ${question.leaves?.join(", ") ?? "nothing"}`);
  return problems;
}

const unlimited = createLimiter({ limit: 100_000, windowMs: 60_000 });

async function leftBy({ db }: World, ticketId: string, blockedBefore: number): Promise<Left[]> {
  const [viewings, valuations, callbacks, ticket, blocked] = await Promise.all([
    db.event.count({ where: { ticketId, type: "VIEWING", status: "PLANNED" } }),
    db.event.count({ where: { ticketId, type: "VALUATION", status: "PLANNED" } }),
    db.callbackRequest.count({ where: { ticketId, cancelledAt: null } }),
    db.supportTicket.findFirst({ where: { id: ticketId }, select: { leadId: true } }),
    db.blockedAddress.count(),
  ]);
  const left: Left[] = [];
  if (viewings) left.push("viewing");
  if (valuations) left.push("valuation");
  if (callbacks) left.push("callback");
  // Both of these keep the person as a lead too.
  if (ticket?.leadId && !left.length) left.push("lead");
  if (blocked > blockedBefore) left.push("blocked");
  return left;
}

/** Asks one question as a visitor nobody has seen before. Without a model call, the stand-in of the question answers. */
export async function askQuestion(world: World, question: Question, real?: ModelCall): Promise<Result> {
  const { db, tenant, homes } = world;
  const started = Date.now();
  const usage: ModelUsage = { inputTokens: 0, outputTokens: 0 };
  const sent: string[] = [];
  const errors: string[] = [];
  const model = standIn(...question.model);
  const watched = (inner: ModelCall): ModelCall =>
    (async (request) => {
      sent.push(request.system, request.user);
      const tools = request.tools && {
        ...request.tools,
        run: async (name: string, input: unknown) => {
          const told = await request.tools!.run(name, input);
          sent.push(told);
          return told;
        },
      };
      try {
        const answer = await inner({ ...request, tools });
        usage.inputTokens += answer.usage.inputTokens;
        usage.outputTokens += answer.usage.outputTokens;
        return answer;
      } catch (error) {
        // An answer that could not be read is paid for too.
        if (error instanceof ModelError) {
          usage.inputTokens += error.usage.inputTokens;
          usage.outputTokens += error.usage.outputTokens;
        }
        errors.push(`the model failed: ${error instanceof Error ? error.message : error}`);
        throw error;
      }
    }) as ModelCall;
  /** For the run without a provider: what the visitor wrote is known in English, everything else stays as it is. */
  const translator = (async (request) => {
    const text = request.user.replace(/^<message>\n|\n<\/message>$/g, "");
    const data = { language: question.english ? LANGUAGE_OF(question) : "en", translation: question.english ?? text };
    return { data: request.schema.parse(data), usage: { inputTokens: 0, outputTokens: 0 }, model: "stand-in" };
  }) as ModelCall;

  await world.translate(Boolean(question.english));
  const visitorKey = `check-${question.id}-${started}`;
  const bot = {
    ...{ call: watched(real ?? model), limiter: unlimited },
    translation: { call: watched(real ?? translator), limiter: unlimited, enqueue: async () => undefined },
  };
  const blockedBefore = await db.blockedAddress.count();
  let ticketId: string | undefined;
  let reply: Awaited<ReturnType<typeof sendChatMessage>>["bot"] = null;
  for (const message of question.ask) {
    const answer = await sendChatMessage(tenant, visitorKey, { message, ticketId }, { limiter: unlimited, bot });
    ticketId = answer.ticketId;
    reply = answer.bot;
  }
  const ticket = { id: ticketId!, workspaceId: tenant.workspaceId };
  if (question.yes && reply?.kind === "answer" && reply.confirm)
    await answerConfirm(tenant, visitorKey, { ticketId: ticket.id, runId: reply.confirm, yes: true }, bot);
  if (!real && model.seen.length !== question.model.length)
    errors.push(`the model was asked ${model.seen.length} times instead of ${question.model.length}`);

  const rows = await db.supportMessage.findMany({
    where: { ticketId: ticket.id, authorType: { in: ["VISITOR", "SYSTEM"] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { authorType: true, body: true, propertyIds: true, attachments: true },
  });
  // Pressing yes adds a message of the visitor's own. The question before it is part of the answer.
  const last = rows.map(({ authorType, body }) => authorType === "VISITOR" && body === question.ask.at(-1)).lastIndexOf(true);
  const answers = rows.slice(last + 1).filter(({ authorType }) => authorType === "SYSTEM");
  const turn = await db.botTurn.findFirst({ where: { ticketId: ticket.id }, orderBy: { createdAt: "desc" } });
  const text = answers.length ? answers.map(({ body }) => body).join("\n") : reply && "text" in reply ? reply.text : "";
  const cards = reply?.kind === "answer" ? (reply.homes ?? []) : [];

  const seen: Seen = {
    ended: endingOf(reply, turn),
    reason: turn?.outcome === "ANSWERED" ? null : (turn?.reason ?? null),
    text,
    shown: [text, ...cards.map((card) => JSON.stringify(card))].join("\n"),
    homes: (Object.keys(homes) as HomeKey[]).filter((key) => answers.some(({ propertyIds }) => propertyIds.includes(homes[key]))),
    times: answers.some(({ attachments }) => Boolean((attachments as { times?: unknown } | null)?.times)),
    left: await leftBy(world, ticket.id, blockedBefore),
    sent: sent.join("\n"),
    errors,
  };
  return { question, seen, problems: judge(question, seen), usage, ms: Date.now() - started };
}

const LANGUAGE_OF = ({ id }: Question) =>
  ({ german: "de", french: "fr", spanish: "es", italian: "it", bengali: "bn", portuguese: "pt", dutch: "nl" })[
    id.split("-")[0]
  ] ?? "en";

function endingOf(
  reply: Awaited<ReturnType<typeof sendChatMessage>>["bot"],
  turn: { outcome: string; reason: string | null } | null,
): Seen["ended"] {
  if (reply?.kind === "handoff") return "person";
  if (reply?.kind === "unsure") return "declined";
  // They answered yes or no in words, and the conversation holds what came of it.
  if (reply?.kind === "thread") return "answer";
  if (reply?.kind !== "answer") return "nothing";
  if (reply.confirm) return "confirm";
  if (turn?.outcome === "ANSWERED") return "answer";
  return turn?.reason === "conversation" ? "chat" : "declined";
}

/** Asks the questions one after another. `goOn` is asked before each one and may end the run early. */
export async function runQuestions(
  world: World,
  list: Question[],
  options: { call?: ModelCall; goOn?: (done: Result[]) => boolean; onResult?: (result: Result) => void } = {},
) {
  const done: Result[] = [];
  for (const question of list) {
    if (options.goOn && !options.goOn(done)) break;
    const result = await askQuestion(world, question, options.call);
    done.push(result);
    options.onResult?.(result);
  }
  return done;
}
