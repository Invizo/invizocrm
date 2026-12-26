import type { EventStatus, PropertyStatus, SupportTicketStatus, SupportTicket } from "@prisma/client";
import { z } from "zod";
import { levelOf, mayCreate, readableWhere } from "@/lib/access/permissions";
import type { CrmContext } from "@/lib/access/context";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { conflict, forbidden, notFound } from "@/lib/http/errors";
import { propertyCards, type PropertyCard } from "@/lib/properties/cards";
import { coversOf } from "@/lib/properties/rules";
import { subjectsOf, type Subject } from "@/lib/records/attached";
import { writeConsent } from "@/lib/records/consent";
import { DEFINITIONS, LEAD_WANTS } from "@/lib/records/definitions";
import { findDuplicates, type Match } from "@/lib/records/duplicates";
import { create, findReadable, mayRead, relatedRecords, rematch, type RelatedGroup, type Row } from "@/lib/records/engine";
import { canHandle, type SupportPermissions } from "@/lib/support/permissions";
import { formatReference } from "@/lib/support/reference";
import { juniorWhere } from "@/lib/support/tickets";
import { publishTicketChange } from "@/lib/support/live";
import { websiteCodes } from "@/lib/support/website-codes";

/** Where these leads say they come from. */
export const CHAT_SOURCE = "Website chat";
const SOURCES = { CHAT: CHAT_SOURCE, WHATSAPP: "WhatsApp", SMS: "Text message" } as const;

/** The person in support who asks, with the rights they have on records and on conversations. */
export type Asker = { context: CrmContext; permissions: SupportPermissions };

type PersonSlug = "leads" | "contacts";
type LinkedPerson = {
  slug: PersonSlug;
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  agent: string | null;
};

export type ConversationHome = {
  /** Set only for people who may open the property in the CRM. */
  id: string | null;
  name: string;
  area: string;
  /** The visitor sees the area only. */
  addressHidden: boolean;
  status: PropertyStatus | null;
  price: string | null;
  currency: string;
  purpose: PropertyCard["purpose"];
  photo: string | null;
};

export type ConversationPerson = {
  person: LinkedPerson | null;
  /** Someone is linked, and this person may not open them. */
  hidden: boolean;
  /** People with the same email or phone number. A guess to confirm, never a link by itself. */
  suggestions: Match[];
  related: RelatedGroup[];
  viewings: { id: string; name: string; startsAt: string; timeZone: string; status: EventStatus; property: string | null }[];
  earlier: { id: string; reference: string; subject: string; status: SupportTicketStatus; at: string }[];
  home: ConversationHome | null;
  known: { name: string; email: string; phone: string; message: string };
  may: { createLead: boolean; link: boolean; book: boolean; task: boolean };
};

const db = (asker: Asker) => workspaceDb(asker.context.workspaceId);

/** The conversation, for someone who may work on it. A junior is told it belongs to someone else, as in the inbox. */
async function openTicket(tx: Tx, asker: Asker, ticketId: string): Promise<SupportTicket> {
  const ticket = await tx.supportTicket.findFirst({ where: { id: ticketId } });
  if (!ticket) throw notFound("This conversation");
  if (!canHandle(asker.permissions, asker.context.user.id, ticket))
    throw forbidden("This conversation belongs to another agent.");
  return ticket;
}

/** The contact, or the lead. A lead that became a contact counts as that contact. */
async function linkOf(
  tx: Tx,
  ticket: Pick<SupportTicket, "contactId" | "leadId">,
): Promise<{ slug: PersonSlug; id: string } | null> {
  if (ticket.contactId) return { slug: "contacts", id: ticket.contactId };
  if (!ticket.leadId) return null;
  const lead = await tx.lead.findUnique({ where: { id: ticket.leadId }, select: { contactId: true } });
  return lead?.contactId ? { slug: "contacts", id: lead.contactId } : { slug: "leads", id: ticket.leadId };
}

const readable = (tx: Tx, asker: Asker, link: { slug: PersonSlug; id: string }) =>
  findReadable(tx, asker.context.access, DEFINITIONS[link.slug], link.id).catch(() => null);

async function describe(tx: Tx, asker: Asker, slug: PersonSlug, row: Row): Promise<LinkedPerson> {
  const { access } = asker.context;
  const definition = DEFINITIONS[slug];
  const shown = (field: string) => (mayRead(access, definition, field) ? row[field] : null);
  const [email, phone] =
    slug === "leads"
      ? [shown("email"), shown("phone")]
      : [(shown("emails") as string[] | null)?.[0], (shown("phones") as string[] | null)?.[0]];
  const agent = row.assignedToId
    ? await tx.user.findUnique({ where: { id: row.assignedToId as string }, select: { name: true } })
    : null;
  return {
    ...{ slug, id: row.id, name: row.name },
    ...{ email: (email as string | null) ?? null, phone: (phone as string | null) ?? null, agent: agent?.name ?? null },
  };
}

const idsIn = (subjects: Subject[], type: "contact" | "lead") =>
  subjects.filter((subject) => subject.recordType === type).map((subject) => subject.recordId);

async function viewingsOf(tx: Tx, asker: Asker, subjects: Subject[]): Promise<ConversationPerson["viewings"]> {
  const events = await tx.event.findMany({
    where: {
      AND: [
        {
          type: "VIEWING",
          OR: [{ contactIds: { hasSome: idsIn(subjects, "contact") } }, { leadId: { in: idsIn(subjects, "lead") } }],
        },
        readableWhere(asker.context.access, "event"),
      ],
    },
    orderBy: { startsAt: "desc" },
    take: 5,
  });
  const homes = await tx.property.findMany({
    where: {
      AND: [
        { id: { in: events.map((event) => event.propertyId).filter((id): id is string => Boolean(id)) } },
        readableWhere(asker.context.access, "property"),
      ],
    },
    select: { id: true, name: true },
  });
  return events.map((event) => ({
    ...{ id: event.id, name: event.name, startsAt: event.startsAt.toISOString(), timeZone: event.timeZone, status: event.status },
    property: homes.find((home) => home.id === event.propertyId)?.name ?? null,
  }));
}

/** Conversations of the same visitor, address or person that the asker could open in the inbox. */
async function earlierOf(tx: Tx, asker: Asker, ticket: SupportTicket, subjects: Subject[]) {
  const here = { websiteId: ticket.websiteId };
  const rows = await tx.supportTicket.findMany({
    where: {
      ...{ id: { not: ticket.id }, isSpam: false },
      AND: [
        {
          OR: [
            ...(ticket.visitorKey ? [{ ...here, visitorKey: ticket.visitorKey }] : []),
            ...(ticket.requesterEmail ? [{ ...here, requesterEmail: ticket.requesterEmail }] : []),
            ...(ticket.requesterPhone ? [{ requesterPhone: ticket.requesterPhone }] : []),
            { contactId: { in: idsIn(subjects, "contact") } },
            { leadId: { in: idsIn(subjects, "lead") } },
          ],
        },
        juniorWhere(!asker.permissions.handleAny, asker.context.user.id),
      ],
    },
    orderBy: { lastActivityAt: "desc" },
    take: 5,
  });
  const codes = await websiteCodes(asker.context.workspaceId);
  return rows.map((row) => ({
    ...{ id: row.id, reference: formatReference(codes.get(row.websiteId), row.number), status: row.status },
    ...{ subject: row.translatedSubject ?? row.subject, at: row.lastActivityAt.toISOString() },
  }));
}

/** The home the visitor is looking at: as the CRM shows it to those who may read it, as the public sees it to the others. */
export async function homeOf(tx: Tx, asker: Asker, propertyId: string | null): Promise<ConversationHome | null> {
  if (!propertyId) return null;
  const own = await tx.property.findFirst({
    where: { AND: [{ id: propertyId }, readableWhere(asker.context.access, "property")] },
  });
  if (own) {
    const covers = await coversOf(tx, [own.id]);
    const price = mayRead(asker.context.access, DEFINITIONS.properties, "price") ? (own.price?.toString() ?? null) : null;
    return {
      ...{ id: own.id, name: own.name, area: [own.area, own.city].filter(Boolean).join(", "), status: own.status },
      ...{
        addressHidden: own.hideAddress,
        price,
        currency: own.currency,
        purpose: own.purpose,
        photo: covers.get(own.id) ?? null,
      },
    };
  }
  const card: PropertyCard | undefined = (await propertyCards(tx, [propertyId])).get(propertyId);
  if (!card?.name) return null;
  return {
    ...{ id: null, name: card.name, area: card.place, status: card.underOffer ? "UNDER_OFFER" : card.live ? "ACTIVE" : null },
    ...{ addressHidden: false, price: card.price, currency: card.currency, purpose: card.purpose, photo: card.photo },
  };
}

export async function readPerson(asker: Asker, ticketId: string): Promise<ConversationPerson> {
  const { context } = asker;
  const tx = db(asker);
  const ticket = await openTicket(tx, asker, ticketId);
  const link = await linkOf(tx, ticket);
  const row = link ? await readable(tx, asker, link) : null;
  const subjects = link && row ? await subjectsOf(tx, DEFINITIONS[link.slug], row) : [];
  const [person, suggestions, related, viewings, earlier, home, first] = await Promise.all([
    link && row ? describe(tx, asker, link.slug, row) : null,
    link ? [] : findDuplicates(context, { emails: [ticket.requesterEmail], phones: [ticket.requesterPhone] }),
    link?.slug === "contacts" && row ? relatedRecords(context, DEFINITIONS.contacts, row.id) : [],
    viewingsOf(tx, asker, subjects),
    earlierOf(tx, asker, ticket, subjects),
    homeOf(tx, asker, ticket.propertyId),
    tx.supportMessage.findFirst({
      where: { ticketId: ticket.id, authorType: "VISITOR" },
      orderBy: { createdAt: "asc" },
      select: { body: true },
    }),
  ]);
  return {
    ...{ person, hidden: Boolean(link && !row), suggestions, earlier, viewings, home },
    related: related.filter((group) => group.records.length),
    known: {
      ...{ name: ticket.requesterName ?? "", email: ticket.requesterEmail ?? "", phone: ticket.requesterPhone ?? "" },
      message: first?.body.slice(0, 2000) ?? "",
    },
    may: {
      createLead: !link && mayCreate(context.access, "lead"),
      link: levelOf(context.access, "lead", "read") !== "no" || levelOf(context.access, "contact", "read") !== "no",
      book: Boolean(row) && mayCreate(context.access, "event"),
      task: Boolean(row) && mayCreate(context.access, "task"),
    },
  };
}

export const newLeadInput = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(200),
  email: z.string().trim().max(320).default(""),
  phone: z.string().trim().max(60).default(""),
  wants: z.enum(LEAD_WANTS).nullish(),
  message: z.string().trim().max(5000).default(""),
});

/** Two people can press the button at the same moment. The second one waits here and then finds the link. */
const lock = (tx: Tx, ticketId: string) => tx.$queryRaw`SELECT 1 FROM "SupportTicket" WHERE "id" = ${ticketId} FOR UPDATE`;

async function noteOn(tx: Tx, asker: Asker, action: "linked" | "unlinked", slug: PersonSlug, row: Row, reference: string) {
  await recordChange(
    tx,
    asker.context.workspaceId,
    asker.context.actor,
    action,
    { type: DEFINITIONS[slug].type, id: row.id, label: row.name },
    { conversation: action === "linked" ? { from: null, to: reference } : { from: reference, to: null } },
  );
}

/** A lead from what the visitor said, linked to the conversation. Their agreement to be called goes with it. */
export async function createLeadFrom(
  asker: Asker,
  ticketId: string,
  input: z.output<typeof newLeadInput>,
): Promise<{ id: string }> {
  const { context } = asker;
  const definition = DEFINITIONS.leads;
  const codes = await websiteCodes(context.workspaceId);
  const lead = await workspaceTx(context.workspaceId, async (tx) => {
    await lock(tx, ticketId);
    const ticket = await openTicket(tx, asker, ticketId);
    if (ticket.contactId || ticket.leadId) throw conflict("linked", "This conversation already has a person.");
    const { name, email, phone, wants, message } = input;
    const row = await create(
      tx,
      context,
      definition,
      {
        name,
        email: email || null,
        phone: phone || null,
        wants: wants ?? null,
        message: message || null,
        source: SOURCES[ticket.channel],
      },
      { before: async () => ({ propertyId: ticket.propertyId }) },
    );
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: {
        leadId: row.id,
        requesterName: ticket.requesterName || name,
        requesterEmail: ticket.requesterEmail || ((row.email as string | null) ?? null),
        requesterPhone: ticket.requesterPhone || ((row.phone as string | null) ?? null),
      },
    });
    const visitor = ticket.visitorId ? await tx.supportVisitor.findUnique({ where: { id: ticket.visitorId } }) : null;
    if (visitor?.wantsCall && visitor.consentText && row.phone)
      await writeConsent(tx, context, definition, row, {
        ...{ channel: "CALL" as const, allowed: true, source: CHAT_SOURCE, wording: visitor.consentText },
      });
    await noteOn(tx, asker, "linked", "leads", row, formatReference(codes.get(ticket.websiteId), ticket.number));
    return row;
  });
  await rematch(context, definition, [lead.id]);
  await publishTicketChange(context.workspaceId, ticketId);
  return { id: lead.id };
}

export const linkInput = z.object({
  person: z.object({ slug: z.enum(["leads", "contacts"]), id: z.string().max(40) }).nullable(),
});

/** Links the conversation to a person the asker can open, or takes the link away with null. */
export async function linkPerson(asker: Asker, ticketId: string, person: z.output<typeof linkInput>["person"]): Promise<void> {
  const { workspaceId } = asker.context;
  const codes = await websiteCodes(workspaceId);
  await workspaceTx(workspaceId, async (tx) => {
    await lock(tx, ticketId);
    const ticket = await openTicket(tx, asker, ticketId);
    const reference = formatReference(codes.get(ticket.websiteId), ticket.number);
    const before = await linkOf(tx, ticket);
    const beforeRow = before ? await readable(tx, asker, before) : null;
    if (before && !beforeRow) throw forbidden("Someone else's lead or contact is linked here. Ask their agent to change it.");
    if (person) await findReadable(tx, asker.context.access, DEFINITIONS[person.slug], person.id);
    const onLead = person?.slug === "leads" ? person.id : null;
    const after = await linkOf(tx, { contactId: onLead ? null : (person?.id ?? null), leadId: onLead });
    if (before?.slug === after?.slug && before?.id === after?.id) return;
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: {
        contactId: after?.slug === "contacts" ? after.id : null,
        leadId: after?.slug === "leads" ? after.id : null,
      },
    });
    if (before && beforeRow) await noteOn(tx, asker, "unlinked", before.slug, beforeRow, reference);
    if (after) {
      const row = await findReadable(tx, asker.context.access, DEFINITIONS[after.slug], after.id);
      await noteOn(tx, asker, "linked", after.slug, row, reference);
    }
  });
  await publishTicketChange(workspaceId, ticketId);
}
