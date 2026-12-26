import type { ListingPortal, PortalListing } from "@prisma/client";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { recordChange, SYSTEM_ACTOR } from "@/lib/history/record";
import type { OutHome } from "@/lib/listings/outgoing-write";
import { sendingPaused } from "@/lib/operations/pause";
import { adapterOf } from "@/lib/portals/adapters";
import { portalsLater } from "@/lib/portals/queue";
import { digestOf, lackingOf, openDetails, wantedHomes } from "@/lib/portals/state";
import { PortalError, type PortalAdapter, type PortalClient } from "@/lib/portals/types";
import { tellAdmins } from "@/lib/records/tell-admins";
import { outsideFetch } from "@/lib/security/outside";

export type Deps = { fetch?: typeof fetch; now?: Date };

const MINUTE = 60_000;
/** Longer than the slowest single answer. It is renewed with each home. */
const RUN = 5 * MINUTE;
const LONG_DOWN = 3 * 60 * MINUTE;

const table = (workspaceId: string) => workspaceDb(workspaceId) as unknown as Tx;

/** Lets one run at a time use a portal. False when another one does. */
export async function holdPortal(portal: Pick<ListingPortal, "id" | "workspaceId">, work: () => Promise<void>): Promise<boolean> {
  const db = table(portal.workspaceId);
  const now = new Date();
  const { count } = await db.listingPortal.updateMany({
    where: { id: portal.id, OR: [{ busyUntil: null }, { busyUntil: { lt: now } }] },
    data: { busyUntil: new Date(now.getTime() + RUN) },
  });
  if (!count) return false;
  try {
    await work();
  } finally {
    await db.listingPortal.updateMany({ where: { id: portal.id }, data: { busyUntil: null } });
  }
  return true;
}

/** Remembers that the portal does not answer, so the next tries come further and further apart. */
export async function noteFailure(portal: ListingPortal, name: string, error: PortalError, now: Date): Promise<void> {
  const wait = error.waitSeconds ? error.waitSeconds * 1000 : Math.min(MINUTE * 2 ** portal.tries, 60 * MINUTE);
  const since = portal.failingSince ?? now;
  await table(portal.workspaceId).listingPortal.updateMany({
    where: { id: portal.id },
    data: {
      ...{ error: error.kind, failingSince: since, tries: { increment: 1 } },
      waitUntil: new Date(now.getTime() + Math.min(wait, 6 * 60 * MINUTE)),
    },
  });
  if (error.kind === "sign_in" || now.getTime() - since.getTime() > LONG_DOWN)
    await tellAdmins(portal.workspaceId, "connection_failed", { type: "portal", id: portal.id, label: name }, 24 * 60);
}

type Run = { portal: ListingPortal; adapter: PortalAdapter; client: PortalClient; country: string; now: Date };

async function sendHome({ portal, adapter, client, country, now }: Run, home: OutHome, before: PortalListing | undefined) {
  if (lackingOf(adapter, home, country).length) return;
  const body = adapter.write(home);
  const digest = digestOf(body);
  if (before && (before.sent === digest || before.refused === digest)) return;
  const db = table(portal.workspaceId);
  // Noted before it is sent: if this run dies in between, the home is still taken off later.
  const row = await db.portalListing.upsert({
    where: { portalId_ref: { portalId: portal.id, ref: home.key } },
    create: { workspaceId: portal.workspaceId, portalId: portal.id, propertyId: home.key, ref: home.key, there: true },
    update: { there: true },
  });
  const done = (data: Partial<PortalListing>) =>
    db.portalListing.updateMany({ where: { id: row.id }, data: { ...data, answeredAt: now } as object });
  try {
    const { url } = await client.send(home.key, body);
    await done({ sent: digest, refused: null, message: null, url: safeUrl(url) });
  } catch (error) {
    if (!(error instanceof PortalError) || error.kind !== "refused") throw error;
    await done({ refused: digest, message: error.message || null, there: Boolean(before?.there) });
  }
}

/** The portal's own text becomes a link on the property page, so only a web address is taken. */
const safeUrl = (url: string | null) => (url && /^https?:\/\//i.test(url) && URL.canParse(url) ? url.slice(0, 1000) : null);

async function takeOff({ portal, client, now }: Run, row: PortalListing) {
  const db = table(portal.workspaceId);
  try {
    await client.withdraw(row.ref);
    await db.portalListing.updateMany({
      where: { id: row.id },
      data: { there: false, sent: null, refused: null, message: null, url: null, answeredAt: now },
    });
  } catch (error) {
    if (!(error instanceof PortalError) || error.kind !== "refused") throw error;
    // The daily comparison sees that the home is still there and tries again.
    await db.portalListing.updateMany({
      where: { id: row.id },
      data: { refused: "withdraw", message: error.message || null, answeredAt: now },
    });
  }
}

/** Sends what differs between here and the portal. What is saved now counts, however many changes came before. */
export async function syncPortal(workspaceId: string, portalId: string, deps: Deps = {}): Promise<boolean> {
  const now = deps.now ?? new Date();
  const db = table(workspaceId);
  const first = await db.listingPortal.findUnique({ where: { id: portalId } });
  const adapter = first && adapterOf(first.adapter);
  if (!first || !adapter?.accepted) return true;
  if ((!first.testedAt && !first.ending) || (first.paused && !first.ending)) return true;
  if (first.waitUntil && first.waitUntil > now) return true;
  return holdPortal(first, async () => {
    const portal = await db.listingPortal.findUnique({ where: { id: portalId } });
    if (!portal) return;
    const { country } = await db.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { country: true } });
    const client = adapter.connect(openDetails(portal), deps.fetch ?? (outsideFetch as typeof fetch));
    const run: Run = { portal, adapter, client, country: country ?? "", now };
    const [homes, rows] = await workspaceTx(
      workspaceId,
      async (tx) => [
        portal.ending ? [] : await wantedHomes(tx, portal),
        await tx.portalListing.findMany({ where: { portalId } }),
      ],
      { timeout: 60_000 },
    );
    const known = new Map(rows.map((row) => [row.ref, row]));
    const wanted = new Set(homes.map((home) => home.key).filter((key) => !known.get(key)?.off));
    const stay = () => db.listingPortal.updateMany({ where: { id: portalId }, data: { busyUntil: new Date(Date.now() + RUN) } });
    try {
      // First what must go: a sold home that stays public does more harm than a new one that comes later.
      for (const row of rows) {
        if (!row.there || wanted.has(row.ref) || row.refused === "withdraw") continue;
        await stay();
        await takeOff(run, row);
      }
      for (const home of homes) {
        if (!wanted.has(home.key)) continue;
        await stay();
        await sendHome(run, home, known.get(home.key));
      }
      await db.listingPortal.updateMany({
        where: { id: portalId },
        data: { error: null, failingSince: null, waitUntil: null, tries: 0 },
      });
    } catch (error) {
      if (!(error instanceof PortalError)) throw error;
      return noteFailure(portal, adapter.name, error, now);
    }
    if (portal.ending && !(await db.portalListing.count({ where: { portalId, there: true } })))
      await removePortal(workspaceId, portal, adapter.name);
  });
}

async function removePortal(workspaceId: string, portal: ListingPortal, name: string) {
  await workspaceTx(workspaceId, async (tx) => {
    await tx.listingPortal.delete({ where: { id: portal.id } });
    await recordChange(tx, workspaceId, SYSTEM_ACTOR, "deleted", { type: "listing_portal", id: portal.id, label: name }, {});
  });
}

export async function syncPortals(workspaceId?: string, deps: Deps = {}): Promise<void> {
  const portals = await systemDb().listingPortal.findMany({
    where: { ...(workspaceId && { workspaceId }), OR: [{ testedAt: { not: null }, paused: false }, { ending: true }] },
    select: { id: true, workspaceId: true },
  });
  let failed: unknown;
  for (const portal of portals) {
    if (await sendingPaused(portal.workspaceId)) continue;
    try {
      // Another run has read the homes before this change, so it is looked at once more.
      if (!(await syncPortal(portal.workspaceId, portal.id, deps)) && workspaceId) await portalsLater(workspaceId);
    } catch (error) {
      failed ??= error;
    }
  }
  // One portal does not hold up the others, but the job still shows that something went wrong.
  if (failed) throw failed;
}
