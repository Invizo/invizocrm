import { Prisma, type ListingPortal } from "@prisma/client";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { SYSTEM_ACTOR } from "@/lib/history/record";
import { sendingPaused } from "@/lib/operations/pause";
import { adapterOf } from "@/lib/portals/adapters";
import type { Difference } from "@/lib/portals/shape";
import { digestOf, openDetails, wantedHomes } from "@/lib/portals/state";
import { holdPortal, noteFailure, syncPortal, type Deps } from "@/lib/portals/sync";
import { PortalError } from "@/lib/portals/types";
import { notify } from "@/lib/records/notifications";
import { tellAdmins } from "@/lib/records/tell-admins";
import { outsideFetch } from "@/lib/security/outside";

/** A portal may take a while to show what it took. */
const SETTLES = 3_600_000;
/** How long a home deleted here is still looked for there. */
const LOOKED_FOR = 30 * 24 * SETTLES;
const samePrice = (ours: string | null, theirs: string | null) => ours === theirs || Number(ours) === Number(theirs);

/** Looks at what the portal shows. What differs is listed, and the state here is sent again. */
export async function comparePortal(workspaceId: string, portalId: string, deps: Deps = {}): Promise<void> {
  const now = deps.now ?? new Date();
  const db = workspaceDb(workspaceId) as unknown as Tx;
  const portal = await db.listingPortal.findUnique({ where: { id: portalId } });
  const adapter = portal && adapterOf(portal.adapter);
  if (!portal?.testedAt || portal.paused || portal.ending || !adapter?.accepted) return;
  const held = await holdPortal(portal, async () => {
    try {
      const shown = await adapter.connect(openDetails(portal), deps.fetch ?? (outsideFetch as typeof fetch)).list();
      await workspaceTx(workspaceId, (tx) => settle(tx, portal, shown, now), { timeout: 60_000 }).then((left) =>
        Promise.all(left.map((about) => tellAdmins(workspaceId, "portal_still_public", about))),
      );
    } catch (error) {
      if (!(error instanceof PortalError)) throw error;
      await noteFailure(portal, adapter.name, error, now);
    }
  });
  if (held) await syncPortal(workspaceId, portalId, deps);
}

type About = { type: string; id: string; label: string };
type Shown = { ref: string; price: string | null };

/** Returns homes that were still public and that nobody looks after. */
async function settle(db: Tx, portal: ListingPortal, shown: Shown[], now: Date): Promise<About[]> {
  const adapter = adapterOf(portal.adapter)!;
  const homes = new Map((await wantedHomes(db, portal)).map((home) => [home.key, home]));
  const rows = await db.portalListing.findMany({
    where: { portalId: portal.id },
    include: { property: { select: { id: true, name: true, assignedToId: true } } },
  });
  const theirs = new Map(shown.map((one) => [one.ref, one]));
  const nobody: About[] = [];
  for (const row of rows) {
    const there = theirs.get(row.ref);
    const settled = !row.answeredAt || now.getTime() - row.answeredAt.getTime() > SETTLES;
    const home = row.off ? undefined : homes.get(row.ref);
    const found = (kind: Difference["kind"], ours: string | null = null, other: string | null = null): Difference => ({
      ...{ kind, ours, theirs: other, at: now.toISOString() },
    });
    let data: Prisma.PortalListingUpdateManyMutationInput = {};
    if (there && !home && settled && (!row.there || row.refused === "withdraw")) {
      data = { there: true, refused: null, difference: found("still_public") };
      const { property } = row;
      if (property?.assignedToId)
        await notify(db, portal.workspaceId, SYSTEM_ACTOR, [property.assignedToId], "portal_still_public", {
          ...{ recordType: "property", recordId: property.id, label: property.name },
        });
      else if (property) nobody.push({ type: "property", id: property.id, label: property.name });
      else nobody.push({ type: "portal", id: portal.id, label: adapter.name });
    } else if (!there && row.there && row.sent && settled)
      data = { sent: null, difference: found("gone"), ...(!home && { there: false }) };
    else if (there && home && row.sent && row.sent === digestOf(adapter.write(home)) && !samePrice(home.price, there.price))
      data = { sent: null, difference: found("price", home.price, there.price) };
    else if (row.difference) data = { difference: Prisma.DbNull };
    if (Object.keys(data).length) await db.portalListing.updateMany({ where: { id: row.id }, data });
  }
  await db.portalListing.deleteMany({
    where: {
      ...{ portalId: portal.id, propertyId: null, there: false, answeredAt: { lt: new Date(now.getTime() - LOOKED_FOR) } },
      ref: { notIn: [...theirs.keys()] },
    },
  });
  const ours = new Set(rows.map((row) => row.ref));
  await db.listingPortal.updateMany({
    where: { id: portal.id },
    data: { comparedAt: now, others: shown.filter((one) => !ours.has(one.ref)).length },
  });
  return nobody;
}

export async function comparePortals(deps: Deps = {}): Promise<void> {
  const portals = await systemDb().listingPortal.findMany({
    where: { testedAt: { not: null }, paused: false, ending: false },
    select: { id: true, workspaceId: true },
  });
  let failed: unknown;
  for (const portal of portals) {
    if (await sendingPaused(portal.workspaceId)) continue;
    try {
      await comparePortal(portal.workspaceId, portal.id, deps);
    } catch (error) {
      failed ??= error;
    }
  }
  // One portal does not hold up the others, but the job still shows that something went wrong.
  if (failed) throw failed;
}
