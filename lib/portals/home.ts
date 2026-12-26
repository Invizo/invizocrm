import type { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { workspaceTx, type Tx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { notFound } from "@/lib/http/errors";
import { sendingPaused } from "@/lib/operations/pause";
import { adapterOf } from "@/lib/portals/adapters";
import { portalsLater } from "@/lib/portals/queue";
import type { homeOnPortal, PortalOfHome } from "@/lib/portals/shape";
import { differenceOf, stateOf, wantedHomes } from "@/lib/portals/state";
import { may } from "@/lib/access/permissions";
import { DEFINITIONS } from "@/lib/records/definitions";
import { factsOf, findReadable } from "@/lib/records/engine";

type Who = Pick<CrmContext, "workspaceId" | "access" | "actor">;

/** Where a property stands on each portal of its team, judged by what is saved now. */
export async function portalsOfHome(by: Who, propertyId: string): Promise<PortalOfHome[]> {
  const off = await sendingPaused(by.workspaceId);
  return workspaceTx(by.workspaceId, async (db) => {
    const property = await findReadable(db, by.access, DEFINITIONS.properties, propertyId);
    const { country } = await db.workspace.findUniqueOrThrow({ where: { id: by.workspaceId }, select: { country: true } });
    const portals = await db.listingPortal.findMany({
      where: { OR: [{ teamId: { in: property.teamIds }, ending: false }, { listings: { some: { propertyId, there: true } } }] },
      include: { listings: { where: { ref: propertyId } }, team: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    });
    const found: PortalOfHome[] = [];
    for (const { listings, team, ...portal } of portals) {
      const adapter = adapterOf(portal.adapter);
      if (!adapter) continue;
      const [home = null] = portal.ending ? [] : await wantedHomes(db, portal, { id: propertyId });
      const row = listings[0] ?? null;
      const { state, missing } = stateOf(adapter, country, home, row);
      found.push({
        id: portal.id,
        portal:
          portals.filter((one) => one.adapter === portal.adapter).length > 1 ? `${adapter.name}, ${team.name}` : adapter.name,
        ...{ state, missing, there: Boolean(row?.there), off: Boolean(row?.off) },
        ...{ message: state === "refused" ? (row?.message ?? null) : null, url: row?.there ? row.url : null },
        ...{ answeredAt: row?.answeredAt?.toISOString() ?? null, difference: differenceOf(row) },
        held: off
          ? "sending_off"
          : !portal.testedAt && !portal.ending
            ? "test"
            : portal.paused && !portal.ending
              ? "paused"
              : ((portal.error as "sign_in" | "down" | null) ?? null),
      });
    }
    return found;
  });
}

/** Keeps one home off one portal, or lets it on again. */
export async function setHomeOnPortal(by: Who, propertyId: string, input: z.infer<typeof homeOnPortal>): Promise<void> {
  await workspaceTx(by.workspaceId, async (db: Tx) => {
    const property = await findReadable(db, by.access, DEFINITIONS.properties, propertyId);
    if (!may(by.access, "property", "edit", factsOf(property))) throw notFound("This property");
    const portal = await db.listingPortal.findUnique({ where: { id: input.portalId } });
    const adapter = portal && adapterOf(portal.adapter);
    if (!portal || !adapter || !property.teamIds.includes(portal.teamId)) throw notFound("This portal");
    const key = { portalId: portal.id, ref: propertyId };
    await db.portalListing.upsert({
      where: { portalId_ref: key },
      create: { workspaceId: by.workspaceId, ...key, propertyId, off: input.off },
      update: { off: input.off },
    });
    await recordChange(
      db,
      by.workspaceId,
      by.actor,
      "updated",
      { type: "property", id: propertyId, label: property.name },
      { onPortal: { from: input.off ? adapter.name : null, to: input.off ? null : adapter.name } },
    );
  });
  await portalsLater(by.workspaceId);
}
