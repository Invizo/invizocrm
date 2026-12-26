import type { Prisma, Property } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { FEED_FIELDS, rulesOf } from "@/lib/listings/shape";

/** Same value, whichever way it is stored: 350000 and "350000.00" are one price. */
export function sameValue(a: unknown, b: unknown): boolean {
  const plain = (value: unknown): unknown => {
    if (value === null || value === undefined || value === "" || value === false) return null;
    if (Array.isArray(value)) return value.length ? JSON.stringify(value.map(String)) : null;
    const text = String(value);
    return text.trim() && Number.isFinite(Number(text)) ? Number(text) : text;
  };
  return plain(a) === plain(b);
}

/** A field a person changed on an imported home belongs to them: the next import leaves it alone. */
export async function keepOwnFields(
  db: Tx,
  property: { id: string; [field: string]: unknown },
  changed: string[],
): Promise<void> {
  const fields = changed.filter((field) => (FEED_FIELDS as readonly string[]).includes(field));
  if (!fields.length) return;
  const item = await db.listingItem.findFirst({
    where: { propertyId: property.id },
    select: { id: true, values: true, overrides: true },
  });
  if (!item) return;
  const values = item.values as Record<string, unknown>;
  const differ = fields.filter((field) => !sameValue(values[field], property[field]));
  const overrides = [...new Set([...item.overrides.filter((field) => !fields.includes(field)), ...differ])];
  await db.listingItem.update({ where: { id: item.id }, data: { overrides } });
}

export async function keepOwnPhotos(db: Tx, propertyId: string): Promise<void> {
  await db.listingItem.updateMany({
    where: { propertyId, NOT: { overrides: { has: "photos" } } },
    data: { overrides: { push: "photos" } },
  });
}

/** What `ListingItem.extra` holds. */
export type ItemExtra = {
  office?: string | null;
  updatedAt?: string | null;
  photos?: { url?: string; name?: string; description?: string; floorPlan?: boolean; version?: string }[];
  /** Photo of the source to our file. An empty text stands for one that could not be used. */
  files?: Record<string, string>;
  tries?: number;
  /** A property was made for it once. Deleted here, it does not come back by itself. */
  made?: boolean;
  /** The property that was here before and has the same listing number. */
  knownId?: string;
  rawAt?: string;
};
export const extraOf = (stored: unknown): ItemExtra => (stored ?? {}) as ItemExtra;
export const json = (value: unknown) => JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;

/** Who the listing data of a public home comes from, when the source wants that shown. */
export async function creditsOf(db: Tx, propertyIds: readonly string[]): Promise<Map<string, string>> {
  if (!propertyIds.length) return new Map();
  const items = await db.listingItem.findMany({
    where: { propertyId: { in: [...propertyIds] } },
    select: { propertyId: true, extra: true, source: { select: { rules: true } } },
  });
  return new Map(
    items.flatMap(({ propertyId, extra, source }) => {
      const { attribution, showOffice } = rulesOf(source.rules);
      const credit = [showOffice ? extraOf(extra).office : null, attribution].filter(Boolean).join(". ");
      return credit ? [[propertyId!, credit] as const] : [];
    }),
  );
}

export type FieldOrigin = {
  source: { id: string; name: string };
  /** Reference of the home at the source. */
  externalId: string;
  seenAt: string;
  gone: boolean;
  /** Fields the source fills. */
  fields: string[];
  /** Fields that were changed here, with what the source says now. */
  own: { field: string; theirs: string | null }[];
};
export async function originOf(db: Tx, property: Pick<Property, "id">): Promise<FieldOrigin | null> {
  const item = await db.listingItem.findFirst({ where: { propertyId: property.id }, include: { source: true } });
  if (!item) return null;
  const values = item.values as Record<string, unknown>;
  return {
    source: { id: item.source.id, name: item.source.name },
    externalId: item.externalId,
    seenAt: item.seenAt.toISOString(),
    gone: item.status === "GONE",
    fields: Object.keys(values).filter((field) => !item.overrides.includes(field)),
    own: item.overrides.map((field) => {
      const theirs = values[field];
      return { field, theirs: theirs === null || theirs === undefined ? null : [theirs].flat().join(", ").slice(0, 300) };
    }),
  };
}
