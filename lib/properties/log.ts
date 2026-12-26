import type { PropertyStatus } from "@prisma/client";
import { workspaceTx } from "@/lib/db";
import { countPhotos, missingFor, type PublishItem } from "@/lib/properties/rules";
import { DEFINITIONS } from "@/lib/records/definitions";
import { findReadable, mayRead, type By } from "@/lib/records/engine";

export type PropertyLog = {
  changes: { id: string; kind: "status" | "price"; from: string | null; to: string | null; by: string; at: string }[];
  /** What visitors would miss. */
  missing: PublishItem[];
  status: PropertyStatus;
  /** Address of the public page, once there is one. */
  page: string | null;
};

/** Status and price over time, newest first, and whether the property is ready to be shown. */
export async function propertyLog(by: By, id: string): Promise<PropertyLog> {
  return workspaceTx(by.workspaceId, async (db) => {
    await findReadable(db, by.access, DEFINITIONS.properties, id);
    const property = await db.property.findUniqueOrThrow({ where: { id } });
    const kinds = (["status", "price"] as const).filter((kind) => mayRead(by.access, DEFINITIONS.properties, kind));
    const changes = await db.propertyChange.findMany({
      where: { propertyId: id, kind: { in: [...kinds] } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 100,
    });
    const shown = property.publishedAt && property.publicSlug && !["DRAFT", "ARCHIVED"].includes(property.status);
    return {
      changes: changes.map(({ id: entryId, kind, from, to, byName, createdAt }) => ({
        ...{ id: entryId, kind: kind as "status" | "price", from, to },
        ...{ by: byName, at: createdAt.toISOString() },
      })),
      missing: missingFor(property, await countPhotos(db, id)),
      status: property.status,
      page: shown ? `/homes/${property.publicSlug}` : null,
    };
  });
}
