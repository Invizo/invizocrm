import { workspaceTx } from "@/lib/db";
import { forbidden } from "@/lib/http/errors";
import { DEFINITIONS } from "@/lib/records/definitions";
import { mayRead, whereOf, type By, type ListQuery } from "@/lib/records/engine";

export type MapPoint = {
  id: string;
  name: string;
  area: string | null;
  status: string;
  price: string | null;
  currency: string;
  latitude: number;
  longitude: number;
};
export type MapPoints = {
  points: MapPoint[];
  /** Found by the same filters, but nobody has set a position yet. */
  unplaced: number;
  /** More than the map can show at once. */
  more: boolean;
};

const MOST_POINTS = 1000;

/** The properties of a list as places on a map, with the same search words, filters and rights as the list. */
export async function listPoints(by: By, query: ListQuery): Promise<MapPoints> {
  const definition = DEFINITIONS.properties;
  if (!mayRead(by.access, definition, "latitude") || !mayRead(by.access, definition, "longitude")) throw forbidden();
  const mayPrice = mayRead(by.access, definition, "price");
  return workspaceTx(by.workspaceId, async (db) => {
    const where = await whereOf(db, by.access, definition, query);
    const placed = { latitude: { not: null }, longitude: { not: null } };
    const rows = await db.property.findMany({
      where: { AND: [where, placed] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: MOST_POINTS + 1,
    });
    const unplaced = await db.property.count({ where: { AND: [where, { OR: [{ latitude: null }, { longitude: null }] }] } });
    return {
      points: rows.slice(0, MOST_POINTS).map((row) => ({
        ...{ id: row.id, name: row.name, area: row.area ?? row.city, status: row.status, currency: row.currency },
        ...{ price: mayPrice && row.price ? String(row.price) : null, latitude: row.latitude!, longitude: row.longitude! },
      })),
      unplaced,
      more: rows.length > MOST_POINTS,
    };
  });
}
