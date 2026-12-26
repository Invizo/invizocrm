import { createHash } from "node:crypto";
import { workspaceDb } from "@/lib/db";
import { websiteRules } from "@/lib/support/effective-settings";
import type { ChatPost } from "@/lib/support/attachments";
import {
  ChatError,
  chatStream,
  chatTyping,
  chooseFlowButton,
  pollChat,
  rateBotAnswer,
  requestPerson,
  resolveBySelfServe,
  sendChatMessage,
  type Requester,
} from "@/lib/support/chat";
import { propertyCards, propertyOfPage } from "@/lib/properties/cards";
import { toInternational } from "@/lib/records/values";
import { isListingOrigin } from "@/lib/support/listing-chat";
import { privacyShown } from "@/lib/support/privacy-wording";
import { createGate, type Gate } from "@/lib/support/concurrency";
import { flowOpening } from "@/lib/support-flows/runtime";
import { createLimiter, type Limiter } from "@/lib/support/rate-limit";
import { requireTenant, type Tenant } from "@/lib/support/tenant";
import { withinBusinessHours } from "@/lib/support/presence";
import { rateChat, ratingPending } from "@/lib/support/ratings";
import { HISTORY_MS, signToken, verifyToken, type TokenClaims } from "@/lib/support/widget-token";
import { markPresent } from "@/lib/support/typing";
import { getWidgetByKey, identitySignatureValid, matchQuickReply, originAllowed } from "@/lib/support/widget";
import { publicTeam } from "@/lib/support/widget-team";
import { visitorConversations, visitorSearch } from "@/lib/support/visitor-home";
import { botAnswersFirst, type BotTurnDeps } from "@/lib/support-bot/runtime";

export const CONVERSATION_TTL_MS = 60 * 60 * 1000;

export type PublicErrorCode =
  | "forbidden_origin"
  | "unauthorized"
  | "prechat_required"
  | "rate_limited"
  | "not_found"
  | "flow_changed"
  | "invalid_email"
  | "invalid_phone"
  | "invalid_contact"
  | "phone_required"
  | "contact_required"
  | "privacy_changed";
export class PublicChatError extends Error {
  constructor(
    readonly code: PublicErrorCode,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "PublicChatError";
  }
}

/** Short-lived token for one visitor on one widget key; rotating the key invalidates it. */
export const signConversationToken = (claims: TokenClaims) => signToken(claims, "support-widget");
export const verifyConversationToken = (token: string | null | undefined, now = Date.now()) =>
  verifyToken(token, "support-widget", now);

const GUEST = "guest:";

/** What the browser of a guest, or of someone named without proof, keeps to be recognised again. */
const signResumeToken = (key: string, visitorId: string, now: number) =>
  signToken({ k: key, sub: `${GUEST}${visitorId}`, exp: now + HISTORY_MS }, "support-widget-resume");

/**
 * The visitor this browser was before, if its token is good for this widget and the visitor still exists. `userId` is
 * the name the host gives them now. It must be the one they had then, so on a shared computer nobody inherits a chat.
 */
async function returningVisitor(
  widget: { key: string; workspaceId: string; websiteId: number },
  token: string | null | undefined,
  now: number,
  userId: string | null,
) {
  const claims = verifyToken(token, "support-widget-resume", now);
  if (claims?.k !== widget.key || !claims.sub.startsWith(GUEST)) return null;
  const db = workspaceDb(widget.workspaceId);
  const id = claims.sub.slice(GUEST.length);
  const named = await db.supportIdentity.findUnique({
    where: { websiteId_userKey: { websiteId: widget.websiteId, userKey: `visitor-${id}` } },
    select: { userId: true },
  });
  if ((named?.userId ?? null) !== userId) return null;
  return db.supportVisitor.findFirst({
    where: { id, websiteId: widget.websiteId },
    select: { id: true, name: true, email: true, phone: true, fields: true },
  });
}

// An open chat asks for replies every 3 seconds (20 a minute) and says "typing" as often, so the budgets are sized
// in open chats: about 6 windows for one visitor, 300 for one widget, 600 for a workspace. One visitor can no longer
// use up the widget's budget for everyone else.
const visitorLimiter = createLimiter({ limit: 300, windowMs: 60_000, maxKeys: 50_000 });
const keyLimiter = createLimiter({ limit: 6000, windowMs: 60_000 });
// New sessions (one per page that loads the chat) are counted apart from the traffic of chats already open.
const sessionLimiter = createLimiter({ limit: 600, windowMs: 60_000 });
// A workspace's keys share a larger budget, so many keys cannot add up to unbounded load.
const workspaceLimiter = createLimiter({ limit: 12_000, windowMs: 60_000 });
const keyGate = createGate(6);
const workspaceGate = createGate(20);

/** Runs slow work (model calls) under a per-key and per-workspace concurrency cap; excess is refused fast. */
export async function withCapacity<T>(
  ctx: { widget: { key: string }; tenant: { workspaceId: string } },
  work: () => Promise<T>,
  gates: { key?: Gate; workspace?: Gate } = {},
): Promise<T> {
  const releaseKey = (gates.key ?? keyGate).enter(ctx.widget.key);
  if (!releaseKey) throw new PublicChatError("rate_limited", "The chat is busy. Try again in a moment.", 429);
  const releaseWorkspace = (gates.workspace ?? workspaceGate).enter(ctx.tenant.workspaceId);
  if (!releaseWorkspace) {
    releaseKey();
    throw new PublicChatError("rate_limited", "The chat is busy. Try again in a moment.", 429);
  }
  try {
    return await work();
  } finally {
    releaseWorkspace();
    releaseKey();
  }
}

export type PrechatInput = Record<string, string>;

export const MAX_ATTRIBUTES = 10;
export type IdentityInput = {
  userId: string;
  email?: string | null;
  name?: string | null;
  signature?: string | null;
  attributes?: Record<string, unknown> | null;
};

/** Keeps the first 10 text, number or true/false values; everything is stored as given and shown as text. */
export function cleanAttributes(raw: Record<string, unknown> | null | undefined) {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (Object.keys(out).length >= MAX_ATTRIBUTES) break;
    const name = key.trim().slice(0, 40);
    if (!name) continue;
    if (typeof value === "string") out[name] = value.slice(0, 200);
    else if ((typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean") out[name] = value;
  }
  return out;
}

const userKeyFor = (userId: string) => `user-${createHash("sha256").update(userId).digest("hex").slice(0, 32)}`;
/** The host page a visitor started on: a path only, at most 300 characters; anything else is not stored. */
export function cleanHostPath(value: string | null | undefined) {
  const path = value?.trim().split(/[?#]/)[0] ?? "";
  return path.startsWith("/") && !path.startsWith("//") ? path.slice(0, 300) : null;
}
const countryOf = async (workspaceId: string) =>
  (await workspaceDb(workspaceId).workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { country: true } })).country;
const validEmail = (value: string | null | undefined) =>
  value && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? value.trim().toLowerCase().slice(0, 200) : null;

/** Opens a conversation. Someone the site has signed in skips the form; anyone else fills the website's pre-chat fields once per browser. */
export async function openSession(
  key: string,
  input: {
    origin: string | null;
    hostPath?: string | null;
    prechat?: PrechatInput | null;
    privacy?: string | null;
    identity?: IdentityInput | null;
    resume?: string | null;
    continueToken?: string | null;
  },
  options: { limiter?: Limiter; now?: number } = {},
) {
  const widget = await getWidgetByKey(key);
  if (!widget) throw new PublicChatError("not_found", "Unknown widget", 404);
  const db = workspaceDb(widget.workspaceId);
  const now = options.now ?? Date.now();
  const exp = now + CONVERSATION_TTL_MS;
  // An emailed link is its own proof and is opened on our page, not on a listed site.
  const emailed = input.continueToken ? verifyToken(input.continueToken, "support-widget-continue", now) : null;
  if (input.continueToken && (emailed?.k !== key || !emailed.sub.startsWith("ticket:")))
    throw new PublicChatError("unauthorized", "This link has expired. Start a new chat on the website.", 401);
  if (
    !emailed &&
    !originAllowed(input.origin, widget.allowedDomains) &&
    !(await isListingOrigin({ workspaceId: widget.workspaceId, websiteId: widget.websiteId }, input.origin))
  )
    throw new PublicChatError("forbidden_origin", "This site is not allowed to use the chat", 403);
  if (!(options.limiter ?? sessionLimiter).take(`session:${key}`))
    throw new PublicChatError("rate_limited", "Too many requests", 429);
  if (emailed)
    return {
      token: signConversationToken({ k: key, sub: `chat:${emailed.sub.slice(7)}`, exp }),
      identified: true,
      history: true,
      fields: [] as never[],
      hasEmail: true,
      resume: undefined,
    };

  const identity = input.identity?.userId?.trim() ? input.identity : null;
  // With secure mode on, someone named without a valid signature is an anonymous visitor.
  const signed = identity
    ? identitySignatureValid(widget.identitySecretEncrypted, identity.userId.trim(), identity.signature)
    : false;
  const accepted = identity && (widget.secureMode ? signed : true) ? identity : null;
  if (accepted) {
    const userId = accepted.userId.trim().slice(0, 200);
    const profile = {
      userId,
      email: validEmail(accepted.email),
      name: accepted.name?.trim().slice(0, 120) || null,
      attributes: cleanAttributes(accepted.attributes),
      verified: signed,
    };
    const scope = { workspaceId: widget.workspaceId, websiteId: widget.websiteId };
    // Anyone can write a name into the page. Without a signature it only labels the conversations of this browser,
    // and never opens those that the same name had in another one.
    if (!signed) {
      const before = await returningVisitor(widget, input.resume, now, userId);
      const visitor =
        before ??
        (await db.supportVisitor.create({
          data: { ...scope, name: profile.name, email: profile.email, fields: {}, page: cleanHostPath(input.hostPath) },
        }));
      const userKey = `visitor-${visitor.id}`;
      await db.supportIdentity.upsert({
        where: { websiteId_userKey: { websiteId: widget.websiteId, userKey } },
        create: { ...scope, ...profile, userKey },
        update: profile,
      });
      return {
        token: signConversationToken({ k: key, sub: `${GUEST}${visitor.id}`, exp }),
        identified: Boolean(profile.email),
        history: Boolean(before),
        fields: [] as never[],
        resume: signResumeToken(key, visitor.id, now),
      };
    }
    const userKey = userKeyFor(userId);
    await db.supportIdentity.upsert({
      where: { websiteId_userKey: { websiteId: widget.websiteId, userKey } },
      create: { ...scope, ...profile, userKey },
      update: profile,
    });
    return {
      token: signConversationToken({ k: key, sub: `user:${userKey}`, exp }),
      identified: true,
      history: true,
      fields: [] as never[],
    };
  }

  const fields = widget.prechatFields as { key: string; label: string; required: boolean }[];
  const given = input.prechat ?? {};
  const clean = Object.fromEntries(fields.map((f) => [f.key, (given[f.key] ?? "").trim().slice(0, 200)]).filter(([, v]) => v));
  // Only a visitor the host says nothing about may be recognised: a named user on a shared computer never inherits a guest's chat.
  const guest = !input.identity ? await returningVisitor(widget, input.resume, now, null) : null;
  const kept = (guest?.fields as Record<string, string> | null) ?? {};
  const answers: Record<string, string> = {
    ...kept,
    ...(guest?.name ? { name: guest.name } : {}),
    ...(guest?.email ? { email: guest.email } : {}),
    ...clean,
  };
  const missing = fields.filter((f) => f.required && !answers[f.key]?.trim());
  if (missing.length)
    throw new PublicChatError("prechat_required", `Please fill in: ${missing.map((f) => f.label).join(", ")}`, 422);
  const phone = clean.phone ? toInternational(clean.phone, await countryOf(widget.workspaceId)) : (guest?.phone ?? null);
  if (clean.phone && !phone) throw new PublicChatError("invalid_phone", "Enter a valid phone number", 400);
  if (phone) answers.phone = phone;
  const seen =
    Object.keys(clean).length && input.privacy && privacyShown(widget, input.privacy)
      ? { consentText: input.privacy, consentAt: new Date(now) }
      : {};
  const profile = { name: answers.name ?? null, email: validEmail(answers.email), phone, fields: answers, ...seen };
  const visitor = !guest
    ? await db.supportVisitor.create({
        data: { workspaceId: widget.workspaceId, websiteId: widget.websiteId, ...profile, page: cleanHostPath(input.hostPath) },
      })
    : Object.keys(clean).length
      ? await db.supportVisitor.update({ where: { id: guest.id }, data: profile })
      : guest;
  return {
    token: signConversationToken({ k: key, sub: `${GUEST}${visitor.id}`, exp }),
    identified: false,
    history: Boolean(guest),
    fields,
    hasEmail: Boolean(visitor.email),
    resume: input.identity ? undefined : signResumeToken(key, visitor.id, now),
  };
}

/** `only` is set for someone who came by an emailed link: that one conversation is all they can reach. */
export type PublicContext = {
  only: string | null;
  tenant: Tenant;
  subject: string;
  visitorKey: string;
  widget: NonNullable<Awaited<ReturnType<typeof getWidgetByKey>>>;
  visitorId: string | null;
};

/** Bearer conversation token for this key; a rotated key or a stale token fails. */
export async function authenticatePublic(
  key: string,
  token: string | null,
  options: { limiter?: Limiter } = {},
): Promise<PublicContext> {
  const claims = verifyConversationToken(token);
  const widget = claims?.k === key ? await getWidgetByKey(key) : null;
  if (!claims || !widget) throw new PublicChatError("unauthorized", "Unauthorized", 401);
  if (!visitorLimiter.take(`${key}:${claims.sub}`)) throw new PublicChatError("rate_limited", "Too many requests", 429);
  if (!(options.limiter ?? keyLimiter).take(`msg:${key}`)) throw new PublicChatError("rate_limited", "Too many requests", 429);
  if (!workspaceLimiter.take(`workspace:${widget.workspaceId}`))
    throw new PublicChatError("rate_limited", "Too many requests", 429);
  const visitorId = claims.sub.startsWith(GUEST) ? claims.sub.slice(GUEST.length) : null;
  const only = claims.sub.startsWith("chat:") ? claims.sub.slice(5) : null;
  const db = workspaceDb(widget.workspaceId);
  const linked = only
    ? await db.supportTicket.findFirst({
        where: { id: only, workspaceId: widget.workspaceId, websiteId: widget.websiteId },
        select: { visitorKey: true },
      })
    : null;
  if (only && !linked?.visitorKey) throw new PublicChatError("unauthorized", "Unauthorized", 401);
  return {
    only,
    tenant: requireTenant({ workspaceId: widget.workspaceId, websiteId: widget.websiteId }),
    subject: claims.sub,
    // Guests get a stable key of their own, so ownership checks work the same way for everyone.
    visitorKey: linked?.visitorKey
      ? linked.visitorKey
      : claims.sub.startsWith("user:")
        ? claims.sub.slice(5)
        : `visitor-${visitorId}`,
    widget,
    visitorId,
  };
}

function reachable(ctx: PublicContext, ticketId: string) {
  if (ctx.only && ticketId !== ctx.only) throw new PublicChatError("not_found", "Conversation not found", 404);
}

/** Who to file the conversation under: the answers of the pre-chat form, else what the host identified. */
/** The page the visitor is on, and the home it shows. The chat only names the page; which home that is, is looked up here. */
async function placeOf(
  ctx: PublicContext,
  path: string | null | undefined,
): Promise<Pick<Requester, "page" | "propertyId" | "here">> {
  const page = ctx.only ? null : cleanHostPath(path);
  if (!page) return {};
  return { page, propertyId: await propertyOfPage(workspaceDb(ctx.tenant.workspaceId), page), here: true };
}

/** Who writes and from where. When the chat does not say, the page it first opened on counts. */
async function requesterFor(ctx: PublicContext, path?: string | null): Promise<Requester | undefined> {
  const who = await personFor(ctx);
  const place = await placeOf(ctx, path ?? null);
  if (!place.page && who?.page && !ctx.only)
    return { ...who, propertyId: await propertyOfPage(workspaceDb(ctx.tenant.workspaceId), who.page) };
  return who || place.page ? { ...who, ...place } : undefined;
}

/** The home the chat shows above the conversation: the one on the page, else the one the conversation is about. */
export async function publicAbout(ctx: PublicContext, input: { path?: string | null; ticketId?: string | null }) {
  const db = workspaceDb(ctx.tenant.workspaceId);
  if (input.ticketId) reachable(ctx, input.ticketId);
  const ticketId = ctx.only ?? input.ticketId;
  const { propertyId } = await placeOf(ctx, input.path);
  const kept =
    propertyId || !ticketId
      ? null
      : await db.supportTicket.findFirst({
          where: { id: ticketId, websiteId: ctx.tenant.websiteId, visitorKey: ctx.visitorKey },
          select: { propertyId: true },
        });
  const id = propertyId ?? kept?.propertyId;
  const home = id ? (await propertyCards(db, [id])).get(id) : null;
  return { home: home?.live ? home : null };
}

async function personFor(ctx: PublicContext): Promise<Requester | undefined> {
  const db = workspaceDb(ctx.tenant.workspaceId);
  const visitor = ctx.visitorId
    ? await db.supportVisitor.findFirst({
        where: { id: ctx.visitorId, websiteId: ctx.tenant.websiteId },
        select: { id: true, name: true, email: true, phone: true, page: true },
      })
    : null;
  const known = visitor
    ? { name: visitor.name, email: visitor.email, phone: visitor.phone, page: visitor.page, visitorId: visitor.id }
    : null;
  if (known?.email) return known;
  const identity = await db.supportIdentity.findUnique({
    where: { websiteId_userKey: { websiteId: ctx.tenant.websiteId, userKey: ctx.visitorKey } },
    select: { name: true, email: true },
  });
  return identity ? { ...known, name: identity.name ?? known?.name, email: identity.email } : (known ?? undefined);
}

async function away(ctx: PublicContext, now = new Date()) {
  return !withinBusinessHours((await websiteRules(ctx.tenant)).hours, now);
}

export async function publicSend(ctx: PublicContext, input: ChatPost & { path?: string | null }, bot?: BotTurnDeps) {
  const replies = ctx.widget.quickReplies as { keyword: string; reply: string }[];
  // A bot that answers first takes every chat, whatever the hour.
  const first = await botAnswersFirst(ctx.tenant);
  // The leave-a-message form outside hours goes straight to the team, not to the bot.
  const messageOnly = !first && ctx.widget.offlineMode === "form" && (await away(ctx));
  const result = await sendChatMessage(ctx.tenant, ctx.visitorKey, ctx.only ? { ...input, ticketId: ctx.only } : input, {
    // An emailed link proves an inbox, not a session, so the bot runs no action for it.
    bot: ctx.only ? { ...bot, noActions: true } : bot,
    skipBot: (!ctx.widget.botFirst && !first) || messageOnly,
    quickReply: messageOnly ? null : matchQuickReply(input.message, replies),
    requester: await requesterFor(ctx, input.path),
    // Outside hours with the leave-a-message form, the message is for the team. An emailed link starts nothing new.
    flows: messageOnly ? undefined : { path: input.path ?? null, start: !ctx.only },
  });
  await keepFlowEmail(ctx, "flowEmail" in result ? result.flowEmail : undefined);
  return result;
}

/** An address given to a flow is the visitor's, as one typed into the email prompt is. */
async function keepFlowEmail(ctx: PublicContext, email: string | undefined) {
  if (email && ctx.visitorId) await publicIdentify(ctx, email);
}

/** What a flow shows before the visitor does anything. Read only. */
export async function publicOpening(ctx: PublicContext, path: string | null) {
  const messageOnly = !(await botAnswersFirst(ctx.tenant)) && ctx.widget.offlineMode === "form" && (await away(ctx));
  return { opening: ctx.only || messageOnly ? null : await flowOpening(ctx.tenant, path) };
}

export async function publicChoose(
  ctx: PublicContext,
  input: {
    ticketId?: string | null;
    flowId?: string | null;
    versionId?: string | null;
    stepId: string;
    optionId: string;
    path: string | null;
    lang?: string | null;
  },
  bot?: BotTurnDeps,
) {
  if (input.ticketId) reachable(ctx, input.ticketId);
  else if (ctx.only) throw new PublicChatError("not_found", "Conversation not found", 404);
  // Nothing is offered while only the leave-a-message form is on, so a late press does not start a flow either.
  else if (!(await publicOpening(ctx, input.path)).opening)
    throw new PublicChatError("flow_changed", "This step is no longer open.", 409);
  const result = await chooseFlowButton(ctx.tenant, ctx.visitorKey, input, {
    bot,
    requester: await requesterFor(ctx, input.path),
  });
  return result;
}

/** The visitor's change stream. While it is open the conversation counts as present, as it does while their chat polls. */
export async function publicStream(ctx: PublicContext, ticketId: string, signal: AbortSignal) {
  reachable(ctx, ticketId);
  return chatStream(ctx.tenant, ctx.visitorKey, ticketId, signal, () => markPresent(ctx.tenant.workspaceId, ticketId));
}

/** `rate` asks the visitor for a rating once an agent has closed the chat. */
export async function publicPoll(ctx: PublicContext, ticketId: string, after: Date | null) {
  reachable(ctx, ticketId);
  const result = await pollChat(ctx.tenant, ctx.visitorKey, ticketId, after);
  // While their chat is asking for replies, they are not emailed.
  await markPresent(ctx.tenant.workspaceId, ticketId);
  return { ...result, rate: result.status === "SOLVED" ? await ratingPending(ctx.tenant, ticketId) : false };
}

/**
 * The latest conversation of a user the host identified, or of a guest back in the same browser. A guest's token
 * reaches only the tickets filed under its own visitor row, and so does that of a user named without proof.
 */
export async function publicHistory(ctx: PublicContext) {
  const db = workspaceDb(ctx.tenant.workspaceId);
  if (ctx.only) return { ticketId: ctx.only, ...(await publicPoll(ctx, ctx.only, null)) };
  if (!ctx.subject.startsWith("user:") && !ctx.visitorId) return { ticketId: null, messages: [] };
  const ticket = await db.supportTicket.findFirst({
    where: {
      workspaceId: ctx.tenant.workspaceId,
      websiteId: ctx.tenant.websiteId,
      visitorKey: ctx.visitorKey,
      lastActivityAt: { gte: new Date(Date.now() - HISTORY_MS) },
    },
    orderBy: { lastActivityAt: "desc" },
    select: { id: true },
  });
  if (!ticket) return { ticketId: null, messages: [] };
  return { ticketId: ticket.id, ...(await publicPoll(ctx, ticket.id, null)) };
}

export async function publicTyping(ctx: PublicContext, ticketId: string | null, on: boolean) {
  if (ticketId) reachable(ctx, ticketId);
  // An emailed link reaches one existing conversation, so it never announces a new one.
  else if (ctx.only) return;
  await chatTyping(ctx.tenant, ctx.visitorKey, ticketId, on);
}
export async function publicRating(
  ctx: PublicContext,
  ticketId: string,
  value: "happy" | "neutral" | "unhappy",
  comment?: string | null,
) {
  reachable(ctx, ticketId);
  return rateChat(ctx.tenant, ctx.visitorKey, ticketId, value, comment);
}
export async function publicRate(ctx: PublicContext, ticketId: string, turnId: string, helpful: boolean) {
  reachable(ctx, ticketId);
  return rateBotAnswer(ctx.tenant, ctx.visitorKey, ticketId, turnId, helpful);
}

export async function publicResolve(ctx: PublicContext, ticketId: string) {
  reachable(ctx, ticketId);
  await resolveBySelfServe(ctx.tenant, ctx.visitorKey, ticketId);
}

export async function publicHandoff(ctx: PublicContext, ticketId: string, email?: string | null) {
  reachable(ctx, ticketId);
  // An address typed into the away form belongs to the visitor, not only to this conversation.
  const typed = email?.trim().toLowerCase();
  if (ctx.visitorId && typed && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) await publicIdentify(ctx, typed);
  const known = await personFor(ctx);
  const messages = ctx.widget.autoMessages as { away?: string; handoff?: string };
  // The pre-chat or identified email is reused, so the visitor is not asked again after a hand-off.
  return requestPerson(ctx.tenant, ctx.visitorKey, ticketId, {
    email: email ?? known?.email ?? null,
    liveMessage: messages.handoff,
    offlineMessage: messages.away,
  });
}

/** A guest gives their email mid-chat: it is kept for later messages, and conversations that had no address learn it now. */
export async function publicIdentify(ctx: PublicContext, email: string) {
  const db = workspaceDb(ctx.tenant.workspaceId);
  if (!ctx.visitorId) throw new PublicChatError("forbidden_origin", "This conversation is already identified", 403);
  const clean = email.trim().toLowerCase();
  const visitor = await db.supportVisitor.findFirst({
    where: { id: ctx.visitorId, websiteId: ctx.tenant.websiteId },
    select: { fields: true },
  });
  if (!visitor) throw new PublicChatError("unauthorized", "Unauthorized", 401);
  await db.supportVisitor.update({
    where: { id: ctx.visitorId },
    data: { email: clean, fields: { ...((visitor.fields as Record<string, string> | null) ?? {}), email: clean } },
  });
  await db.supportTicket.updateMany({
    where: { visitorId: ctx.visitorId, websiteId: ctx.tenant.websiteId, requesterEmail: null },
    data: { requesterEmail: clean },
  });
  return { ok: true as const };
}

/** The visitor pressed yes or no under a question the bot asked before changing something. */
export async function publicConfirm(
  ctx: PublicContext,
  input: { ticketId: string; runId: string; yes: boolean },
  bot?: BotTurnDeps,
) {
  reachable(ctx, input.ticketId);
  // The same rule as for a message: an emailed link runs nothing.
  if (ctx.only) throw new PublicChatError("not_found", "Conversation not found", 404);
  const result = await (await import("@/lib/support-bot/actions/confirm")).answerConfirm(ctx.tenant, ctx.visitorKey, input, bot);
  return { ...result, ...(await pollChat(ctx.tenant, ctx.visitorKey, input.ticketId, null)) };
}

export const publicSearch = (ctx: PublicContext, query: string) => visitorSearch(ctx.tenant, ctx.subject, query);

export async function publicConversations(ctx: PublicContext) {
  return { conversations: await visitorConversations(ctx.tenant, ctx.visitorKey, ctx.only) };
}

/** The header's availability, asked again while a chat stays open. */
export const publicHeader = (ctx: PublicContext) => publicTeam(ctx.tenant, ctx.widget.showTeam);

export { ChatError };
