import { z } from "zod";
import type { SupportVisitor } from "@prisma/client";
import { requestCallback } from "@/lib/assistant/skills/people";
import { SOURCES } from "@/lib/assistant/skills/talk";
import { askCallback } from "@/lib/calendar/callbacks";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import type { Actor } from "@/lib/history/record";
import { isVisitorLanguage } from "@/lib/i18n/locales";
import { propertyOfPage } from "@/lib/properties/cards";
import { addOutsideLead } from "@/lib/records/leads";
import { toInternational } from "@/lib/records/values";
import { publishTicketChange } from "@/lib/support/live";
import { PublicChatError, type PublicContext } from "@/lib/support/public-chat";
import { privacyShown } from "@/lib/support/privacy-wording";

export const detailsSchema = z.object({
  name: z.string().trim().max(120).nullish(),
  email: z.string().trim().max(200).nullish(),
  phone: z.string().trim().max(60).nullish(),
  wantsCall: z.boolean().default(false),
  /** Answers to the extra questions this website asks. */
  fields: z.record(z.string(), z.string().trim().max(200)).default({}),
  /** The language of the chat window. */
  lang: z.string().max(10).nullish(),
  /** The wording that stood above the button they pressed. */
  privacy: z.string().max(1000),
});
export type VisitorDetails = z.input<typeof detailsSchema>;

const VISITOR: Actor = { kind: "VISITOR", id: null, name: "Website chat" };

/** "Please call me back" makes a lead and a call task, before or during a conversation. */
async function askForCall(
  { tenant, visitorId, visitorKey }: PublicContext,
  ticketId: string | null,
  given: { name?: string | null; email: string | null; phone: string },
  consentText: string,
  language: string | null,
) {
  if (ticketId) {
    await requestCallback({ ...tenant, channel: "chat", ticketId, visitorKey, actor: VISITOR }, given, { consentText });
    return;
  }
  await workspaceTx(tenant.workspaceId, async (db) => {
    // A second press waits here and then finds the lead of the first.
    await db.$executeRaw`SELECT 1 FROM "SupportVisitor" WHERE "id" = ${visitorId} FOR UPDATE`;
    const visitor = await db.supportVisitor.findUniqueOrThrow({ where: { id: visitorId! } });
    const name = given.name || visitor.name || given.phone;
    const lead =
      (visitor.leadId && (await db.lead.findFirst({ where: { id: visitor.leadId, erasedAt: null } }))) ||
      (await leadBeforeChat(db, visitor, { ...given, name }, language));
    await askCallback(db, VISITOR, {
      ...{ workspaceId: tenant.workspaceId, websiteId: tenant.websiteId, source: "chat", consentText, phone: given.phone },
      ...{ person: { type: "lead", id: lead.id, name }, propertyId: lead.propertyId, assignedToId: lead.assignedToId },
    });
  });
}

async function leadBeforeChat(
  db: Tx,
  visitor: SupportVisitor,
  values: { name: string; email: string | null; phone: string },
  language: string | null,
) {
  const workspace = await db.workspace.findFirstOrThrow({ select: { id: true, country: true } });
  const propertyId = visitor.page ? await propertyOfPage(db, visitor.page) : null;
  const property = propertyId ? await db.property.findFirst({ where: { id: propertyId } }) : null;
  const lead = await addOutsideLead(db, workspace, VISITOR, {
    values: { ...values, source: SOURCES.chat.lead },
    ...{ propertyId, propertyAgentId: property?.assignedToId, through: { websiteId: visitor.websiteId }, language },
  });
  await db.supportVisitor.update({ where: { id: visitor.id }, data: { leadId: lead.id } });
  return { ...lead, propertyId };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What a visitor told us about themselves, with the privacy wording they saw. Only a visitor's own session can write it. */
export async function saveVisitorDetails(ctx: PublicContext, input: z.output<typeof detailsSchema>) {
  if (!ctx.visitorId) throw new PublicChatError("forbidden_origin", "This conversation is already identified", 403);
  const email = input.email ? input.email.toLowerCase() : null;
  if (email && !EMAIL.test(email)) throw new PublicChatError("invalid_email", "Enter a valid email address", 400);
  const db = workspaceDb(ctx.tenant.workspaceId);
  const workspace = await db.workspace.findUniqueOrThrow({ where: { id: ctx.tenant.workspaceId }, select: { country: true } });
  const phone = input.phone ? toInternational(input.phone, workspace.country) : null;
  if (input.phone && !phone) throw new PublicChatError("invalid_phone", "Enter a valid phone number", 400);
  if (input.wantsCall && !phone) throw new PublicChatError("phone_required", "A phone number is needed for a call", 400);
  if (!email && !phone) throw new PublicChatError("contact_required", "An email address or a phone number is needed", 400);
  if (!privacyShown(ctx.widget, input.privacy)) throw new PublicChatError("privacy_changed", "The privacy text has changed", 409);

  const visitor = await db.supportVisitor.findFirst({
    where: { id: ctx.visitorId, websiteId: ctx.tenant.websiteId },
    select: { fields: true },
  });
  if (!visitor) throw new PublicChatError("unauthorized", "Unauthorized", 401);
  const asked = (ctx.widget.prechatFields as { key: string }[]).map((field) => field.key);
  const extra = Object.fromEntries(Object.entries(input.fields).filter(([key, value]) => asked.includes(key) && value));
  const given = { ...(input.name ? { name: input.name } : {}), ...(email ? { email } : {}), ...(phone ? { phone } : {}) };
  await db.supportVisitor.update({
    where: { id: ctx.visitorId },
    data: {
      ...given,
      fields: { ...((visitor.fields as Record<string, string> | null) ?? {}), ...extra, ...given },
      consentText: input.privacy,
      consentAt: new Date(),
      ...(input.wantsCall ? { wantsCall: true } : {}),
    },
  });
  const mine = { visitorId: ctx.visitorId, websiteId: ctx.tenant.websiteId };
  // What a teammate has already written on the conversation is not replaced by a later guess of the visitor's.
  if (input.name)
    await db.supportTicket.updateMany({ where: { ...mine, requesterName: null }, data: { requesterName: input.name } });
  if (email) await db.supportTicket.updateMany({ where: { ...mine, requesterEmail: null }, data: { requesterEmail: email } });
  if (phone) await db.supportTicket.updateMany({ where: { ...mine, requesterPhone: null }, data: { requesterPhone: phone } });
  const open = await db.supportTicket.findMany({ where: mine, select: { id: true }, orderBy: { createdAt: "desc" }, take: 5 });
  open.forEach((ticket) => publishTicketChange(ctx.tenant.workspaceId, ticket.id));
  if (input.wantsCall && phone)
    await askForCall(
      ctx,
      open[0]?.id ?? null,
      { name: input.name, email, phone },
      input.privacy,
      isVisitorLanguage(input.lang) ? input.lang : null,
    );
  return { ok: true as const, phone };
}
