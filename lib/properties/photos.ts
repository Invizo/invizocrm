import { portalsLater } from "@/lib/portals/queue";
import type { FileProblem } from "@/lib/files/kinds";
import { z } from "zod";
import { may } from "@/lib/access/permissions";
import { workspaceTx, type Tx } from "@/lib/db";
import { photoUrls, removeFiles, startUpload, type PhotoUrls } from "@/lib/files/upload";
import { conflict, forbidden, invalid, notFound } from "@/lib/http/errors";
import { keepOwnPhotos } from "@/lib/listings/own";
import { countPhotos, isLive } from "@/lib/properties/rules";
import { DEFINITIONS } from "@/lib/records/definitions";
import { factsOf, findReadable, type By } from "@/lib/records/engine";

const MOST_PHOTOS = 60;

export type PhotoView = {
  id: string;
  fileId: string;
  name: string;
  status: "UPLOADING" | "PROCESSING" | "READY" | "REJECTED";
  problem: FileProblem | null;
  description: string | null;
  floorPlan: boolean;
  urls: PhotoUrls | null;
};

async function propertyFor(db: Tx, by: By, id: string, action: "read" | "edit") {
  const row = await findReadable(db, by.access, DEFINITIONS.properties, id);
  if (action === "edit" && !may(by.access, "property", "edit", factsOf(row))) throw forbidden();
  return row;
}

export async function listPhotos(by: By, propertyId: string): Promise<PhotoView[]> {
  return workspaceTx(by.workspaceId, async (db) => {
    await propertyFor(db, by, propertyId, "read");
    const photos = await db.propertyPhoto.findMany({
      where: { propertyId },
      include: { file: true },
      orderBy: [{ position: "asc" }, { id: "asc" }],
    });
    return photos.map(({ id, fileId, description, floorPlan, file }) => ({
      id,
      fileId,
      name: file.name,
      status: file.status,
      problem: file.problem as FileProblem | null,
      description,
      floorPlan,
      urls: photoUrls(file),
    }));
  });
}

/** Address for one upload. Each photo is on its own, so one that fails does not stop the others. */
export async function startPhoto(by: By, propertyId: string, input: { name: string; size: number }) {
  await workspaceTx(by.workspaceId, async (db) => {
    await propertyFor(db, by, propertyId, "edit");
    if ((await db.propertyPhoto.count({ where: { propertyId } })) >= MOST_PHOTOS)
      throw invalid(`A property holds up to ${MOST_PHOTOS} photos.`);
  });
  const { file, uploadUrl } = await startUpload({
    workspaceId: by.workspaceId,
    userId: by.access.userId,
    visibility: "PUBLIC",
    recordType: "property",
    recordId: propertyId,
    ...input,
  });
  const id = await workspaceTx(by.workspaceId, async (db) => {
    // Uploads of one property start at the same time, so the next place is taken under a lock.
    await db.$queryRaw`SELECT 1 FROM "Property" WHERE "id" = ${propertyId} FOR UPDATE`;
    const last = await db.propertyPhoto.aggregate({ where: { propertyId }, _max: { position: true } });
    const position = (last._max.position ?? -1) + 1;
    const photo = await db.propertyPhoto.create({
      data: { workspaceId: by.workspaceId, propertyId, fileId: file.id, position },
    });
    await keepOwnPhotos(db, propertyId);
    return photo.id;
  });
  return { id, fileId: file.id, uploadUrl };
}

export const photoOrder = z.object({ ids: z.array(z.string().max(40)).min(1).max(MOST_PHOTOS) });

/** The first photo is the cover. Photos added meanwhile keep their place at the end. */
export async function orderPhotos(by: By, propertyId: string, ids: string[]): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    await propertyFor(db, by, propertyId, "edit");
    const photos = await db.propertyPhoto.findMany({ where: { propertyId }, orderBy: [{ position: "asc" }, { id: "asc" }] });
    const known = photos.map((photo) => photo.id);
    const order = [...new Set(ids)].filter((id) => known.includes(id));
    for (const [position, id] of [...order, ...known.filter((id) => !order.includes(id))].entries())
      await db.propertyPhoto.update({ where: { id }, data: { position } });
    await keepOwnPhotos(db, propertyId);
  });
  await portalsLater(by.workspaceId);
}

export const photoChange = z.object({
  description: z.string().trim().max(300).nullable().optional(),
  floorPlan: z.boolean().optional(),
});

async function photoFor(db: Tx, by: By, id: string) {
  const photo = await db.propertyPhoto.findFirst({ where: { id } });
  if (!photo) throw notFound("This photo");
  return { photo, property: await propertyFor(db, by, photo.propertyId, "edit") };
}

/** A property that visitors see keeps at least one photo. */
async function assertPhotoLeft(db: Tx, propertyId: string, status: unknown): Promise<void> {
  if (isLive(status) && !(await countPhotos(db, propertyId)))
    throw conflict("last_photo", "A published property needs a photo. Add another one first.");
}

export async function changePhoto(by: By, id: string, input: z.infer<typeof photoChange>): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const { photo, property } = await photoFor(db, by, id);
    await db.propertyPhoto.update({
      where: { id },
      data: { floorPlan: input.floorPlan, ...(input.description !== undefined && { description: input.description || null }) },
    });
    await keepOwnPhotos(db, photo.propertyId);
    if (input.floorPlan) await assertPhotoLeft(db, photo.propertyId, property.status);
  });
  await portalsLater(by.workspaceId);
}

export async function removePhoto(by: By, id: string): Promise<void> {
  const fileId = await workspaceTx(by.workspaceId, async (db) => {
    const { photo, property } = await photoFor(db, by, id);
    await db.propertyPhoto.delete({ where: { id } });
    await assertPhotoLeft(db, photo.propertyId, property.status);
    await keepOwnPhotos(db, photo.propertyId);
    return photo.fileId;
  });
  await removeFiles(by.workspaceId, [fileId]);
  await portalsLater(by.workspaceId);
}
