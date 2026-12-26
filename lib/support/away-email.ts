/**
 * A visitor who closed the page before the team answered gets one email with a link back to the conversation.
 * One email per absence: `awayEmailAt` is set by the first reply they missed and cleared when they return.
 */
import { workspaceDb } from "@/lib/db";
import { homeBlock } from "@/lib/mail/home-block";
import { mailBody } from "@/lib/mail/layout";
import type { Mail } from "@/lib/mail/types";
import { queueMail } from "@/lib/outbox/queue";
import { cardPrice } from "@/lib/properties/card-words";
import { propertyCards } from "@/lib/properties/cards";
import { enqueue, JOB_ATTEMPTS, type JobData } from "@/lib/queue/jobs";
import { appAddress } from "@/lib/settings/address";
import { plainText } from "@/lib/support/markdown";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { ensureWidget } from "@/lib/support/widget";
import { shownBody, widgetLanguage, WIDGET_LANGUAGES, WIDGET_STRINGS, type WidgetLanguage } from "@/lib/support/widget-strings";
import { continuePath } from "@/lib/support/widget-token";

/** Time for the visitor to come back on their own, and for the teammate to finish answering. */
export const AWAY_WAIT_MS = 2 * 60_000;
const SHOWN_REPLIES = 5;

type Words = { subject: string; intro: string; more: string; action: string; footer: string };
const WORDS: Record<WidgetLanguage, Words> = {
  en: {
    subject: "{team} replied to you",
    intro: "You left the chat before the answer arrived. Here it is:",
    more: "There is more in the chat.",
    action: "Continue the chat",
    footer:
      "Please reply in the chat. Answers to this email are not read. The link opens your conversation, so do not forward it.",
  },
  de: {
    subject: "{team} hat Ihnen geantwortet",
    intro: "Sie haben den Chat verlassen, bevor die Antwort kam. Hier ist sie:",
    more: "Im Chat steht noch mehr.",
    action: "Chat fortsetzen",
    footer:
      "Bitte antworten Sie im Chat. Antworten auf diese E-Mail werden nicht gelesen. Der Link öffnet Ihre Unterhaltung, leiten Sie ihn daher nicht weiter.",
  },
  fr: {
    subject: "{team} vous a répondu",
    intro: "Vous avez quitté le chat avant l'arrivée de la réponse. La voici :",
    more: "La suite se trouve dans le chat.",
    action: "Reprendre le chat",
    footer:
      "Merci de répondre dans le chat. Les réponses à cet e-mail ne sont pas lues. Le lien ouvre votre conversation, ne le transférez donc pas.",
  },
  es: {
    subject: "{team} le ha respondido",
    intro: "Salió del chat antes de que llegara la respuesta. Aquí la tiene:",
    more: "Hay más en el chat.",
    action: "Continuar el chat",
    footer:
      "Responda en el chat. Las respuestas a este correo no se leen. El enlace abre su conversación, así que no lo reenvíe.",
  },
  it: {
    subject: "{team} ti ha risposto",
    intro: "Hai lasciato la chat prima che arrivasse la risposta. Eccola:",
    more: "Nella chat c'è altro.",
    action: "Continua la chat",
    footer:
      "Rispondi nella chat. Le risposte a questa email non vengono lette. Il link apre la tua conversazione, quindi non inoltrarlo.",
  },
  nl: {
    subject: "{team} heeft u geantwoord",
    intro: "U verliet de chat voordat het antwoord kwam. Hier is het:",
    more: "In de chat staat meer.",
    action: "Ga verder met de chat",
    footer:
      "Antwoord in de chat. Antwoorden op deze e-mail worden niet gelezen. De link opent uw gesprek, stuur hem dus niet door.",
  },
  pt: {
    subject: "{team} respondeu-lhe",
    intro: "Saiu do chat antes de a resposta chegar. Aqui está:",
    more: "Há mais no chat.",
    action: "Continuar o chat",
    footer: "Responda no chat. As respostas a este email não são lidas. O link abre a sua conversa, por isso não o reencaminhe.",
  },
  bn: {
    subject: "{team} আপনাকে উত্তর দিয়েছে",
    intro: "উত্তর আসার আগেই আপনি চ্যাট ছেড়ে গিয়েছিলেন। উত্তরটি এখানে:",
    more: "চ্যাটে আরও বার্তা আছে।",
    action: "চ্যাট চালিয়ে যান",
    footer: "অনুগ্রহ করে চ্যাটেই উত্তর দিন। এই ইমেইলের উত্তর কেউ পড়ে না। লিংকটি আপনার কথোপকথন খোলে, তাই এটি অন্য কাউকে পাঠাবেন না।",
  },
  ar: {
    subject: "رد عليك {team}",
    intro: "غادرت المحادثة قبل وصول الرد. إليك الرد:",
    more: "يوجد المزيد في المحادثة.",
    action: "متابعة المحادثة",
    footer: "يرجى الرد في المحادثة. لا تُقرأ الردود على هذه الرسالة. يفتح الرابط محادثتك، لذلك لا ترسله إلى أحد.",
  },
};

export type AwayDeps = { enqueue?: typeof enqueue; send?: (mail: Mail) => Promise<unknown> };

/** Called after a teammate's reply. Says whether an email was planned; while one is waiting, later replies join it. */
export async function emailWhenAway(tenant: Tenant, ticketId: string, repliedAt = new Date(), deps: AwayDeps = {}) {
  const db = workspaceDb(tenant.workspaceId);
  const planned = await db.supportTicket.updateMany({
    where: { id: ticketId, ...tenantWhere(tenant), awayEmailAt: null, requesterEmail: { not: null } },
    data: { awayEmailAt: repliedAt, awayEmailState: "WAITING" },
  });
  if (planned.count === 0) return false;
  try {
    await (deps.enqueue ?? enqueue)(
      "support.away-email",
      { ...tenant, ticketId, since: repliedAt.toISOString() },
      { delay: AWAY_WAIT_MS },
    );
    return true;
  } catch (error) {
    await db.supportTicket.updateMany({
      where: { id: ticketId, awayEmailAt: repliedAt },
      data: { awayEmailAt: null, awayEmailState: null },
    });
    throw error;
  }
}

/** The worker's part: sends the replies written since the visitor left, unless they came back in the meantime. */
export async function sendAwayEmail(job: JobData["support.away-email"], attempt: number, deps: AwayDeps = {}) {
  const tenant = { workspaceId: job.workspaceId, websiteId: job.websiteId };
  const db = workspaceDb(job.workspaceId);
  const since = new Date(job.since);
  const waiting = { id: job.ticketId, awayEmailAt: since, awayEmailState: "WAITING" };
  const ticket = await db.supportTicket.findFirst({
    where: { ...waiting, ...tenantWhere(tenant) },
    select: { requesterEmail: true, visitorLanguage: true, website: { select: { name: true } } },
  });
  if (!ticket?.requesterEmail) return { sent: false };
  const [replies, seen] = await Promise.all([
    db.supportMessage.findMany({
      where: { ticketId: job.ticketId, authorType: "AGENT", createdAt: { gte: since } },
      orderBy: { createdAt: "asc" },
      select: { body: true, createdAt: true, propertyIds: true },
    }),
    db.supportTyping.findUnique({
      where: { ticketId_side: { ticketId: job.ticketId, side: "present" } },
      select: { at: true },
    }),
  ]);
  const last = replies.at(-1);
  if (!last || (seen && seen.at > last.createdAt)) {
    await db.supportTicket.updateMany({ where: waiting, data: { awayEmailAt: null, awayEmailState: null } });
    return { sent: false };
  }
  const shown = replies.slice(0, SHOWN_REPLIES);
  const sent = [...new Set(shown.flatMap((reply) => reply.propertyIds))];
  const cards = await propertyCards(db, sent);
  const language = widgetLanguage(ticket.visitorLanguage, [...WIDGET_LANGUAGES]);
  const strings = WIDGET_STRINGS[language];
  const words = WORDS[language];
  const widget = await ensureWidget(tenant);
  const subject = words.subject.replace("{team}", ticket.website.name);
  const { html, text } = mailBody({
    title: subject,
    paragraphs: [
      words.intro,
      ...shown.map((reply) => plainText(shownBody({ from: "agent", body: reply.body }, strings), 1000)),
      ...(replies.length > SHOWN_REPLIES ? [words.more] : []),
    ],
    blocks: sent
      .map((id) => cards.get(id))
      .filter((card) => card?.live && card.name)
      .map((card) =>
        homeBlock({
          ...{ photo: card!.photo, place: [card!.name, card!.place].filter(Boolean).join(", "), url: card!.url },
          price: cardPrice(card!, language, strings.homeMonth),
        }),
      ),
    action: { label: words.action, url: appAddress(continuePath(widget.key, job.ticketId)) },
    footer: words.footer,
  });
  try {
    const mail = { to: ticket.requesterEmail, subject, html, text };
    if (!deps.send) {
      // The outbox writes down on the conversation what came of it.
      const about = { purpose: "away", by: { id: null, name: ticket.website.name }, ticketId: job.ticketId };
      await queueMail(db, job.workspaceId, mail, { ...about, key: `away:${job.ticketId}:${job.since}` });
      return { sent: true };
    }
    await deps.send(mail);
  } catch (error) {
    if (attempt >= JOB_ATTEMPTS) await db.supportTicket.updateMany({ where: waiting, data: { awayEmailState: "FAILED" } });
    throw error;
  }
  await db.supportTicket.updateMany({ where: waiting, data: { awayEmailState: "SENT" } });
  return { sent: true };
}
