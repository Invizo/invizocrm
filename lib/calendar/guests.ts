import type { Event } from "@prisma/client";
import { EVENT_WORDS } from "@/lib/calendar/words";
import type { Tx } from "@/lib/db";

/** A person outside the team who attends an event: "contact:<id>" or "lead:<id>". */
export type Guest = `${"contact" | "lead"}:${string}`;

export const guestsOf = (event: Pick<Event, "contactIds" | "leadId">): Guest[] => [
  ...event.contactIds.map((id): Guest => `contact:${id}`),
  ...(event.leadId ? [`lead:${event.leadId}` as const] : []),
];

export const isGuest = (event: Pick<Event, "contactIds" | "leadId">, guest: string): guest is Guest =>
  guestsOf(event).some((entry) => entry === guest);

/** Name and address to write to. Null when they are gone, or when a lead attends as the contact it became. */
export async function readGuest(
  db: Tx,
  event: Pick<Event, "contactIds">,
  guest: Guest,
): Promise<{ guest: Guest; name: string; email: string | null; language?: string | null } | null> {
  const [kind, id] = guest.split(":");
  if (kind === "contact") {
    const contact = await db.contact.findFirst({ where: { id, erasedAt: null }, select: { name: true, emails: true } });
    return contact && { guest, name: contact.name, email: contact.emails[0] ?? null };
  }
  const lead = await db.lead.findFirst({
    where: { id, erasedAt: null },
    select: { name: true, email: true, contactId: true, language: true },
  });
  if (!lead || (lead.contactId && event.contactIds.includes(lead.contactId))) return null;
  return { guest, name: lead.name, email: lead.email, language: lead.language };
}

/**
 * The event as its guest may see it. Someone who booked in a chat or a call without the team knows only the area of a
 * home whose address is hidden. As soon as an agent writes another place, that is what the guest reads.
 */
export async function shownToGuest(db: Tx, event: Event): Promise<Event> {
  if (!event.propertyId || !["chatbot", "voice_agent"].includes(event.source)) return event;
  const property = await db.property.findFirst({
    where: { id: event.propertyId },
    select: { name: true, area: true, city: true, hideAddress: true },
  });
  if (!property?.hideAddress) return event;
  const near = [property.area, property.city].filter(Boolean).join(", ") || null;
  const tells = (text: string | null) => Boolean(text?.toLowerCase().includes(property.name.toLowerCase()));
  return {
    ...event,
    place: tells(event.place) ? near : event.place,
    name: tells(event.name) ? [EVENT_WORDS[event.type], near].filter(Boolean).join(", ") : event.name,
  };
}
