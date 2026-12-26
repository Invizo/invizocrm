import { randomBytes } from "node:crypto";
import type { ListingItem, ListingSource } from "@prisma/client";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { putObject } from "@/lib/files/storage";
import { processFile, removeFiles } from "@/lib/files/upload";
import { digest, settle, workFor } from "@/lib/listings/apply";
import { fetchFile, fetchPhoto, openSftp } from "@/lib/listings/fetch";
import { extraOf, json } from "@/lib/listings/own";
import { rulesOf, type PhotoRef } from "@/lib/listings/shape";
import { accessOf, storedUpload } from "@/lib/listings/run";
import { sendingPaused } from "@/lib/operations/pause";
import { enqueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { rematch } from "@/lib/records/engine";

const BATCH = 30;
const MOST = 60;
const MOST_TRIES = 3;
const keyOf = (ref: PhotoRef) => [ref.url ?? ref.name, ref.version].filter(Boolean).join("#");

type Beside = (name: string) => Promise<Uint8Array | null>;

/** Where photos lie that a file only names: in its archive, or in its folder on the file server. */
async function openBeside(source: ListingSource): Promise<{ beside: Beside; close: () => Promise<void> }> {
  if (source.kind !== "sftp") {
    const file = source.kind === "upload" ? await storedUpload(source) : await fetchFile(accessOf(source));
    return { beside: async (name) => (await file.beside?.(name)) ?? null, close: async () => undefined };
  }
  const folder = await openSftp(accessOf(source), false);
  return { beside: folder.files[0]?.beside ?? folder.beside, close: folder.close };
}

/** Worker step after a run: fetches the photos of some homes, then asks for the next ones. */
export async function fetchPhotos({ workspaceId, sourceId }: { workspaceId: string; sourceId: string }): Promise<void> {
  const db = workspaceDb(workspaceId);
  const source = await db.listingSource.findFirst({ where: { id: sourceId, status: "ACTIVE" } });
  if (!source || (await sendingPaused(workspaceId))) return;
  const items = await db.listingItem.findMany({
    where: { sourceId, status: "APPLIED", photosHash: null, propertyId: { not: null }, NOT: { overrides: { has: "photos" } } },
    orderBy: { id: "asc" },
    take: BATCH,
  });
  if (!items.length) return;
  let place: Awaited<ReturnType<typeof openBeside>> | null = null;
  const beside: Beside = async (name) => {
    place ??= await openBeside(source);
    return place.beside(name);
  };
  let moved = 0;
  try {
    for (const item of items) if (await one(source, item, beside)) moved += 1;
  } finally {
    await (place as Awaited<ReturnType<typeof openBeside>> | null)?.close();
  }
  // With nothing done the source is out of reach: the next run tries again.
  if (moved) await enqueue("listings.photos", { workspaceId, sourceId }, { delay: 1000, attempts: 1 });
}

async function bring(source: ListingSource, propertyId: string, ref: PhotoRef, beside: Beside): Promise<string | null> {
  const bytes = ref.url ? await fetchPhoto(source, ref) : await beside(ref.name!);
  if (!bytes?.length) return null;
  const key = `incoming/${randomBytes(18).toString("base64url")}`;
  await putObject("PRIVATE", key, bytes, "application/octet-stream");
  const name = ((ref.name ?? new URL(ref.url!).pathname).split(/[\\/]/).pop() || "photo").slice(0, 200);
  const file = await workspaceDb(source.workspaceId).file.create({
    data: {
      ...{ workspaceId: source.workspaceId, visibility: "PUBLIC", key, name, size: bytes.length, status: "PROCESSING" },
      ...{ recordType: "property", recordId: propertyId },
    },
  });
  const done = await processFile(source.workspaceId, file.id);
  if (done?.status === "READY") return file.id;
  await removeFiles(source.workspaceId, [file.id]);
  return "";
}

async function one(source: ListingSource, item: ListingItem, beside: Beside): Promise<boolean> {
  const { workspaceId } = source;
  const extra = extraOf(item.extra);
  const propertyId = item.propertyId!;
  const refs = (extra.photos ?? []).slice(0, Math.min(MOST, rulesOf(source.rules).mostPhotos ?? MOST));
  const files: Record<string, string> = {};
  const fresh: string[] = [];
  let failed = 0;
  for (const ref of refs) {
    const key = keyOf(ref);
    // The same photo can be in the list twice.
    const known = files[key] ?? extra.files?.[key];
    const got = known ?? (await bring(source, propertyId, ref, beside).catch(() => null));
    if (got === null) failed += 1;
    else files[key] = got;
    if (known === undefined && got) fresh.push(got);
  }
  const tries = (extra.tries ?? 0) + 1;
  // Some photos did not come. What came is shown, and the rest is tried again with the next runs.
  const finished = !failed || tries >= MOST_TRIES;
  const dropped = await workspaceTx(workspaceId, async (db) => {
    const now = await db.listingItem.findFirst({ where: { id: item.id } });
    if (!now?.propertyId || now.hash !== item.hash || now.overrides.includes("photos")) return fresh;
    const old = Object.values(extra.files ?? {}).filter(Boolean);
    const wanted = refs.flatMap((ref) => (files[keyOf(ref)] ? [{ ref, fileId: files[keyOf(ref)] }] : []));
    const useful = wanted.some(({ ref }) => !ref.floorPlan);
    const gone = useful ? old.filter((id) => !wanted.some((photo) => photo.fileId === id)) : [];
    await db.propertyPhoto.deleteMany({ where: { propertyId, fileId: { in: gone } } });
    for (const [position, { ref, fileId }] of wanted.entries()) {
      const data = { position, description: ref.description?.slice(0, 300) || null, floorPlan: Boolean(ref.floorPlan) };
      await db.propertyPhoto.upsert({
        where: { fileId },
        create: { ...data, workspaceId, propertyId, fileId },
        update: data,
      });
    }
    const kept = useful ? files : { ...extra.files, ...files };
    const saved = await db.listingItem.update({
      where: { id: item.id },
      data: {
        extra: json({ ...extra, files: kept, tries }),
        photosHash: finished ? digest(extra.photos ?? []) : null,
      },
    });
    const missing = await settle(db, await workFor(db, source), saved);
    const others = (saved.problems as { code: string }[]).filter((problem) => problem.code !== "not_ready");
    await db.listingItem.update({ where: { id: item.id }, data: { problems: json([...others, ...missing]) } });
    return gone;
  });
  await removeFiles(workspaceId, dropped);
  await rematch({ workspaceId }, DEFINITIONS.properties, [propertyId]);
  return finished;
}
