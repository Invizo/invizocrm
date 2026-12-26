/**
 * What the person who values a home reads before they go: what the owner said, the conversation it came from, and what
 * the agency did at the same address before. Every linked record is read with the reader's own rights, so a sale shows
 * only to people who could open that deal.
 */
import { postalCodeFirstIn, townLine } from "@/lib/regions";
import { Prisma, type Event } from "@prisma/client";
import { readableWhere } from "@/lib/access/permissions";
import { inArea, plainWords, type VisitAddress, type VisitFacts } from "@/lib/calendar/valuers";
import { workspaceTx, type Tx } from "@/lib/db";
import { notFound } from "@/lib/http/errors";
import type { By } from "@/lib/records/engine";
import type { SupportPermissions } from "@/lib/support/permissions";
import { juniorWhere } from "@/lib/support/tickets";

/** Something the agency did at this address before. */
export type Earlier =
  | { kind: "property"; id: string; name: string; status: string; purpose: string; closedOn: string | null }
  | {
      kind: "deal";
      id: string;
      name: string;
      stage: string;
      outcome: "OPEN" | "WON" | "LOST";
      finalPrice: string | null;
      currency: string;
      closedOn: string | null;
    }
  | { kind: "visit"; id: string; name: string; type: string; status: string; startsAt: string }
  | { kind: "owner"; id: string; name: string };

export type Preparation = {
  address: VisitAddress | null;
  /** What the owner said, as far as they said it. */
  said: { type: string | null; reason: "sell" | "let" | null; timeline: string | null; about: string | null };
  lead: { id: string; name: string } | null;
  conversation: { ticketId: string; subject: string } | null;
  earlier: Earlier[];
};

/** How many records of one kind are looked through and shown. */
const MOST = 200;
const SHOWN = 20;

/** Whether one row of words stands whole inside the other, in the same order. */
function within(inner: string[], outer: string[]): boolean {
  if (!inner.length || inner.length > outer.length) return false;
  return outer.some((_, at) => inner.every((word, index) => outer[at + index] === word));
}

/**
 * Whether a street as someone wrote it is the same as another: one holds the other, and both name the same numbers, so
 * "12 Elm Road" is "Flat 2, 12 Elm Road" but not "14 Elm Road" and not "Elm Road" alone.
 */
export function sameStreet(one: string, other: string): boolean {
  const [a, b] = [plainWords(one).split(" ").filter(Boolean), plainWords(other).split(" ").filter(Boolean)];
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 2 || !short.some((word) => /\d/.test(word))) return false;
  return within(short, long);
}

/** A home on record is at the place an owner named when its town or postal code is in what they said, or it has neither. */
function samePlace(home: { city: string | null; postalCode: string | null }, place: string): boolean {
  if (!home.city && !home.postalCode) return true;
  const said = plainWords(place).replace(/ /g, "");
  if (home.postalCode && said.includes(plainWords(home.postalCode).replace(/ /g, ""))) return true;
  return Boolean(home.city && inArea(home.city, place));
}

const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);
/** The longest word with letters, as it was written: what the database is searched for before the careful comparison. */
const leadWord = (street: string) =>
  street
    .split(/[^\p{L}\p{M}]+/u)
    .filter((word) => word.length >= 3)
    .sort((a, b) => b.length - a.length)[0] ?? null;

/** Where the visit is: what the owner said, else the home on record, else the place written on the event. */
async function addressOf(db: Tx, event: Event): Promise<VisitAddress | null> {
  const visit = event.visit as VisitFacts | null;
  if (visit?.street) return { street: visit.street, place: visit.place ?? "" };
  if (event.propertyId) {
    const home = await db.property.findFirst({
      where: { id: event.propertyId },
      select: { name: true, city: true, postalCode: true },
    });
    const workspace = await db.workspace.findFirstOrThrow({ select: { country: true, postalCodeFirst: true } });
    if (home) return { street: home.name, place: townLine(home, postalCodeFirstIn(workspace)) };
  }
  const [street, ...rest] = (event.place ?? "").split(",");
  return street.trim() ? { street: street.trim(), place: rest.join(",").trim() } : null;
}

/** Homes on record at this address, whoever may read them: what is shown of them is decided afterwards. */
async function homesAt(db: Tx, address: VisitAddress) {
  const word = leadWord(address.street);
  if (!word) return [];
  const found = await db.property.findMany({
    where: { name: { contains: word, mode: "insensitive" } },
    select: { id: true, name: true, city: true, postalCode: true, ownerIds: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MOST,
  });
  return found.filter((home) => sameStreet(home.name, address.street) && samePlace(home, address.place));
}

async function earlierAt(db: Tx, by: Pick<By, "access">, event: Event, address: VisitAddress): Promise<Earlier[]> {
  const homes = await homesAt(db, address);
  const ids = homes.map((home) => home.id);
  const ownerIds = [...new Set(homes.flatMap((home) => home.ownerIds))];
  const newest = [{ createdAt: "desc" as const }, { id: "desc" as const }];
  const [properties, deals, owners, visits] = await Promise.all([
    db.property.findMany({
      where: { AND: [{ id: { in: ids } }, readableWhere(by.access, "property")] },
      select: { id: true, name: true, status: true, purpose: true, closedOn: true },
      orderBy: newest,
      take: SHOWN,
    }),
    db.deal.findMany({
      where: { AND: [{ propertyId: { in: ids } }, readableWhere(by.access, "deal")] },
      select: {
        ...{ id: true, name: true, finalPrice: true, currency: true, closedOn: true },
        stage: { select: { name: true, outcome: true } },
      },
      orderBy: newest,
      take: SHOWN,
    }),
    db.contact.findMany({
      where: { AND: [{ id: { in: ownerIds } }, readableWhere(by.access, "contact")] },
      select: { id: true, name: true },
      orderBy: newest,
      take: SHOWN,
    }),
    // Visits at a home on record, and valuations of an address that was only ever said.
    db.event.findMany({
      where: {
        AND: [
          { id: { not: event.id } },
          { OR: [{ propertyId: { in: ids } }, { type: "VALUATION", visit: { not: Prisma.DbNull } }] },
          readableWhere(by.access, "event"),
        ],
      },
      orderBy: [{ startsAt: "desc" }, { id: "desc" }],
      take: MOST,
    }),
  ]);
  const here = visits.filter((visit) => {
    if (visit.propertyId && ids.includes(visit.propertyId)) return true;
    const said = visit.visit as VisitFacts | null;
    if (!said?.street || !sameStreet(said.street, address.street)) return false;
    // Two streets of one name in two towns are two addresses, as far as both towns were said.
    const [one, other] = [plainWords(said.place ?? ""), plainWords(address.place)];
    return !one || !other || one === other || one.split(" ").some((word) => word.length > 2 && inArea(word, address.place));
  });
  return [
    ...properties.map((home): Earlier => ({ kind: "property", ...home, closedOn: day(home.closedOn) })),
    ...deals.map(({ stage, finalPrice, closedOn, ...deal }): Earlier => ({
      ...{ kind: "deal", ...deal, stage: stage.name, outcome: stage.outcome },
      ...{ finalPrice: finalPrice ? String(finalPrice) : null, closedOn: day(closedOn) },
    })),
    ...here.slice(0, SHOWN).map((visit): Earlier => ({
      ...{ kind: "visit", id: visit.id, name: visit.name, type: visit.type, status: visit.status },
      startsAt: visit.startsAt.toISOString(),
    })),
    ...owners.map((owner): Earlier => ({ kind: "owner", ...owner })),
  ];
}

/**
 * The preparation for one visit. `support` are the reader's rights in the inbox, or null without a support level: the
 * conversation is linked only for someone who could open it there.
 */
export async function prepareVisit(by: By, eventId: string, support: SupportPermissions | null = null): Promise<Preparation> {
  return workspaceTx(by.workspaceId, async (db) => {
    const event = await db.event.findFirst({ where: { AND: [{ id: eventId }, readableWhere(by.access, "event")] } });
    if (!event) throw notFound("This event");
    const visit = (event.visit ?? {}) as Partial<VisitFacts>;
    const address = await addressOf(db, event);
    const lead = event.leadId
      ? await db.lead.findFirst({
          where: { AND: [{ id: event.leadId }, readableWhere(by.access, "lead")] },
          select: { id: true, name: true },
        })
      : null;
    const ticket =
      event.ticketId && support
        ? await db.supportTicket.findFirst({
            where: { AND: [{ id: event.ticketId, isSpam: false }, juniorWhere(!support.handleAny, by.access.userId)] },
            select: { id: true, subject: true, translatedSubject: true },
          })
        : null;
    return {
      address,
      said: {
        ...{ type: visit.type ?? null, reason: visit.reason ?? null },
        ...{ timeline: visit.timeline ?? null, about: visit.about ?? null },
      },
      lead,
      conversation: ticket && { ticketId: ticket.id, subject: ticket.translatedSubject ?? ticket.subject },
      earlier: address ? await earlierAt(db, by, event, address) : [],
    };
  });
}
