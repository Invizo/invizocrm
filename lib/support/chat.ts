import type { Act, OfferedTimes } from "@/lib/assistant/acts";
import { openStream, ticketChannel } from "@/lib/support/live";
import { workspaceDb } from "@/lib/db";
import { isVisitorLanguage } from "@/lib/i18n/locales";
import { signDownload } from "@/lib/files/storage";
import { propertyCards, type PropertyCard } from "@/lib/properties/cards";
import { chatStorage, filesOf, keepImage, type IncomingFile, type Storage, type StoredFile } from "@/lib/support/attachments";
import { suggestArticles } from "@/lib/support/help";
import { endRun } from "@/lib/support-flows/record";
import {
  FlowError,
  flowChoose,
  flowFirstMessage,
  flowText,
  flowWaiting,
  type FlowStep,
  type FlowWaiting,
} from "@/lib/support-flows/runtime";
import { setEarlyTyping } from "@/lib/support/early-typing";
import { autoAssign, tellPropertyAgent } from "@/lib/support/assignment";
import { notifyAssigned } from "@/lib/support/notifications";
import { chatAvailability } from "@/lib/support/presence";
import { websiteCode } from "@/lib/support/website-codes";
import { formatReference } from "@/lib/support/reference";
import { createLimiter, type Limiter } from "@/lib/support/rate-limit";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { appendMessage, createTicket, setTags } from "@/lib/support/tickets";
import { queueConversationAlert, type AlertQueueDeps } from "@/lib/support/conversation-alert-queue";
import { emitSupportEvent } from "@/lib/support/events";
import { botMeta, HANDED_OFF_TAG, runBotTurn, type BotReply } from "@/lib/support-bot/runtime";
import { extrasOf, type Extras } from "@/lib/support-bot/wording";
import type { BotTurnDeps } from "@/lib/support-bot/runtime";
import { readTranslation, sameLanguage } from "@/lib/support/languages";
import {
  activeTranslation,
  queueTranslations,
  translationSettings,
  type TranslationDeps,
} from "@/lib/support/ticket-translation";
import { localize, translate } from "@/lib/support/translate";
import { isTyping, setTyping } from "@/lib/support/typing";
import { isTestRun } from "@/lib/settings/env";

export const MAX_CHAT_MESSAGE = 2000;

export type ChatErrorCode = "rate_limited" | "too_long" | "empty" | "not_found" | "email_required" | FlowError["code"];

export class ChatError extends Error {
  constructor(
    readonly code: ChatErrorCode,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ChatError";
  }
}

const visitorLimiter = createLimiter({ limit: 20, windowMs: 60_000 });
// Per website, because anonymous visitors can get a fresh identity for each session.
const websiteUploadLimiter = createLimiter({ limit: 30, windowMs: 60_000 });

type Upload = { files: StoredFile[]; rejected: string | null };

// A file that cannot be kept is dropped with a reason; the text of the message still goes through.
async function upload(
  tenant: Tenant,
  file: IncomingFile | undefined,
  storage: Storage | null,
  limiter: Limiter,
): Promise<Upload> {
  if (!file) return { files: [], rejected: null };
  if (!storage) return { files: [], rejected: "Attachments are not available here." };
  if (!limiter.take(`upload:${tenant.websiteId}`))
    throw new ChatError("rate_limited", "Too many uploads right now. Try again in a minute.", 60);
  const image = await keepImage(tenant, file, storage);
  return "kept" in image ? { files: [image.kept], rejected: null } : { files: [], rejected: image.reason };
}

export type ChatMessage = {
  id: string;
  from: "visitor" | "agent" | "system" | "bot";
  body: string;
  at: string;
  /** Pictures sent with the message; each address works for a minute, long enough to show it. */ images?: {
    name: string;
    url: string;
  }[];
  /** Homes sent with the message, as they are on the market now. */ homes?: PropertyCard[];
  sources?: { heading: string; link: string | null }[];
  turnId?: string;
  /** The bot is waiting for a yes or no on this message. */ confirm?: string;
  /** What a sentence of the server is about, so the window can word it in its own language. */ act?: Act;
  /** Free times to choose from. */ times?: OfferedTimes;
  article?: { title: string; slug: string };
  /** Set on a translated reply when the visitor is told: the team's original, and the language they read. */ translated?: {
    original: string;
    language: string;
  };
};

/** Who writes, as far as the website knows, and where on it they started. */
export type Requester = {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  visitorId?: string | null;
  page?: string | null;
  propertyId?: string | null;
  /** The page is where they are now, not where their chat first opened. */
  here?: boolean;
};

/**
 * A conversation follows the visitor to another home's page, so an answer about "it" is about the home they are looking
 * at. Pages without a home leave the conversation where it was.
 */
async function followVisitor(tenant: Tenant, visitorKey: string, ticketId: string, requester: Requester | undefined) {
  if (!requester?.here || !requester.propertyId) return;
  const db = workspaceDb(tenant.workspaceId);
  const where = { id: ticketId, visitorKey, ...tenantWhere(tenant) };
  const before = await db.supportTicket.findFirst({ where, select: { propertyId: true } });
  if (!before || before.propertyId === requester.propertyId) return;
  const moved = await db.supportTicket.updateMany({
    where: { ...where, propertyId: before.propertyId },
    data: { propertyId: requester.propertyId, page: requester.page },
  });
  if (!moved.count || !before.propertyId) return;
  const home = await db.property.findUnique({ where: { id: requester.propertyId }, select: { name: true } });
  await appendMessage(tenant, ticketId, { authorType: "NOTE", body: `The visitor is now on the page of ${home?.name}.` });
}

async function ownedTicket(tenant: Tenant, visitorKey: string, ticketId: string) {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await db.supportTicket.findFirst({
    where: { id: ticketId, visitorKey, ...tenantWhere(tenant) },
    select: {
      id: true,
      number: true,
      status: true,
      channel: true,
      requesterEmail: true,
      requesterPhone: true,
      tags: true,
      assigneeId: true,
    },
  });
  if (!ticket) throw new ChatError("not_found", "Conversation not found");
  return ticket;
}

/** Emails about a booking follow the language of the window it was made in. */
async function keepLanguage(tenant: Tenant, ticketId: string, lang: string | null | undefined) {
  if (!isVisitorLanguage(lang)) return;
  await workspaceDb(tenant.workspaceId).supportTicket.updateMany({
    where: { id: ticketId, ...tenantWhere(tenant), OR: [{ chatLanguage: null }, { chatLanguage: { not: lang } }] },
    data: { chatLanguage: lang },
  });
}

export async function sendChatMessage(
  tenant: Tenant,
  visitorKey: string,
  input: { message: string; ticketId?: string | null; file?: IncomingFile; lang?: string | null },
  options: {
    storage?: Storage | null;
    uploadLimiter?: Limiter;
    limiter?: Limiter;
    bot?: BotTurnDeps;
    skipBot?: boolean;
    quickReply?: string | null;
    requester?: Requester;
    /** Absent: no flow is asked. */ flows?: { path: string | null; start: boolean };
    alerts?: AlertQueueDeps;
  } = {},
) {
  const since = new Date();
  let text = input.message.trim();
  if (!text && !input.file) throw new ChatError("empty", "Write a message first");
  if (text.length > MAX_CHAT_MESSAGE) throw new ChatError("too_long", `Messages can be up to ${MAX_CHAT_MESSAGE} characters`);
  if (!(options.limiter ?? visitorLimiter).take(`${tenant.websiteId}:${visitorKey}`))
    throw new ChatError("rate_limited", "You are sending messages too fast. Try again in a minute.", 60);

  // Ownership is checked before the upload so a refused message stores nothing.
  const owned = input.ticketId ? await ownedTicket(tenant, visitorKey, input.ticketId) : null;
  if (owned) await followVisitor(tenant, visitorKey, owned.id, options.requester);
  if (owned) await keepLanguage(tenant, owned.id, input.lang);
  const storage = options.storage === undefined ? chatStorage : options.storage;
  const { files, rejected } = await upload(tenant, input.file, storage, options.uploadLimiter ?? websiteUploadLimiter);
  const fileOnly = !text;
  if (fileOnly && !files.length) throw new ChatError("empty", rejected ?? "Write a message first");
  if (fileOnly) text = "Sent a picture.";
  const attachments = files.length ? { files } : undefined;

  // A running flow answers first, then one this first message starts. A file is never an answer to a flow, which stays open.
  let flow: FlowStep | null = null;
  if (options.flows && owned) {
    if (!files.length) flow = await asChat(() => flowText(tenant, visitorKey, owned.id, text));
  } else if (options.flows?.start && !files.length) {
    flow = await asChat(() =>
      flowFirstMessage(tenant, visitorKey, text, { path: options.flows!.path, requester: options.requester }),
    );
  }
  if (flow && !owned) await keepLanguage(tenant, flow.ticketId, input.lang);
  if (flow && flow.then !== "normal") {
    const after = await afterFlow(tenant, visitorKey, flow, options.bot);
    await queueTranslations(tenant, flow.ticketId, since, options.bot?.translation);
    return {
      ...(await sent(tenant, visitorKey, flow.ticketId)),
      suggestions: [],
      auto: null,
      fileRejected: rejected,
      ...after,
      flowEmail: flow.email,
    };
  }
  // The flow already put the message in a conversation of its own; everything below treats it as ordinary.
  const stored = flow?.then === "normal" && flow.stored ? await ownedTicket(tenant, visitorKey, flow.ticketId) : null;

  let ticketId: string;
  let number: number;
  let first = false;
  let tags: string[] = [];
  if (stored) {
    ticketId = stored.id;
    number = stored.number;
    tags = stored.tags;
    first = true;
  } else if (owned) {
    ticketId = owned.id;
    number = owned.number;
    tags = owned.tags;
    await appendMessage(tenant, ticketId, { authorType: "VISITOR", body: text, attachments });
  } else {
    const ticket = await createTicket(tenant, {
      subject: text.replace(/\s+/g, " ").slice(0, 80),
      visitorKey,
      visitorId: options.requester?.visitorId ?? null,
      requesterEmail: options.requester?.email ?? null,
      requesterName: options.requester?.name ?? null,
      requesterPhone: options.requester?.phone ?? null,
      page: options.requester?.page ?? null,
      propertyId: options.requester?.propertyId ?? null,
      firstMessage: { authorType: "VISITOR", body: text, attachments },
    });
    ticketId = ticket.id;
    number = ticket.number;
    first = true;
    await keepLanguage(tenant, ticketId, input.lang);
    await setEarlyTyping(tenant, visitorKey, false);
    await queueConversationAlert(tenant, ticketId, "new", options.alerts);
  }
  // Keyword replies come first and never reach the model.
  let auto: { messageId: string; at: string; text: string } | null = null;
  if (options.quickReply && !fileOnly) {
    const message = await appendMessage(tenant, ticketId, {
      authorType: "SYSTEM",
      body: options.quickReply,
      attachments: { auto: true },
    });
    auto = { messageId: message.id, at: message.createdAt.toISOString(), text: options.quickReply };
  }
  // The model cannot see images, so a file with no text is offered a person instead.
  const bot: BotReply = fileOnly
    ? { kind: "fallback" }
    : auto || options.skipBot
      ? null
      : await runBotTurn(tenant, { visitorKey, ticketId, question: text, tags }, options.bot).catch((error) => {
          console.error("[support-bot] turn failed", error);
          return { kind: "fallback" as const };
        });
  await queueTranslations(tenant, ticketId, since, options.bot?.translation);
  // A bot answer replaces article suggestions; every other path keeps them.
  const wantArticles = first && !fileOnly && !auto && (bot === null || bot.kind === "fallback" || bot.kind === "unsure");
  const [suggestions, availability] = await Promise.all([
    wantArticles ? suggestArticles(tenant, text) : Promise.resolve([]),
    chatAvailability(tenant),
  ]);
  if (first && bot === null && !auto && availability.online) await giveToPerson(tenant, ticketId);
  // A conversation that went through a flow, or an answered question, is sent back whole: the window has not seen all of it.
  const thread = flow || stored || bot?.kind === "thread" ? await pollChat(tenant, visitorKey, ticketId, null) : null;
  return {
    ticketId,
    number,
    reference: formatReference(await websiteCode(tenant), number),
    suggestions: suggestions.map((s) => ({ id: s.id, title: s.title, slug: s.slug, snippet: s.snippet })),
    availability,
    bot,
    auto,
    fileRejected: rejected,
    messages: thread?.messages,
    // A picture is no answer to a flow, which keeps waiting.
    flow: thread ? thread.flow : owned && options.flows ? await flowWaiting(tenant, ticketId) : null,
  };
}

/** With nothing automated to answer, a new conversation goes to a person at once. The visitor's message counts even when that fails. */
export async function giveToPerson(tenant: Tenant, ticketId: string) {
  try {
    const assigneeId = await autoAssign(tenant, ticketId);
    await notifyAssigned({ ...tenant, ticketId, assigneeId, byUserId: null });
  } catch (error) {
    console.error(`[support] could not assign ${ticketId}`, error instanceof Error ? error.message : error);
  }
}

/** A flow's refusals reach the visitor as chat refusals. */
async function asChat<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FlowError) throw new ChatError(error.code, error.message);
    throw error;
  }
}

type AfterFlow = { bot: BotReply; handoff?: Handoff; needEmail?: boolean; offerPerson?: boolean };

/** Does what the flow asked for next: hand over, let the bot answer, or nothing more. */
async function afterFlow(tenant: Tenant, visitorKey: string, flow: FlowStep, deps?: BotTurnDeps): Promise<AfterFlow> {
  if (flow.then === "person") {
    try {
      return { bot: null, handoff: await requestPerson(tenant, visitorKey, flow.ticketId, { translation: deps?.translation }) };
    } catch (error) {
      if (!(error instanceof ChatError) || error.code !== "email_required") throw error;
      await appendMessage(tenant, flow.ticketId, {
        authorType: "NOTE",
        body: "The flow asked for a person while nobody was online. The visitor has not given an email yet.",
      });
      return { bot: null, needEmail: true };
    }
  }
  if (flow.then !== "bot") return { bot: null };
  const ticket = await ownedTicket(tenant, visitorKey, flow.ticketId);
  const bot: BotReply = await runBotTurn(
    tenant,
    { visitorKey, ticketId: flow.ticketId, question: flow.question, tags: ticket.tags },
    deps,
  ).catch((error) => {
    console.error("[support-bot] turn failed", error);
    return { kind: "fallback" as const };
  });
  // With the bot switched off or unable to answer, the visitor is not left waiting for it.
  return { bot, offerPerson: bot === null || bot.kind === "fallback" };
}

/** What the window needs after a flow turn: the whole thread and what the flow waits for now. */
async function sent(tenant: Tenant, visitorKey: string, ticketId: string) {
  const [thread, availability] = await Promise.all([pollChat(tenant, visitorKey, ticketId, null), chatAvailability(tenant)]);
  return {
    ticketId,
    number: thread.number,
    reference: thread.reference,
    messages: thread.messages,
    flow: thread.flow,
    availability,
  };
}

/** A pressed flow button. Without a conversation yet, this creates it. */
export async function chooseFlowButton(
  tenant: Tenant,
  visitorKey: string,
  input: {
    ticketId?: string | null;
    flowId?: string | null;
    versionId?: string | null;
    stepId: string;
    optionId: string;
    path: string | null;
    lang?: string | null;
  },
  options: { limiter?: Limiter; bot?: BotTurnDeps; requester?: Requester } = {},
) {
  if (!(options.limiter ?? visitorLimiter).take(`${tenant.websiteId}:${visitorKey}`))
    throw new ChatError("rate_limited", "You are sending messages too fast. Try again in a minute.", 60);
  if (input.ticketId) {
    await ownedTicket(tenant, visitorKey, input.ticketId);
    await followVisitor(tenant, visitorKey, input.ticketId, options.requester);
    await keepLanguage(tenant, input.ticketId, input.lang);
  }
  const since = new Date();
  const flow = await asChat(() => flowChoose(tenant, visitorKey, { ...input, requester: options.requester }));
  if (!input.ticketId) await keepLanguage(tenant, flow.ticketId, input.lang);
  const after = await afterFlow(tenant, visitorKey, flow, options.bot);
  await queueTranslations(tenant, flow.ticketId, since, options.bot?.translation);
  return { ...(await sent(tenant, visitorKey, flow.ticketId)), ...after };
}

/** A change stream for one of the visitor's own conversations. Only the signal travels; the chat then polls. */
export async function chatStream(
  tenant: Tenant,
  visitorKey: string,
  ticketId: string,
  signal: AbortSignal,
  tick?: () => void | Promise<void>,
) {
  await ownedTicket(tenant, visitorKey, ticketId);
  return openStream({ channels: [ticketChannel(ticketId)], signal, tick });
}

/** A time that has passed since it was offered is no longer one to choose. */
function openTimes({ times, ...rest }: Extras, now = Date.now()): Extras {
  const left = times?.times.filter((time) => Date.parse(time) > now) ?? [];
  return times && left.length ? { ...rest, times: { ...times, times: left } } : rest;
}

/** Messages the visitor may see: never internal notes. */
export async function pollChat(
  tenant: Tenant,
  visitorKey: string,
  ticketId: string,
  after: Date | null,
): Promise<{
  number: number;
  reference: string;
  messages: ChatMessage[];
  status: "OPEN" | "PENDING" | "SOLVED";
  typing: boolean;
  /** The team can reach the visitor after the chat, so nothing has to be asked for that. */
  reachable: boolean;
  flow: FlowWaiting | null;
}> {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await ownedTicket(tenant, visitorKey, ticketId);
  const rows = await db.supportMessage.findMany({
    where: { ticketId, ...tenantWhere(tenant), authorType: { not: "NOTE" }, ...(after ? { createdAt: { gt: after } } : {}) },
    orderBy: { createdAt: "asc" },
    take: 100,
    select: { id: true, authorType: true, body: true, createdAt: true, attachments: true, translation: true, propertyIds: true },
  });
  const cards = await propertyCards(
    db,
    rows.flatMap((r) => r.propertyIds),
  );
  // The original of a reply leaves for the browser only when the website says visitors are told.
  const told =
    rows.some((r) => r.authorType === "AGENT" && readTranslation(r.translation)?.status === "done") &&
    (await translationSettings(tenant)).mark;
  // A question the bot asked keeps its buttons only while its run is still waiting.
  const asked = rows.map((r) => botMeta(r.attachments)?.confirm).filter((id): id is string => Boolean(id));
  const waiting = asked.length
    ? new Set(
        (
          await db.botActionRun.findMany({
            where: { id: { in: asked }, ticketId, status: "WAITING", expiresAt: { gt: new Date() } },
            select: { id: true },
          })
        ).map((run) => run.id),
      )
    : null;
  const images = new Map(
    await Promise.all(
      rows.map(
        async (r) =>
          [
            r.id,
            await Promise.all(
              filesOf(r.attachments).map(async (file) => ({
                name: file.name,
                url: await signDownload(file.key, file.name, file.type, true),
              })),
            ),
          ] as const,
      ),
    ),
  );
  return {
    number: ticket.number,
    reference: formatReference(await websiteCode(tenant), ticket.number),
    status: ticket.status,
    typing: await isTyping(tenant.workspaceId, ticketId, "agent"),
    reachable: Boolean(ticket.requesterEmail || ticket.requesterPhone),
    flow: await flowWaiting(tenant, ticketId),
    messages: rows.map((r): ChatMessage => {
      const bot = botMeta(r.attachments);
      const auto = (r.attachments as { auto?: boolean } | null)?.auto === true;
      const flow = (r.attachments as { flow?: { article?: { title: string; slug: string } } } | null)?.flow;
      const from =
        auto || bot || flow ? "bot" : r.authorType === "VISITOR" ? "visitor" : r.authorType === "AGENT" ? "agent" : "system";
      const translation = told && r.authorType === "AGENT" ? readTranslation(r.translation) : null;
      const translated =
        translation?.status === "done" && translation.text && translation.to
          ? { translated: { original: translation.text, language: translation.to } }
          : {};
      return {
        id: r.id,
        from,
        body: r.body,
        at: r.createdAt.toISOString(),
        ...(images.get(r.id)?.length ? { images: images.get(r.id) } : {}),
        ...(r.propertyIds.length ? { homes: r.propertyIds.map((id) => cards.get(id)!) } : {}),
        ...translated,
        ...(bot ? { sources: bot.sources, turnId: bot.turnId } : {}),
        ...(bot?.confirm && waiting?.has(bot.confirm) ? { confirm: bot.confirm } : {}),
        ...(flow?.article ? { article: flow.article } : {}),
        ...(from === "bot" ? openTimes(extrasOf(r.attachments)) : {}),
      };
    }),
  };
}

/** The visitor is writing, or stopped; only the owner of the conversation may say so. Before the first message there is no conversation yet. */
export async function chatTyping(tenant: Tenant, visitorKey: string, ticketId: string | null, on: boolean) {
  if (!ticketId) return setEarlyTyping(tenant, visitorKey, on);
  await ownedTicket(tenant, visitorKey, ticketId);
  await setTyping(tenant.workspaceId, ticketId, "visitor", on);
}

/** The visitor says an article solved it: close without paging anyone. */
export async function resolveBySelfServe(tenant: Tenant, visitorKey: string, ticketId: string) {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await ownedTicket(tenant, visitorKey, ticketId);
  await endRun(db, ticketId, "FINISHED");
  await setTags(tenant, ticketId, [...ticket.tags, "self-served"]);
  await appendMessage(tenant, ticketId, { authorType: "SYSTEM", body: "The visitor said a help article solved this." });
  await db.supportTicket.update({ where: { id: ticketId }, data: { status: "SOLVED", solvedAt: new Date() } });
}

/** `custom` marks a line the team wrote; otherwise the chat window words the outcome in the visitor's language. */
export type Handoff = { mode: "live" | "email"; message: string; custom: boolean; email?: string };

/**
 * The handoff line in the language of a translated conversation. `custom` is the team's own wording; without it
 * the English sentence is returned unmarked, and the chat window uses its own.
 */
async function handoffWords(
  tenant: Tenant,
  ticketId: string,
  custom: string | null | undefined,
  english: string,
  deps: TranslationDeps = {},
) {
  const db = workspaceDb(tenant.workspaceId);
  const asWritten = { message: custom || english, custom: Boolean(custom) };
  try {
    const settings = await activeTranslation(tenant, deps);
    const ticket = settings
      ? await db.supportTicket.findFirst({
          where: { id: ticketId, ...tenantWhere(tenant) },
          select: { translateOff: true, visitorLanguage: true },
        })
      : null;
    const to = ticket && !ticket.translateOff ? ticket.visitorLanguage : null;
    if (!to || sameLanguage(to, custom ? settings!.teamLanguage : "en")) return asWritten;
    const message = custom
      ? (await translate(tenant.workspaceId, { text: custom, to }, deps)).text
      : await localize(tenant.workspaceId, english, to, deps);
    return message && message !== asWritten.message ? { message, custom: true } : asWritten;
  } catch (error) {
    // A handoff never fails over a sentence.
    console.error("[support] could not translate the handoff line", error instanceof Error ? error.message : error);
    return asWritten;
  }
}

/** A person is taking over: connected systems hear about it, and a summary is written so they need not read the whole thread. Neither can fail the hand-off. */
async function afterHandover(tenant: Tenant, ticketId: string) {
  await emitSupportEvent(tenant, "conversation.handover", { ticketId });
  // The database tests hand conversations over by the hundred; they must not need Redis.
  if (isTestRun) return;
  try {
    const { enqueueSummary } = await import("@/lib/support-bot/queue");
    await Promise.race([
      enqueueSummary({ ...tenant, ticketId }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("queue timeout")), 1500)),
    ]);
  } catch (error) {
    console.error(
      `[support] could not queue the hand-off summary for ${ticketId}`,
      error instanceof Error ? error.message : error,
    );
  }
}

/** Ask for a person. Online: tell the inbox. Offline: the team answers when it is back, by email once the visitor has left. */
export async function requestPerson(
  tenant: Tenant,
  visitorKey: string,
  ticketId: string,
  input: {
    email?: string | null;
    liveMessage?: string | null;
    offlineMessage?: string | null;
    translation?: TranslationDeps;
    alerts?: AlertQueueDeps;
  } = {},
): Promise<Handoff> {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await ownedTicket(tenant, visitorKey, ticketId);
  const availability = await chatAvailability(tenant);
  const email = input.email?.trim().toLowerCase() || ticket.requesterEmail;
  const handedOff = () => setTags(tenant, ticketId, [...new Set([...ticket.tags, HANDED_OFF_TAG])]);
  // Asking is the visitor's turn, whatever answered automatically before it, and it is new even to someone who had looked.
  const nowWaiting = () =>
    db.supportTicket.update({
      where: { id: ticketId },
      data: { lastMessageAuthor: "VISITOR", lastActivityAt: new Date(Date.now() + 1) },
    });
  if (availability.online) {
    await endRun(db, ticketId, "HANDED");
    await handedOff();
    await appendMessage(tenant, ticketId, { authorType: "NOTE", body: "The visitor asked for a person." });
    await nowWaiting();
    await db.supportTicket.update({ where: { id: ticketId }, data: { status: "OPEN", solvedAt: null } });
    // A conversation someone already holds stays with them; otherwise an online agent with room gets it, or the shared queue.
    if (!ticket.assigneeId) {
      const assigneeId = await autoAssign(tenant, ticketId);
      await notifyAssigned({ ...tenant, ticketId, assigneeId, byUserId: null });
    }
    await queueConversationAlert(tenant, ticketId, "handover", input.alerts);
    await afterHandover(tenant, ticketId);
    return {
      mode: "live",
      ...(await handoffWords(
        tenant,
        ticketId,
        input.liveMessage,
        "A person from the team will reply here shortly.",
        input.translation,
      )),
    };
  }
  const laterByPhone = async (): Promise<Handoff> => {
    await endRun(db, ticketId, "HANDED");
    await handedOff();
    await db.supportTicket.update({ where: { id: ticketId }, data: { status: "OPEN", solvedAt: null } });
    await appendMessage(tenant, ticketId, {
      authorType: "NOTE",
      body: "They asked for a person while nobody was online. A reply here reaches their phone.",
    });
    await nowWaiting();
    await tellPropertyAgent(tenant, ticketId);
    await queueConversationAlert(tenant, ticketId, "handover", input.alerts);
    await afterHandover(tenant, ticketId);
    return {
      mode: "live",
      ...(await handoffWords(
        tenant,
        ticketId,
        null,
        "Nobody is here right now. The team replies here later.",
        input.translation,
      )),
    };
  };
  // On WhatsApp and by text the number they write from is enough to answer.
  if (ticket.channel !== "CHAT") return laterByPhone();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new ChatError("email_required", "Add your email so we can reply when the team is back.");
  await endRun(db, ticketId, "HANDED");
  await handedOff();
  await db.supportTicket.update({ where: { id: ticketId }, data: { requesterEmail: email, status: "OPEN", solvedAt: null } });
  await appendMessage(tenant, ticketId, {
    authorType: "NOTE",
    body: `The visitor asked for a person while nobody was online. A reply is also sent to ${email}.`,
  });
  await nowWaiting();
  await tellPropertyAgent(tenant, ticketId);
  await queueConversationAlert(tenant, ticketId, "handover", input.alerts);
  await afterHandover(tenant, ticketId);
  return {
    mode: "email",
    ...(await handoffWords(
      tenant,
      ticketId,
      input.offlineMessage,
      `Nobody is here right now. The reply comes here and to ${email}.`,
      input.translation,
    )),
    email,
  };
}

/** Thumbs up or down on a bot answer, only for the visitor's own conversation. */
export async function rateBotAnswer(tenant: Tenant, visitorKey: string, ticketId: string, turnId: string, helpful: boolean) {
  const db = workspaceDb(tenant.workspaceId);
  await ownedTicket(tenant, visitorKey, ticketId);
  const { count } = await db.botTurn.updateMany({
    where: { id: turnId, ticketId, ...tenantWhere(tenant) },
    data: { feedback: helpful },
  });
  if (!count) throw new ChatError("not_found", "Answer not found");
}
