import type { Prisma, Property } from "@prisma/client";
import { type Access, readableWhere } from "@/lib/access/permissions";
import type { Tx } from "@/lib/db";
import { invalid } from "@/lib/http/errors";
import { creditsOf } from "@/lib/listings/own";
import { publicFacts } from "@/lib/properties/public";
import { coversOf, LIVE, isLive } from "@/lib/properties/rules";
import { appAddress } from "@/lib/settings/address";

/** The most homes one message can carry. */
export const MOST_CARDS = 5;

/** A home as anyone may see it in a conversation, an email or a call. Made from the publishable facts and nothing else. */
export type PropertyCard = {
  /** False for a home that is sold, withdrawn or taken down since the card was sent. */
  live: boolean;
  /** The street, or the area when the street is hidden. Null when there is nothing left to show. */
  name: string | null;
  place: string;
  purpose: Property["purpose"] | null;
  underOffer: boolean;
  price: string | null;
  currency: string;
  bedrooms: number | null;
  bathrooms: number | null;
  interiorSize: number | null;
  areaUnit: string;
  photo: string | null;
  url: string | null;
  /** Who the listing data comes from, when its source wants that shown. */
  credit?: string;
};

const pageOf = (property: Pick<Property, "publicSlug" | "publishedAt">) =>
  property.publicSlug && property.publishedAt ? appAddress(`/homes/${property.publicSlug}`) : null;

function cardOf(property: Property, areaUnit: string, photo: string | null): PropertyCard {
  const facts = publicFacts(property);
  const place = [facts.area, facts.city].filter(Boolean).join(", ");
  const name = facts.street ?? (place || facts.listingNumber);
  const live = isLive(property.status);
  return {
    live,
    name,
    place: facts.street ? place : "",
    purpose: facts.purpose,
    underOffer: facts.status === "UNDER_OFFER",
    price: live ? facts.price : null,
    currency: facts.currency,
    bedrooms: facts.bedrooms,
    bathrooms: facts.bathrooms,
    interiorSize: facts.interiorSize,
    areaUnit,
    photo,
    url: live ? pageOf(property) : null,
  };
}

const GONE: Omit<PropertyCard, "areaUnit" | "currency"> = {
  ...{ live: false, name: null, place: "", purpose: null, underOffer: false, price: null },
  ...{ bedrooms: null, bathrooms: null, interiorSize: null, photo: null, url: null },
};

/** The card of each home that was ever public. One that never was, or no longer exists, gives an empty card. */
export async function propertyCards(db: Tx, ids: readonly string[]): Promise<Map<string, PropertyCard>> {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return new Map();
  const [properties, covers, credits, { areaUnit, currency }] = await Promise.all([
    db.property.findMany({ where: { id: { in: wanted }, publishedAt: { not: null }, status: { notIn: ["DRAFT", "ARCHIVED"] } } }),
    coversOf(db, wanted),
    creditsOf(db, wanted),
    db.workspace.findFirstOrThrow({ select: { areaUnit: true, currency: true } }),
  ]);
  const found = new Map(properties.map((property) => [property.id, property]));
  return new Map(
    wanted.map((id) => {
      const property = found.get(id);
      const credit = credits.get(id);
      return [
        id,
        property
          ? { ...cardOf(property, areaUnit, covers.get(id) ?? null), ...(credit && { credit }) }
          : { ...GONE, areaUnit, currency },
      ];
    }),
  );
}

/** The home behind the address of a public listing page. */
export async function propertyOfPage(db: Tx, path: string | null | undefined): Promise<string | null> {
  const slug = /^\/homes\/([a-z0-9-]{8,90})\/?$/.exec(path ?? "")?.[1];
  if (!slug) return null;
  const property = await db.property.findFirst({
    where: { publicSlug: slug, publishedAt: { not: null }, status: { notIn: ["DRAFT", "ARCHIVED"] } },
    select: { id: true },
  });
  return property?.id ?? null;
}

/** A home the team can send, under the name the team uses. */
export type CardChoice = { id: string; name: string; addressHidden: boolean; card: PropertyCard };

export async function searchCards(db: Tx, access: Access, text: string, take = 8): Promise<CardChoice[]> {
  const words = text.trim().slice(0, 100).split(/\s+/).filter(Boolean);
  const holds = (word: string): Prisma.PropertyWhereInput => {
    const contains = { contains: word, mode: "insensitive" as const };
    return { OR: [{ name: contains }, { area: contains }, { city: contains }, { listingNumber: contains }] };
  };
  const properties = await db.property.findMany({
    where: {
      AND: [readableWhere(access, "property"), { status: { in: [...LIVE] }, publishedAt: { not: null } }, ...words.map(holds)],
    },
    orderBy: [{ publishedAt: "desc" }, { id: "asc" }],
    select: { id: true, name: true, hideAddress: true },
    take,
  });
  const cards = await propertyCards(
    db,
    properties.map((property) => property.id),
  );
  return properties.map(({ id, name, hideAddress }) => ({ id, name, addressHidden: hideAddress, card: cards.get(id)! }));
}

/** Only homes this person can open and that are on the market now can be sent. */
export async function checkCards(db: Tx, access: Access, ids: readonly string[]): Promise<string[]> {
  const wanted = [...new Set(ids)];
  if (wanted.length > MOST_CARDS) throw invalid(`Send up to ${MOST_CARDS} homes at once.`);
  if (!wanted.length) return [];
  const sendable = await db.property.count({
    where: {
      AND: [readableWhere(access, "property"), { id: { in: wanted }, status: { in: [...LIVE] }, publishedAt: { not: null } }],
    },
  });
  if (sendable !== wanted.length) throw invalid("One of these homes is no longer on the market.");
  return wanted;
}
