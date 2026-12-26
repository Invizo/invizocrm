import { Prisma } from "@prisma/client";
import { workspaceDb } from "@/lib/db";
import { websiteRules, type TranslationSettings } from "@/lib/support/effective-settings";
import { baseOf, missingLinks, sameLanguage, type Translation } from "@/lib/support/languages";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { TicketNotFoundError } from "@/lib/support/tickets";
import { translate, TranslateError, translationAvailability, type TranslateDeps } from "@/lib/support/translate";

export type TranslationDeps = TranslateDeps & {
  enqueue?: (data: { workspaceId: string; websiteId: number; ticketId: string }) => Promise<unknown>;
};

export type { TranslationSettings };

/** The website's own translation settings when it has them, otherwise the workspace default. */
export async function translationSettings(tenant: Tenant): Promise<TranslationSettings> {
  return (await websiteRules(tenant)).translation;
}

/** The settings, only while translation can actually run for this website. */
export async function activeTranslation(tenant: Tenant, deps: TranslationDeps = {}) {
  const settings = await translationSettings(tenant);
  if (!settings.enabled) return null;
  return (await translationAvailability(tenant.workspaceId, deps)) === "ready" ? settings : null;
}

const TICKET = { id: true, subject: true, translateOff: true, visitorLanguage: true, translatedSubject: true } as const;
const loadTicket = async (tenant: Tenant, ticketId: string) => {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await db.supportTicket.findFirst({ where: { id: ticketId, ...tenantWhere(tenant) }, select: TICKET });
  if (!ticket) throw new TicketNotFoundError();
  return ticket;
};

/** The language a reply has to be translated into, or null when it goes out as written. */
export function replyLanguage(
  ticket: { translateOff: boolean; visitorLanguage: string | null },
  settings: TranslationSettings | null,
) {
  if (!settings || ticket.translateOff || !ticket.visitorLanguage) return null;
  return sameLanguage(ticket.visitorLanguage, settings.teamLanguage) ? null : ticket.visitorLanguage;
}

/** A short message is easily mistaken for another language, so it only decides when nothing else has. */
const DECIDES_FROM = 20;

export async function rememberLanguage(tenant: Tenant, ticketId: string, language: string, length: number) {
  const db = workspaceDb(tenant.workspaceId);
  if (baseOf(language) === "und") return;
  await db.supportTicket.updateMany({
    where: { id: ticketId, ...tenantWhere(tenant), ...(length < DECIDES_FROM ? { visitorLanguage: null } : {}) },
    data: { visitorLanguage: language },
  });
}

const save = (tenant: Tenant, messageId: string, translation: Translation) =>
  workspaceDb(tenant.workspaceId).supportMessage.updateMany({
    where: { id: messageId, ...tenantWhere(tenant) },
    data: { translation: translation as Prisma.InputJsonValue },
  });

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Stores what a visitor message says to the team, and what that tells about the conversation. */
export async function recordIncoming(
  tenant: Tenant,
  message: { id: string; ticketId: string; body: string },
  translation: Translation,
  deps: TranslationDeps = {},
) {
  const db = workspaceDb(tenant.workspaceId);
  await save(tenant, message.id, translation);
  if ((translation.status !== "done" && translation.status !== "same") || !translation.from) return;
  await rememberLanguage(tenant, message.ticketId, translation.from, message.body.length);
  if (translation.status !== "done" || !translation.text || !translation.to) return;
  const ticket = await loadTicket(tenant, message.ticketId);
  if (ticket.translatedSubject || ticket.subject === "(no subject)") return;
  // A chat takes its subject from the first message, which is translated already.
  let subject: string | null = oneLine(message.body).startsWith(ticket.subject) ? oneLine(translation.text).slice(0, 80) : null;
  if (!subject) {
    const found = await translate(tenant.workspaceId, { text: ticket.subject, to: translation.to }, deps).catch(() => null);
    subject = found && !found.same ? oneLine(found.text).slice(0, 200) : null;
  }
  if (subject)
    await db.supportTicket.updateMany({ where: { id: ticket.id, ...tenantWhere(tenant) }, data: { translatedSubject: subject } });
}

/** Puts one message into the team's language. Notes are the team's own words and are never sent anywhere. */
export async function translateMessage(
  tenant: Tenant,
  messageId: string,
  settings: TranslationSettings,
  deps: TranslationDeps = {},
): Promise<Translation | null> {
  const db = workspaceDb(tenant.workspaceId);
  const message = await db.supportMessage.findFirst({
    where: { id: messageId, ...tenantWhere(tenant) },
    select: { id: true, ticketId: true, authorType: true, body: true },
  });
  if (!message || message.authorType === "NOTE") return null;
  let translation: Translation;
  try {
    const found = await translate(tenant.workspaceId, { text: message.body, to: settings.teamLanguage }, deps);
    translation = found.same
      ? { status: "same", from: found.language, to: settings.teamLanguage }
      : { status: "done", from: found.language, to: settings.teamLanguage, text: found.text };
  } catch (error) {
    if (!(error instanceof TranslateError)) throw error;
    // Too long is skipped on purpose; it is not a failure of the provider.
    translation = { status: error.code === "too_long" ? "skipped" : "failed", reason: error.code };
  }
  if (message.authorType === "VISITOR") await recordIncoming(tenant, message, translation, deps);
  else await save(tenant, message.id, translation);
  return translation;
}

const ENQUEUE_WAIT_MS = 2000;

async function addJob(data: { workspaceId: string; websiteId: number; ticketId: string }) {
  const { enqueueTranslation } = await import("@/lib/support-bot/queue");
  await enqueueTranslation(data);
}

/**
 * Marks what a visitor, or the bot, wrote since `since` as waiting and hands it to the worker, so nobody's send
 * waits for a model. If the queue is down the messages stay waiting and the inbox offers to translate them.
 */
export async function queueTranslations(tenant: Tenant, ticketId: string, since: Date, deps: TranslationDeps = {}) {
  const db = workspaceDb(tenant.workspaceId);
  try {
    if (!(await activeTranslation(tenant, deps))) return 0;
    const ticket = await loadTicket(tenant, ticketId);
    if (ticket.translateOff) return 0;
    const rows = await db.supportMessage.findMany({
      where: {
        ticketId,
        ...tenantWhere(tenant),
        createdAt: { gte: since },
        authorType: { in: ["VISITOR", "SYSTEM"] },
        translation: { equals: Prisma.DbNull },
      },
      select: { id: true, authorType: true, attachments: true },
    });
    // Of the automatic lines only the bot's answers are in the visitor's language.
    const ids = rows
      .filter((r) => r.authorType === "VISITOR" || (r.attachments as { bot?: unknown } | null)?.bot)
      .map((r) => r.id);
    if (!ids.length) return 0;
    await db.supportMessage.updateMany({
      where: { id: { in: ids }, ...tenantWhere(tenant) },
      data: { translation: { status: "pending" } },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      (deps.enqueue ?? addJob)({ ...tenant, ticketId }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("queue timeout")), ENQUEUE_WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    return ids.length;
  } catch (error) {
    // The message itself is safely stored; translation must never fail a send or an inbound email.
    console.error("[support] could not queue a translation", error instanceof Error ? error.message : error);
    return 0;
  }
}

/** The worker's job: everything waiting in one conversation, oldest first so the first message sets the language. */
export async function runPendingTranslations(tenant: Tenant, ticketId: string, deps: TranslationDeps = {}) {
  const db = workspaceDb(tenant.workspaceId);
  const rows = await db.supportMessage.findMany({
    where: { ticketId, ...tenantWhere(tenant), translation: { path: ["status"], equals: "pending" } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
    take: 50,
  });
  if (!rows.length) return 0;
  const settings = await translationSettings(tenant);
  // A worker started without a provider is the one at fault: the messages stay waiting, and the job is tried again.
  if (settings.enabled && (await translationAvailability(tenant.workspaceId, deps)) === "no_provider")
    throw new TranslateError("unavailable");
  for (const row of rows) {
    if (settings.enabled) await translateMessage(tenant, row.id, settings, deps);
    else await save(tenant, row.id, { status: "skipped", reason: "off" });
  }
  return rows.length;
}

export const MAX_REQUESTED = 20;

/** A teammate asked: translate now, try again, or translate a message from before translation was on. */
export async function requestTranslations(tenant: Tenant, ticketId: string, messageIds: string[], deps: TranslationDeps = {}) {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await loadTicket(tenant, ticketId);
  const settings = await translationSettings(tenant);
  if (!settings.enabled || ticket.translateOff) throw new TranslateError("unavailable");
  const rows = await db.supportMessage.findMany({
    where: { id: { in: messageIds.slice(0, MAX_REQUESTED) }, ticketId, ...tenantWhere(tenant), authorType: { not: "NOTE" } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  const results: (Translation | null)[] = [];
  for (const row of rows) results.push(await translateMessage(tenant, row.id, settings, deps));
  return results;
}

export type ReplyPreview = { to: string; translation: string; same: boolean; missing: string[]; back: string | null };

export async function previewReply(
  tenant: Tenant,
  ticketId: string,
  input: { text: string; backCheck?: boolean },
  deps: TranslationDeps = {},
): Promise<ReplyPreview> {
  const [ticket, settings] = await Promise.all([loadTicket(tenant, ticketId), activeTranslation(tenant, deps)]);
  const to = replyLanguage(ticket, settings);
  if (!to) throw new TranslateError("unavailable");
  const found = await translate(tenant.workspaceId, { text: input.text, to }, deps);
  const back =
    input.backCheck && !found.same
      ? (await translate(tenant.workspaceId, { text: found.text, to: settings!.teamLanguage }, deps)).text
      : null;
  return { to, translation: found.text, same: found.same, missing: missingLinks(input.text, found.text), back };
}

export class PreviewRequiredError extends Error {
  constructor() {
    super("Check the translation before sending, or send the reply as written.");
    this.name = "PreviewRequiredError";
  }
}

export type Outgoing = {
  body: string;
  translation: Translation | null;
  /** What to add under an email, when the visitor is told. */ original: string | null;
  language: string | null;
};

/**
 * What the visitor receives for a reply. A previewed translation is taken as sent: the same teammate could have
 * typed anything. Nothing is returned, so nothing is sent, when a wanted translation fails.
 */
export async function outgoingReply(
  tenant: Tenant,
  ticketId: string,
  input: { body: string; translated?: string | null; asWritten?: boolean },
  deps: TranslationDeps = {},
): Promise<Outgoing> {
  const plain: Outgoing = { body: input.body, translation: null, original: null, language: null };
  if (input.asWritten) return plain;
  const ticket = await loadTicket(tenant, ticketId);
  const settings = await translationSettings(tenant);
  const to = replyLanguage(ticket, settings.enabled ? settings : null);
  if (!to) return plain;
  let translated = input.translated?.trim();
  if (!translated) {
    // With the provider gone or consent withdrawn, replies are what the teammate typed.
    if (!(await activeTranslation(tenant, deps))) return plain;
    if (settings.review) throw new PreviewRequiredError();
    const found = await translate(tenant.workspaceId, { text: input.body, to }, deps);
    if (found.same) return plain;
    translated = found.text;
  }
  if (translated === input.body.trim()) return plain;
  return {
    body: translated,
    translation: { status: "done", from: settings.teamLanguage, to, text: input.body },
    original: settings.mark ? input.body : null,
    language: to,
  };
}
