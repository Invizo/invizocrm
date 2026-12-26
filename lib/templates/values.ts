import type { Tx } from "@/lib/db";
import { formatDate, formatDateTime, formatMoney } from "@/lib/i18n/format";
import { shownToGuest } from "@/lib/calendar/guests";
import { propertyCards } from "@/lib/properties/cards";
import type { FieldName } from "@/lib/templates/fields";

export type TemplateSubject = { type: string; id: string };
export type TemplateFacts = {
  values: Record<FieldName, string | null>;
  propertyId: string | null;
  person: { type: "contact" | "lead"; id: string; name: string; email: string | null; phone: string | null } | null;
};

const PRICE_RENT = "{price} a month";
const firstName = (name: string | undefined) => name?.trim().split(/\s+/)[0] ?? null;

/**
 * Everything a template may say about a record and the people and home around it. The caller has checked that the
 * record may be read. Facts about a home are the public ones, so a hidden street stays hidden.
 */
export async function templateFacts(db: Tx, subject: TemplateSubject, agentId: string | null): Promise<TemplateFacts> {
  const { type, id } = subject;
  const [event, deal, request, property] = await Promise.all([
    type === "event" ? db.event.findFirst({ where: { id } }) : null,
    type === "deal"
      ? db.deal.findFirst({ where: { id }, include: { stage: true, contacts: { orderBy: { contactId: "asc" }, take: 1 } } })
      : null,
    type === "request" ? db.request.findFirst({ where: { id }, select: { contactId: true, assignedToId: true } }) : null,
    type === "property" ? db.property.findFirst({ where: { id }, select: { assignedToId: true, ownerIds: true } }) : null,
  ]);
  const leadId = type === "lead" ? id : event?.contactIds.length ? null : (event?.leadId ?? null);
  const contactId =
    type === "contact"
      ? id
      : (event?.contactIds[0] ?? deal?.contacts[0]?.contactId ?? request?.contactId ?? property?.ownerIds[0] ?? null);
  const [lead, contact] = await Promise.all([
    leadId ? db.lead.findFirst({ where: { id: leadId, erasedAt: null } }) : null,
    contactId ? db.contact.findFirst({ where: { id: contactId, erasedAt: null } }) : null,
  ]);
  const person: TemplateFacts["person"] = contact
    ? { type: "contact", id: contact.id, name: contact.name, email: contact.emails[0] ?? null, phone: contact.phones[0] ?? null }
    : lead && { type: "lead", id: lead.id, name: lead.name, email: lead.email, phone: lead.phone };

  const propertyId = type === "property" ? id : (event?.propertyId ?? deal?.propertyId ?? lead?.propertyId ?? null);
  const card = propertyId ? (await propertyCards(db, [propertyId])).get(propertyId) : undefined;

  const upcoming =
    event ??
    (person
      ? await db.event.findFirst({
          where: {
            ...{ type: "VIEWING", status: "PLANNED", startsAt: { gt: new Date() } },
            ...(person.type === "contact" ? { contactIds: { has: person.id } } : { leadId: person.id }),
          },
          orderBy: { startsAt: "asc" },
        })
      : null);
  const viewing = upcoming && (await shownToGuest(db, upcoming));

  const caller =
    agentId ??
    event?.agentIds[0] ??
    deal?.assignedToId ??
    request?.assignedToId ??
    property?.assignedToId ??
    contact?.assignedToId ??
    lead?.assignedToId ??
    null;
  const [agent, workspace] = await Promise.all([
    caller
      ? db.membership.findFirst({
          where: { userId: caller, deactivatedAt: null },
          select: { phone: true, user: { select: { name: true, email: true } } },
        })
      : null,
    db.workspace.findFirstOrThrow({ select: { name: true } }),
  ]);
  const price = card?.price ? formatMoney("en", Number(card.price), card.currency, { maximumFractionDigits: 0 }) : null;
  const timeZone = viewing?.timeZone;
  return {
    ...{ propertyId, person },
    values: {
      "contact.name": person?.name ?? null,
      "contact.first_name": firstName(person?.name),
      "contact.email": person?.email ?? null,
      "contact.phone": person?.phone ?? null,
      "property.name": card?.live ? card.name : null,
      "property.area": card?.live ? card.place.split(", ")[0] || null : null,
      "property.city": card?.live ? card.place.split(", ").at(-1) || null : null,
      "property.price": price && card?.purpose === "RENT" ? PRICE_RENT.replace("{price}", price) : price,
      "property.link": card?.url ?? null,
      "viewing.date": viewing ? formatDate("en", viewing.startsAt, { dateStyle: "full", timeZone }) : null,
      "viewing.time": viewing
        ? formatDateTime("en", viewing.startsAt, { hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone })
        : null,
      "viewing.place": viewing?.place ?? null,
      "deal.name": deal?.name ?? null,
      "deal.stage": deal?.stage.name ?? null,
      "deal.value": deal?.value ? formatMoney("en", Number(deal.value), deal.currency, { maximumFractionDigits: 0 }) : null,
      "agent.name": agent?.user.name ?? null,
      "agent.first_name": firstName(agent?.user.name),
      "agent.email": agent?.user.email ?? null,
      "agent.phone": agent?.phone ?? null,
      "agency.name": workspace.name,
    },
  };
}
