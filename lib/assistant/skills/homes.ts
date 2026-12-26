import type { Prisma, Property } from "@prisma/client";
import { z } from "zod";
import { workspaceDb, type Tx } from "@/lib/db";
import { compare, type MatchDetail } from "@/lib/properties/matching";
import { MOST_CARDS } from "@/lib/properties/cards";
import { findPosition, type Position } from "@/lib/properties/position";
import { publicFacts, type PublicFacts } from "@/lib/properties/public";
import { LIVE } from "@/lib/properties/rules";
import { PROPERTY_TYPES, PURPOSES } from "@/lib/records/definitions";

/**
 * What an assistant may know about a home: the facts of its public page, without the position. Every skill that speaks
 * of a home goes through here, so owners, lowest prices, notes, own fields and hidden addresses cannot reach a prompt.
 */
export type HomeFacts = Omit<PublicFacts, "position"> & { id: string; areaUnit: string };

export function homeFacts(property: Property, areaUnit: string): HomeFacts {
  const { position: _position, ...facts } = publicFacts(property);
  return { id: property.id, ...facts, areaUnit };
}

const LIVE_HOMES = { status: { in: [...LIVE] }, publishedAt: { not: null } } satisfies Prisma.PropertyWhereInput;

/** A published home that is for sale or rent now. Anything else does not exist for an assistant. */
export const liveHome = (db: Tx, id: string) => db.property.findFirst({ where: { id, ...LIVE_HOMES } });

const amount = z.coerce.number().positive().max(1e12).nullish();
const count = z.coerce.number().int().min(0).max(50).nullish();

export const homeFilter = z.object({
  purpose: z.enum(PURPOSES).nullish(),
  /** Areas, cities, postal codes or landmarks, as the visitor said them. Any one of them is enough. */
  places: z.array(z.string().trim().min(1).max(80)).max(6).default([]),
  types: z.array(z.enum(PROPERTY_TYPES)).max(9).default([]),
  priceMin: amount,
  priceMax: amount,
  bedroomsMin: count,
  bathroomsMin: count,
  sizeMin: amount,
  sizeMax: amount,
  features: z.array(z.string().trim().min(1).max(60)).max(8).default([]),
  /** Homes the visitor has seen already. */
  except: z.array(z.string().max(40)).max(40).default([]),
});
export type HomeFilter = z.input<typeof homeFilter>;

export type FoundHome = {
  home: Omit<HomeFacts, "description">;
  /** How it differs from what was asked, in words. */ differs: string[];
};
export type FoundHomes = {
  /** Homes that fit everything. When there are none, `homes` holds the closest ones with what differs. */
  exact: boolean;
  /** How many fit, shown or not. */
  total: number;
  homes: FoundHome[];
};

// ------------------------------------------------------------------------------------------------ Places

const plain = (text: string) =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const FILLER = new Set("a an and around at by close distance from in near nearby next of the to walking within".split(" "));
const wordsOf = (place: string) =>
  plain(place)
    .split(" ")
    .filter((word) => word && !FILLER.has(word));

/** Only what the public page says is searched, so a hidden street or postal code cannot be guessed by asking for it. */
function isIn(facts: PublicFacts, place: string): boolean {
  const words = wordsOf(place);
  if (!words.length) return true;
  const names = [facts.area, facts.city, facts.postalCode, facts.street].flatMap((name) => (name ? [plain(name)] : []));
  if (names.some((name) => ` ${name} `.includes(` ${words.join(" ")} `))) return true;
  const text = ` ${plain([facts.description, ...facts.features].filter(Boolean).join(" "))} `;
  return words.every((word) => text.includes(` ${word} `));
}

const NEAR_KM = 3;
function kilometers(a: Position, b: Position): number {
  const rad = Math.PI / 180;
  const x = Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2;
  const y = Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(x + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * y));
}

/** Where a landmark is, when an address search is set up. Without one, or when it fails, only names count. */
async function pointsOf(places: string[]): Promise<Position[]> {
  const found = await Promise.all(places.slice(0, 2).map((place) => findPosition(place).catch(() => null)));
  return found.filter((point): point is Position => Boolean(point));
}

// ------------------------------------------------------------------------------------------------ Search

const money = (value: number, currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency, maximumFractionDigits: 0 }).format(value);

function inWords({ criterion, fit, off, names }: MatchDetail, facts: PublicFacts, filter: z.output<typeof homeFilter>): string {
  const price = Number(facts.price ?? 0);
  if (criterion === "mustHave") return `not stated: ${(names ?? []).join(", ")}`;
  if (fit === "unknown") return `${criterion} not stated`;
  if (criterion === "price")
    return filter.priceMax && price > filter.priceMax
      ? `${money(price - filter.priceMax, facts.currency)} over the highest price`
      : `${money((filter.priceMin ?? price) - price, facts.currency)} under the lowest price`;
  if (criterion === "bedrooms" || criterion === "bathrooms") {
    const fewer = Math.abs(off ?? 0);
    return `${fewer} ${fewer === 1 ? criterion.slice(0, -1) : criterion} fewer`;
  }
  if (criterion === "type") return `it is a ${facts.type}`;
  return `the size is ${(off ?? 0) > 0 ? "larger" : "smaller"} than asked`;
}

/** Buyer matching drops a home that is over a tenth outside the price; someone asking still hears of the nearest one. */
const FAR_PRICE = 0.5;

/** How far a price is outside the range, as a share of the limit it passes; 0 inside it. */
function priceGap(price: number, min: number | null, max: number | null): number {
  if (max && price > max) return (price - max) / max;
  return min && price < min ? (min - price) / min : 0;
}

type Candidate = { property: Property; facts: PublicFacts; score: number; differs: string[]; placed: boolean };

/** Up to five homes that fit, or the closest ones with what differs. */
export async function searchProperties(
  workspaceId: string,
  input: HomeFilter,
  {
    landmarks = true,
  }: { /** Look a place up on the map when no home names it, which asks an outside service. */ landmarks?: boolean } = {},
): Promise<FoundHomes> {
  const filter = homeFilter.parse(input);
  const db = workspaceDb(workspaceId);
  const [{ areaUnit, currency }, properties] = await Promise.all([
    db.workspace.findFirstOrThrow({ select: { areaUnit: true, currency: true } }),
    db.property.findMany({
      where: { ...LIVE_HOMES, ...(filter.purpose && { purpose: filter.purpose }), id: { notIn: filter.except } },
      orderBy: { publishedAt: "desc" },
      take: 3000,
    }),
  ]);
  const { priceMin = null, priceMax = null, bedroomsMin = null, bathroomsMin = null, sizeMin = null, sizeMax = null } = filter;
  const consider = (property: Property, anyPrice: boolean): Candidate[] => {
    const facts = publicFacts(property);
    // The amounts are typed in the money of the workspace; a price in another one cannot be compared.
    const priced = property.currency === currency && !anyPrice;
    const gap = anyPrice && property.currency === currency ? priceGap(Number(facts.price ?? 0), priceMin, priceMax) : 0;
    if (gap > FAR_PRICE) return [];
    const found = compare(
      {
        ...{ purpose: property.purpose, types: filter.types, areas: [], mustHave: filter.features },
        ...(priced ? { priceMin, priceMax } : { priceMin: null, priceMax: null }),
        ...{ bedroomsMin, bathroomsMin, sizeMin, sizeMax },
      } as unknown as Parameters<typeof compare>[0],
      { ...property, features: facts.features },
    );
    if (!found) return [];
    const differs = found.details.filter((detail) => detail.fit !== "yes").map((detail) => inWords(detail, facts, filter));
    if (gap) differs.push(inWords({ criterion: "price", fit: "no" }, facts, filter));
    if (property.currency !== currency && (priceMin || priceMax)) differs.push(`the price is in ${property.currency}`);
    const placed = !filter.places.length || filter.places.some((place) => isIn(facts, place));
    return [{ property, facts, score: found.score * (1 - gap), differs, placed }];
  };
  const near = properties.flatMap((property) => consider(property, false));
  // Without a home that fits everything, one at another price counts as close too.
  const known = new Set(near.map((entry) => entry.property.id));
  const others = () =>
    properties
      .filter((property) => !known.has(property.id))
      .flatMap((property) => consider(property, true))
      .filter((entry) => entry.placed || !near.length);
  const fits = near.some((entry) => entry.placed && !entry.differs.length) ? near : [...near, ...others()];

  if (landmarks && filter.places.length && !fits.some((entry) => entry.placed)) {
    const points = await pointsOf(filter.places);
    for (const entry of fits) {
      const { position } = entry.facts;
      if (position && points.some((point) => kilometers(point, position) <= NEAR_KM)) entry.placed = true;
    }
  }

  const best = (list: Candidate[]) => list.sort((a, b) => b.score - a.score);
  const exact = best(fits.filter((entry) => entry.placed && !entry.differs.length));
  const elsewhere = fits
    .filter((entry) => !entry.placed)
    .map((entry) => ({
      ...entry,
      differs: [...entry.differs, `it is in ${entry.facts.area ?? entry.facts.city ?? "another area"}`],
    }));
  // A home in the right place that is close beats one that fits elsewhere.
  const closest = [...best(fits.filter((entry) => entry.placed)), ...best(elsewhere)];
  const shown = (exact.length ? exact : closest).slice(0, MOST_CARDS);
  return {
    exact: exact.length > 0,
    total: exact.length || closest.length,
    homes: shown.map(({ property, differs }) => {
      const { description: _description, ...home } = homeFacts(property, areaUnit);
      return { home, differs };
    }),
  };
}

export async function getProperty(workspaceId: string, id: string): Promise<HomeFacts | null> {
  const db = workspaceDb(workspaceId);
  const property = await liveHome(db, id);
  if (!property) return null;
  const { areaUnit } = await db.workspace.findFirstOrThrow({ select: { areaUnit: true } });
  return homeFacts(property, areaUnit);
}
