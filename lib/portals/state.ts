import type { ListingPortal, PortalListing, Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import type { Tx } from "@/lib/db";
import { readHomes } from "@/lib/listings/outgoing";
import type { OutField } from "@/lib/listings/outgoing-shape";
import type { OutHome } from "@/lib/listings/outgoing-write";
import type { Difference, HomeState } from "@/lib/portals/shape";
import type { Details, PortalAdapter } from "@/lib/portals/types";
import { decrypt, encrypt } from "@/lib/security/encrypt";

const PURPOSE = "listing-portal";
export const lockDetails = (details: Details) => encrypt(JSON.stringify(details), PURPOSE);
export const openDetails = (portal: Pick<ListingPortal, "details">) => JSON.parse(decrypt(portal.details, PURPOSE)) as Details;

/** What belongs on this portal now: the published homes of its team that are for sale or to let. */
export async function wantedWhere(
  db: Tx,
  portal: Pick<ListingPortal, "id" | "teamId" | "adapter" | "sourced" | "createdAt">,
): Promise<Prisma.PropertyWhereInput> {
  // A home of two teams goes to a portal once, through the connection that is there longest.
  const older = await db.listingPortal.findMany({
    where: {
      ...{ adapter: portal.adapter, ending: false, id: { not: portal.id } },
      OR: [{ createdAt: { lt: portal.createdAt } }, { createdAt: portal.createdAt, id: { lt: portal.id } }],
    },
    select: { teamId: true },
  });
  return {
    ...{ publishedAt: { not: null }, publicSlug: { not: null }, status: { in: ["ACTIVE", "UNDER_OFFER"] } },
    teamIds: { has: portal.teamId },
    ...(older.length && { NOT: { teamIds: { hasSome: older.map((one) => one.teamId) } } }),
    ...(!portal.sourced && { listing: { is: null } }),
  };
}

export const wantedHomes = async (db: Tx, portal: ListingPortal, only: Prisma.PropertyWhereInput = {}): Promise<OutHome[]> =>
  readHomes(db, { AND: [await wantedWhere(db, portal), only] });

const empty = (value: unknown) =>
  value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length);

export const lackingOf = (adapter: PortalAdapter, home: OutHome, country: string): OutField[] =>
  adapter.required(home, country).filter((field) => empty(home[field]));

export const digestOf = (body: Record<string, unknown>) => createHash("sha256").update(JSON.stringify(body)).digest("base64url");

/** `home` is null when it does not belong on the portal. */
export function stateOf(
  adapter: PortalAdapter,
  country: string,
  home: OutHome | null,
  row: PortalListing | null,
): { state: HomeState; missing: OutField[] } {
  if (!home || row?.off) return { state: row?.there ? "removing" : row?.off ? "off" : "not_there", missing: [] };
  const missing = lackingOf(adapter, home, country);
  if (missing.length) return { state: "incomplete", missing };
  const digest = digestOf(adapter.write(home));
  return { state: row?.sent === digest ? "live" : row?.refused === digest ? "refused" : "waiting", missing };
}

export const differenceOf = (row: Pick<PortalListing, "difference"> | null) => (row?.difference as Difference | null) ?? null;
