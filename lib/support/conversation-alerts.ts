// Server only: runs in the worker and holds a mail library.
import { workspaceDb } from "@/lib/db";
import { escapeHtml, mailBody } from "@/lib/mail/layout";
import type { Mail } from "@/lib/mail/types";
import { queueStaffMail } from "@/lib/outbox/queue";
import type { AlertEvent } from "@/lib/queue/jobs";
import { appAddress } from "@/lib/settings/address";
import { languageName, readTranslation } from "@/lib/support/languages";
import { formatReference } from "@/lib/support/reference";
import { tenantWhere, type Tenant } from "@/lib/support/tenant";
import { runPendingTranslations, type TranslationDeps } from "@/lib/support/ticket-translation";
import { websiteCode } from "@/lib/support/website-codes";
import { supportPeople } from "@/lib/support/websites";

export const MAX_ALERT_MESSAGE = 1500;

export type AlertRecipient = { userId: string; email: string; viaAdmin: boolean };

/**
 * Who is emailed: the people responsible for the website, or the administrators when nobody is. The administrators are
 * chosen before the switch is read, so a responsible person who turned the email off does not pass it on to them.
 */
export async function alertRecipients(tenant: Tenant): Promise<AlertRecipient[]> {
  const db = workspaceDb(tenant.workspaceId);
  const responsible = await db.supportWebsiteMember.findMany({ where: tenantWhere(tenant), select: { userId: true } });
  const viaAdmin = responsible.length === 0;
  const people = await db.membership.findMany({
    where: {
      AND: [
        supportPeople(tenant.workspaceId),
        viaAdmin ? { kind: "ADMIN" } : { userId: { in: responsible.map((m) => m.userId) } },
      ],
    },
    select: { userId: true, user: { select: { email: true } } },
    orderBy: { userId: "asc" },
  });
  const off = await db.supportAgentProfile.findMany({
    where: { workspaceId: tenant.workspaceId, notifyByEmail: false, userId: { in: people.map((p) => p.userId) } },
    select: { userId: true },
  });
  const silent = new Set(off.map((p) => p.userId));
  return people.filter((p) => !silent.has(p.userId)).map((p) => ({ userId: p.userId, email: p.user.email, viaAdmin }));
}

export type AlertEmailInput = {
  event: AlertEvent;
  website: string;
  /** The visitor's name or address, or "Visitor" when neither is known. */
  from: string;
  reference: string;
  /** What the team reads: the translation when there is one, otherwise what the visitor wrote. */
  message: string;
  /** Set only when `message` is a translation. */
  original?: { text: string; language: string; teamLanguage: string } | null;
  url: string;
  settingsUrl: string;
  viaAdmin: boolean;
};

const cut = (text: string) => {
  const clean = text.trim();
  return clean.length > MAX_ALERT_MESSAGE ? `${clean.slice(0, MAX_ALERT_MESSAGE).trimEnd()}… (cut)` : clean;
};
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const block = (label: string, body: string) => ({
  html: `<div style="margin:0 0 16px;padding:12px 16px;background:#F4F4F5;border-radius:8px"><div style="font-size:13px;color:#52525B">${escapeHtml(label)}</div><div style="margin-top:4px;font-size:16px;line-height:1.5;color:#18181B;white-space:pre-wrap;word-break:break-word">${escapeHtml(body)}</div></div>`,
  text: `${label}:\n${body}`,
});

/** Pure, so the wording and the escaping are tested without a database. */
export function buildAlertEmail(input: AlertEmailInput): { subject: string; text: string; html: string } {
  const from = oneLine(input.from);
  const website = oneLine(input.website);
  const subject = (
    input.event === "handover"
      ? `Needs a person: ${input.reference} from ${from}`
      : `New chat in ${website}: ${input.reference} from ${from}`
  ).slice(0, 200);
  const lead =
    input.event === "handover"
      ? "The chatbot handed this conversation to your team. The visitor is waiting for a person."
      : "A visitor started a new chat.";
  const why = input.viaAdmin
    ? `You get this because you are an administrator and nobody is responsible for ${website}.`
    : `You get this because you are responsible for ${website}.`;
  const facts: Array<[string, string]> = [
    ["Website", website],
    ["Visitor", from],
    ["Conversation", input.reference],
  ];
  return {
    subject,
    ...mailBody({
      title: subject,
      paragraphs: [lead],
      blocks: [
        {
          html: `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;font-size:16px;color:#18181B">${facts.map(([label, value]) => `<tr><td style="padding:2px 16px 2px 0;color:#52525B;vertical-align:top">${escapeHtml(label)}</td><td style="padding:2px 0">${escapeHtml(value)}</td></tr>`).join("")}</table>`,
          text: facts.map(([label, value]) => `${label}: ${value}`).join("\n"),
        },
        block(input.original ? `Message (${input.original.teamLanguage})` : "Message", cut(input.message)),
        ...(input.original ? [block(`Original (${input.original.language})`, cut(input.original.text))] : []),
      ],
      action: { label: "Open the conversation", url: input.url },
      footer: `${why} Turn these emails off: ${input.settingsUrl}`,
    }),
  };
}

export type AlertDeps = { send?: (message: Mail) => Promise<unknown>; translation?: TranslationDeps };
export type AlertResult = { skipped: "missing" | "spam" | "nobody" } | { sent: number; already: number };

/**
 * The worker's job. Each person is claimed just before their email, so a retry or a second handover never emails
 * someone twice; a failed send gives the claim back and throws once the others are done, so the job is tried again.
 */
export async function sendConversationAlert(
  tenant: Tenant,
  ticketId: string,
  event: AlertEvent,
  deps: AlertDeps = {},
): Promise<AlertResult> {
  const db = workspaceDb(tenant.workspaceId);
  const ticket = await db.supportTicket.findFirst({
    where: { id: ticketId, ...tenantWhere(tenant) },
    select: {
      number: true,
      subject: true,
      isSpam: true,
      requesterEmail: true,
      requesterName: true,
      website: { select: { name: true } },
    },
  });
  if (!ticket) return { skipped: "missing" };
  if (ticket.isSpam) return { skipped: "spam" };
  const recipients = await alertRecipients(tenant);
  if (!recipients.length) return { skipped: "nobody" };

  // The email shows the team's language first; a translation that fails only means the original is shown alone.
  await runPendingTranslations(tenant, ticketId, deps.translation).catch((error) =>
    console.warn("[support] alert sent without a translation", error instanceof Error ? error.message : error),
  );
  const said = await db.supportMessage.findFirst({
    where: { ticketId, ...tenantWhere(tenant), authorType: "VISITOR" },
    orderBy: { createdAt: event === "new" ? "asc" : "desc" },
    select: { body: true, translation: true },
  });
  const translation = readTranslation(said?.translation);
  const translated = translation?.status === "done" && translation.text ? translation.text : null;
  const body = said?.body ?? ticket.subject;
  const reference = formatReference(await websiteCode(tenant), ticket.number);

  let sent = 0;
  let already = 0;
  let failure: unknown = null;
  for (const person of recipients) {
    const claim = { workspaceId: tenant.workspaceId, ticketId, userId: person.userId, event };
    const { count } = await db.supportAlertSent.createMany({ data: [claim], skipDuplicates: true });
    if (!count) {
      already += 1;
      continue;
    }
    const mail = buildAlertEmail({
      event,
      website: ticket.website.name,
      from: ticket.requesterName || ticket.requesterEmail || "Visitor",
      reference,
      message: translated ?? body,
      original: translated
        ? { text: body, language: languageName(translation?.from ?? "und"), teamLanguage: languageName(translation?.to ?? "en") }
        : null,
      url: appAddress(`/support/inbox?ticket=${ticketId}`),
      settingsUrl: appAddress("/support/notifications"),
      viaAdmin: person.viaAdmin,
    });
    try {
      const email = { to: person.email, ...mail };
      await (deps.send ? deps.send(email) : queueStaffMail("alert")(email, tenant.workspaceId));
      sent += 1;
    } catch (error) {
      failure = error;
      await db.supportAlertSent.deleteMany({ where: claim }).catch(() => undefined);
    }
  }
  if (failure) throw failure;
  return { sent, already };
}
