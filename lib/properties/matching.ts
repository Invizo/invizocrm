import type { Match, Prisma, Property, Request } from "@prisma/client";
import { workspaceTx, type Tx } from "@/lib/db";
import { SYSTEM_ACTOR } from "@/lib/history/record";
import { notify } from "@/lib/records/notifications";

export type Fit = "yes" | "close" | "no" | "unknown";
export type Criterion = "price" | "area" | "type" | "bedrooms" | "bathrooms" | "size" | "mustHave";
/** `off`: how far away a close value is, in percent for price and size, in rooms for rooms. `names`: unknown must-haves. */
export type MatchDetail = { criterion: Criterion; fit: Fit; off?: number; names?: string[] };

const WEIGHT: Record<Criterion, number> = { price: 30, area: 30, type: 15, bedrooms: 10, bathrooms: 5, size: 10, mustHave: 10 };
const SHARE: Record<Fit, number> = { yes: 1, close: 0.6, unknown: 0.5, no: 0 };
/** Up to this far outside a range counts as close. */
const NEAR = 10;
/** Below this a property is not worth showing. */
export const LOWEST_SCORE = 60;

type Wanted = Pick<
  Request,
  "purpose" | "types" | "areas" | "priceMin" | "priceMax" | "sizeMin" | "sizeMax" | "bedroomsMin" | "bathroomsMin" | "mustHave"
>;
type Offered = Pick<
  Property,
  "purpose" | "type" | "area" | "city" | "postalCode" | "price" | "interiorSize" | "bedrooms" | "bathrooms" | "features"
>;

const plain = (value: string) =>
  value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** An open end is no limit. */
function range(criterion: Criterion, value: unknown, low: unknown, high: unknown): MatchDetail | null {
  if (low === null && high === null) return null;
  if (value === null) return { criterion, fit: "unknown" };
  const number = Number(value);
  const over = high !== null && number > Number(high) ? ((number - Number(high)) / Number(high)) * 100 : 0;
  const under = low !== null && number < Number(low) ? ((number - Number(low)) / Number(low)) * 100 : 0;
  const off = over || under;
  if (!off) return { criterion, fit: "yes" };
  return { criterion, fit: Math.abs(off) <= NEAR ? "close" : "no", off: Math.round(off * 10) / 10 };
}

function rooms(criterion: Criterion, value: number | null, least: number | null): MatchDetail | null {
  if (least === null) return null;
  if (value === null) return { criterion, fit: "unknown" };
  if (value >= least) return { criterion, fit: "yes" };
  return { criterion, fit: least - value === 1 ? "close" : "no", off: value - least };
}

/**
 * Compares what someone looks for with one property. Null when it is not a match: another purpose, a missing
 * must-have, another area, or a price far outside the range. Only what the request states is counted.
 */
export function compare(request: Wanted, property: Offered): { score: number; details: MatchDetail[] } | null {
  if (request.purpose !== property.purpose) return null;
  const details: MatchDetail[] = [];
  const add = (detail: MatchDetail | null) => detail && details.push(detail);

  add(range("price", property.price, request.priceMin, request.priceMax));
  if (request.areas.length) {
    const places = [property.area, property.city, property.postalCode]
      .filter((place): place is string => Boolean(place))
      .map(plain);
    const found = request.areas.map(plain).some((area) => places.some((place) => ` ${place} `.includes(` ${area} `)));
    add({ criterion: "area", fit: found ? "yes" : places.length ? "no" : "unknown" });
  }
  if (request.types.length)
    add({ criterion: "type", fit: property.type ? (request.types.includes(property.type) ? "yes" : "no") : "unknown" });
  add(rooms("bedrooms", property.bedrooms, request.bedroomsMin));
  add(rooms("bathrooms", property.bathrooms, request.bathroomsMin));
  add(range("size", property.interiorSize, request.sizeMin, request.sizeMax));
  if (request.mustHave.length) {
    const has = property.features.map(plain);
    const missing = request.mustHave.filter((wish) => !has.some((feature) => ` ${feature} `.includes(` ${plain(wish)} `)));
    // Nobody has written down any feature yet, so nothing can be said about this one.
    if (missing.length && has.length) return null;
    add({ criterion: "mustHave", fit: missing.length ? "unknown" : "yes", ...(missing.length && { names: missing }) });
  }

  if (details.some((detail) => detail.fit === "no" && (detail.criterion === "price" || detail.criterion === "area"))) return null;
  const total = details.reduce((sum, detail) => sum + WEIGHT[detail.criterion], 0);
  const reached = details.reduce((sum, detail) => sum + WEIGHT[detail.criterion] * SHARE[detail.fit], 0);
  const score = total ? Math.round((reached / total) * 100) : LOWEST_SCORE;
  return score >= LOWEST_SCORE ? { score, details } : null;
}

// ------------------------------------------------------------------------------------------------ Keeping matches

type DeclinedAt = { price: string | null; status: string };

/** Why a declined property comes back, or null when nothing changed since. */
function returnedBy(match: Match, property: Property): "price" | "status" | null {
  const then = match.declinedAt as DeclinedAt | null;
  if (match.state !== "DECLINED" || !then) return null;
  if (then.price !== (property.price ? String(property.price) : null)) return "price";
  return then.status !== property.status ? "status" : null;
}

/** Saves what a comparison found. Returns true when the agent should hear about it. */
async function keep(db: Tx, request: Request, property: Property, known: Match | undefined): Promise<boolean> {
  const found = request.status === "OPEN" && property.status === "ACTIVE" ? compare(request, property) : null;
  if (!found) {
    // What the agent already worked on stays as a record of it.
    if (known?.state === "NEW") await db.match.delete({ where: { id: known.id } });
    return false;
  }
  const data = { score: found.score, details: found.details as unknown as Prisma.InputJsonValue };
  if (!known) {
    const ids = { workspaceId: request.workspaceId, requestId: request.id, propertyId: property.id };
    return (await db.match.createMany({ data: [{ ...ids, ...data }], skipDuplicates: true })).count > 0;
  }
  const returned = returnedBy(known, property);
  await db.match.update({ where: { id: known.id }, data: { ...data, ...(returned && { state: "NEW", returned }) } });
  return Boolean(returned);
}

/** Compares one property with every open request, or one request with every active property. */
export async function runMatching(
  workspaceId: string,
  subject: { propertyId?: string; requestId?: string },
): Promise<{ found: number }> {
  return workspaceTx(
    workspaceId,
    async (db) => {
      if (subject.propertyId) {
        const property = await db.property.findFirst({ where: { id: subject.propertyId } });
        if (!property) return { found: 0 };
        const known = await db.match.findMany({ where: { propertyId: property.id } });
        const requests = await db.request.findMany({
          where: { OR: [{ status: "OPEN", purpose: property.purpose }, { id: { in: known.map((match) => match.requestId) } }] },
        });
        const agents: (string | null)[] = [];
        for (const request of requests)
          if (
            await keep(
              db,
              request,
              property,
              known.find((match) => match.requestId === request.id),
            )
          )
            agents.push(request.assignedToId);
        const label = { recordType: "property", recordId: property.id, label: property.name };
        await notify(db, workspaceId, SYSTEM_ACTOR, agents, "match_new", label);
        return { found: agents.length };
      }
      const request = await db.request.findFirst({ where: { id: subject.requestId } });
      if (!request) return { found: 0 };
      const known = await db.match.findMany({ where: { requestId: request.id } });
      const properties = await db.property.findMany({
        where: { OR: [{ status: "ACTIVE", purpose: request.purpose }, { id: { in: known.map((match) => match.propertyId) } }] },
      });
      let found = 0;
      for (const property of properties)
        if (
          await keep(
            db,
            request,
            property,
            known.find((match) => match.propertyId === property.id),
          )
        )
          found += 1;
      return { found };
    },
    { timeout: 60_000 },
  );
}
