import type { ListingItem, ListingSource } from "@prisma/client";
import { systemDb, workspaceDb, workspaceTx } from "@/lib/db";
import { getObject } from "@/lib/files/storage";
import { applyHome, digest, NO_RAW, withdraw, workFor, type Outcome } from "@/lib/listings/apply";
import { fetchFile, fetchReso, openSftp, type Access } from "@/lib/listings/fetch";
import { readHome } from "@/lib/listings/formats";
import { json } from "@/lib/listings/own";
import { MOST_HOMES, openFile, readFile, type FeedFile } from "@/lib/listings/read";
import { FeedError, mappingOf, rulesOf, type Format, type Home, type Raw } from "@/lib/listings/shape";
import { sendingPaused } from "@/lib/operations/pause";
import { enqueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { rematch } from "@/lib/records/engine";
import { tellAdmins } from "@/lib/records/tell-admins";
import { readSecret } from "@/lib/security/encrypt";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A run that takes longer lost its worker. */
const STALE = 2 * HOUR;
const KEEP_RAW = 14 * DAY;

export const secretPurpose = (sourceId: string) => `listings:${sourceId}`;
export const uploadKey = (sourceId: string) => `feeds/${sourceId}/last`;
export const accessOf = (source: ListingSource): Access => ({
  ...source,
  secret: readSecret(source.secret, secretPurpose(source.id)),
});

export async function storedUpload(source: Pick<ListingSource, "id">): Promise<FeedFile> {
  const bytes = await getObject("PRIVATE", uploadKey(source.id));
  if (!bytes) throw new FeedError("no_file");
  return openFile({ name: "file", bytes });
}

type Loaded = { entries: Raw[]; onlyChanges: boolean; hostKey?: string; position?: string };

export async function loadHomes(source: ListingSource): Promise<Loaded> {
  const access = accessOf(source);
  if (source.kind === "reso") return { entries: await fetchReso(access), onlyChanges: false };
  const mapping = mappingOf(source.mapping);
  const format = source.format as Format;
  const { onlyChanges } = rulesOf(source.rules);
  const read = (file: FeedFile) => readFile(file, format, mapping);
  if (source.kind !== "sftp") {
    const found = read(source.kind === "upload" ? await storedUpload(source) : await fetchFile(access));
    return { entries: found.entries, onlyChanges: onlyChanges || found.onlyChanges };
  }
  const position = (source.rules as { position?: string }).position;
  const folder = await openSftp(access, onlyChanges, position);
  try {
    const found = folder.files.map(read);
    return {
      entries: found.flatMap((one) => one.entries),
      onlyChanges: onlyChanges || found.some((one) => one.onlyChanges),
      ...{ hostKey: folder.hostKey, position: folder.position },
    };
  } finally {
    await folder.close();
  }
}

/** Starts a run unless one is going on. */
async function claim(source: ListingSource, byName: string): Promise<string | null> {
  return workspaceTx(source.workspaceId, async (db) => {
    await db.$queryRaw`SELECT 1 FROM "ListingSource" WHERE "id" = ${source.id} FOR UPDATE`;
    const busy = { sourceId: source.id, status: "RUNNING" };
    if (await db.listingRun.count({ where: { ...busy, startedAt: { gt: new Date(Date.now() - STALE) } } })) return null;
    await db.listingRun.updateMany({ where: busy, data: { status: "FAILED", error: "failed", finishedAt: new Date() } });
    const run = await db.listingRun.create({ data: { workspaceId: source.workspaceId, sourceId: source.id, byName } });
    await db.listingSource.updateMany({
      where: { id: source.id },
      data: { lastRunAt: new Date(), nextRunAt: new Date(Date.now() + source.everyHours * HOUR) },
    });
    return run.id;
  });
}

export type RunCounts = Record<Outcome | "found" | "unnamed", number>;
type Job = { workspaceId: string; sourceId: string; force?: boolean; stored?: boolean; byName?: string };

/**
 * Reads a source and brings the properties in line with it. Nothing changes before the whole file was read and looks
 * plausible: a file that breaks off, is empty or lacks most homes stops the run.
 */
export async function runSource({ workspaceId, sourceId, force, stored, byName = "Schedule" }: Job): Promise<void> {
  const db = workspaceDb(workspaceId);
  const source = await db.listingSource.findFirst({ where: { id: sourceId, status: { in: ["DRAFT", "ACTIVE"] } } });
  if (!source || (await sendingPaused(workspaceId))) return;
  const runId = await claim(source, byName);
  if (!runId) return;
  try {
    const loaded = stored ? await storedEntries(source) : await loadHomes(source);
    const counts = await bringIn(source, loaded, runId, Boolean(force));
    const { hostKey, position } = loaded;
    await db.listingRun.updateMany({ where: { id: runId }, data: { status: "DONE", counts, finishedAt: new Date() } });
    await workspaceTx(workspaceId, async (tx) => {
      const { rules } = await tx.listingSource.findFirstOrThrow({ where: { id: sourceId }, select: { rules: true } });
      await tx.listingSource.updateMany({
        where: { id: sourceId },
        data: {
          ...(!stored && { error: null, failingSince: null, lastGoodAt: new Date() }),
          ...(hostKey && { hostKey }),
          ...(position && { rules: json({ ...(rules as object), position }) }),
        },
      });
    });
    if (source.status === "ACTIVE") await enqueue("listings.photos", { workspaceId, sourceId }, { attempts: 1 });
  } catch (error) {
    const known = error instanceof FeedError ? error : new FeedError("failed");
    if (!(error instanceof FeedError))
      console.error("[listings] run failed", sourceId, error instanceof Error ? error.message : "");
    const said = known.detail ? `${known.code}: ${known.detail}`.slice(0, 200) : known.code;
    await db.listingRun.updateMany({ where: { id: runId }, data: { status: "FAILED", error: said, finishedAt: new Date() } });
    await db.listingSource.updateMany({
      where: { id: sourceId },
      data: { error: said, failingSince: source.failingSince ?? new Date() },
    });
    if (source.status === "ACTIVE")
      await tellAdmins(workspaceId, "connection_failed", { type: "feed", id: sourceId, label: source.name }, 24 * 60);
  }
}

/** The entries as they were last read, to try another matching without asking the source again. */
async function storedEntries(source: ListingSource): Promise<Loaded> {
  const items = await workspaceDb(source.workspaceId).listingItem.findMany({
    where: { sourceId: source.id, status: { not: "GONE" }, raw: { not: NO_RAW } },
    select: { raw: true },
  });
  return { entries: items.map((item) => item.raw as Raw), onlyChanges: true };
}

async function bringIn(source: ListingSource, loaded: Loaded, runId: string, force: boolean): Promise<RunCounts> {
  const { workspaceId } = source;
  const db = workspaceDb(workspaceId);
  const { areaUnit, currency } = await db.workspace.findFirstOrThrow({ select: { areaUnit: true, currency: true } });
  const setting = { mapping: mappingOf(source.mapping), areaUnit, currency };
  if (loaded.entries.length > MOST_HOMES) throw new FeedError("too_large", String(loaded.entries.length));

  const homes = new Map<string, { home: Home; raw: Raw }>();
  const counts: RunCounts = { found: 0, unnamed: 0, added: 0, changed: 0, same: 0, held: 0, withdrawn: 0 };
  for (const raw of loaded.entries) {
    const home = readHome(source.format as Format, raw, setting);
    // Without a name of its own a home cannot be found again next time.
    if (!home.id) counts.unnamed += 1;
    else homes.set(home.id.slice(0, 200), { home, raw });
  }
  counts.found = homes.size;

  const items = new Map(
    (await db.listingItem.findMany({ where: { sourceId: source.id } })).map((item) => [item.externalId, item]),
  );
  const there = [...items.values()].filter((item) => item.status !== "GONE");
  const missing = loaded.onlyChanges ? [] : there.filter((item) => !homes.has(item.externalId));
  if (!homes.size && !loaded.onlyChanges) throw new FeedError(counts.unnamed ? "no_list" : "empty");
  if (!force && missing.length > 10 && missing.length * 2 > there.length)
    throw new FeedError("many_gone", `${missing.length} / ${there.length}`);

  const work = await workspaceTx(workspaceId, (tx) => workFor(tx, source));
  const same: string[] = [];
  const touched: string[] = [];
  const once = async (item: ListingItem | null, act: Parameters<typeof workspaceTx<Outcome>>[1]) => {
    try {
      counts[await workspaceTx(workspaceId, act, { timeout: 30_000 })] += 1;
    } catch (error) {
      console.warn("[listings] one home failed", source.id, item?.id ?? "", error instanceof Error ? error.message : "");
      counts.held += 1;
    }
  };
  for (const [externalId, { home, raw }] of homes) {
    const item = items.get(externalId) ?? null;
    if (home.gone) {
      if (item && item.status !== "GONE") await once(item, (tx) => withdraw(tx, work, item));
      if (item?.propertyId) touched.push(item.propertyId);
      continue;
    }
    const hash = digest(home);
    const settled = item?.status === "APPLIED" && (source.status === "DRAFT" || item.propertyId);
    if (item && item.hash === hash && settled) {
      same.push(item.id);
      continue;
    }
    await once(item, async (tx) => {
      const { outcome, propertyId } = await applyHome(tx, work, item, home, raw, hash, runId);
      if (propertyId && outcome !== "same" && outcome !== "held") touched.push(propertyId);
      return outcome;
    });
  }
  counts.same += same.length;
  for (let at = 0; at < same.length; at += 1000)
    await db.listingItem.updateMany({
      where: { id: { in: same.slice(at, at + 1000) } },
      data: { seenRunId: runId, seenAt: new Date() },
    });
  for (const item of missing) {
    await once(item, (tx) => withdraw(tx, work, item));
    if (item.propertyId) touched.push(item.propertyId);
  }
  await rematch({ workspaceId }, DEFINITIONS.properties, touched);
  return counts;
}

/** Every minute: sources that are due, and homes whose source has not been read for longer than it allows. */
export async function sweepSources(now = new Date()): Promise<void> {
  const db = systemDb();
  const due = await db.listingSource.findMany({
    where: { status: "ACTIVE", kind: { not: "upload" }, nextRunAt: { lte: now } },
    select: { id: true, workspaceId: true },
    take: 50,
  });
  for (const { id, workspaceId } of due)
    await enqueue(
      "listings.run",
      { workspaceId, sourceId: id },
      { jobId: `listings-${id}-${Math.floor(now.getTime() / 600_000)}`, attempts: 1 },
    );
  const failing = await db.listingSource.findMany({ where: { status: "ACTIVE", failingSince: { not: null } } });
  for (const source of failing) {
    const { refreshHours } = rulesOf(source.rules);
    const last = source.lastGoodAt ?? source.createdAt;
    if (!refreshHours || now.getTime() - last.getTime() < refreshHours * HOUR) continue;
    // They come back by themselves with the next good run.
    const items = await db.listingItem.findMany({
      where: { sourceId: source.id, status: { not: "GONE" }, property: { status: { in: ["ACTIVE", "UNDER_OFFER"] } } },
    });
    for (const item of items)
      await workspaceTx(source.workspaceId, async (tx) => withdraw(tx, await workFor(tx, source), item)).catch((error: unknown) =>
        console.warn("[listings] could not withdraw", item.id, error instanceof Error ? error.message : ""),
      );
  }
}

/** Nightly: the copies of what the sources sent are only kept to put a matching right. */
export async function forgetRaw(now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - KEEP_RAW).toISOString();
  await systemDb().$executeRaw`UPDATE "ListingItem" SET "raw" = NULL
    WHERE "raw" IS NOT NULL AND "status" <> 'HELD' AND COALESCE("extra"->>'rawAt', '') < ${before}`;
  await systemDb().listingRun.deleteMany({ where: { startedAt: { lt: new Date(now.getTime() - 90 * DAY) } } });
}
