import { randomBytes } from "node:crypto";
import type { File, FileVisibility } from "@prisma/client";
import { systemDb, workspaceDb } from "@/lib/db";
import { checkContent, cleanFileName, MAX_DOCUMENT_BYTES, MAX_PHOTO_BYTES, type FileProblem } from "@/lib/files/kinds";
import { makePhotoVersions, PHOTO_SIZES, stripMetadata, type StoredSize } from "@/lib/files/photos";
import { deleteObjects, getObject, objectSize, publicUrl, putObject, signUpload } from "@/lib/files/storage";
import { enqueue } from "@/lib/queue/jobs";

/**
 * An upload has three steps: the browser asks for an address (`startUpload`), sends the bytes straight to storage,
 * and reports back (`finishUpload`). The worker then reads the content, refuses what is not allowed and writes the
 * checked file (`processFile`). Nothing is shown to anyone before that.
 */

export type UploadRequest = {
  workspaceId: string;
  userId: string | null;
  visibility: FileVisibility;
  name: string;
  size: number;
  recordType?: string;
  recordId?: string;
};

export class UploadRefused extends Error {
  constructor(readonly problem: FileProblem) {
    super(problem);
    this.name = "UploadRefused";
  }
}

const random = () => randomBytes(18).toString("base64url");
export const uploadLimit = (visibility: FileVisibility) => (visibility === "PUBLIC" ? MAX_PHOTO_BYTES : MAX_DOCUMENT_BYTES);

export async function startUpload(request: UploadRequest): Promise<{ file: File; uploadUrl: string }> {
  if (!Number.isInteger(request.size) || request.size <= 0) throw new UploadRefused("unreadable");
  if (request.size > uploadLimit(request.visibility)) throw new UploadRefused("too_large");
  const key = `incoming/${random()}`;
  const file = await workspaceDb(request.workspaceId).file.create({
    data: {
      workspaceId: request.workspaceId,
      visibility: request.visibility,
      key,
      name: cleanFileName(request.name),
      size: request.size,
      recordType: request.recordType,
      recordId: request.recordId,
      uploadedById: request.userId,
    },
  });
  return { file, uploadUrl: await signUpload(key, request.size) };
}

export async function finishUpload(workspaceId: string, fileId: string): Promise<File | null> {
  const db = workspaceDb(workspaceId);
  const file = await db.file.findFirst({ where: { id: fileId } });
  if (!file || file.status !== "UPLOADING") return file;
  const size = await objectSize("PRIVATE", file.key);
  if (size === null) throw new UploadRefused("missing");
  if (size > uploadLimit(file.visibility)) {
    await deleteObjects("PRIVATE", [file.key]);
    return db.file.update({ where: { id: file.id }, data: { status: "REJECTED", problem: "too_large", size } });
  }
  const updated = await db.file.update({ where: { id: file.id }, data: { status: "PROCESSING", size } });
  await enqueue("file.process", { workspaceId, fileId }, { jobId: `file-${fileId}` });
  return updated;
}

/** Worker step. Safe to run again: a file that is already done is left alone. */
export async function processFile(workspaceId: string, fileId: string): Promise<File | null> {
  const db = workspaceDb(workspaceId);
  const file = await db.file.findFirst({ where: { id: fileId } });
  if (!file || file.status !== "PROCESSING") return file;
  const refuse = async (problem: FileProblem) => {
    await deleteObjects("PRIVATE", [file.key]);
    return db.file.update({ where: { id: file.id }, data: { status: "REJECTED", problem } });
  };

  const bytes = await getObject("PRIVATE", file.key);
  if (!bytes) return refuse("missing");
  const check = checkContent(file.visibility === "PUBLIC" ? "photo" : "document", bytes);
  if (!check.ok) return refuse(check.problem);

  if (file.visibility === "PRIVATE") {
    const key = `files/${random()}`;
    let clean: Uint8Array;
    try {
      clean = check.mime.startsWith("image/") ? await stripMetadata(bytes) : bytes;
    } catch {
      return refuse("unreadable");
    }
    await putObject("PRIVATE", key, clean, check.mime);
    await deleteObjects("PRIVATE", [file.key]);
    return db.file.update({ where: { id: file.id }, data: { status: "READY", key, mime: check.mime, size: clean.length } });
  }

  let versions;
  try {
    versions = await makePhotoVersions(bytes);
  } catch {
    return refuse("unreadable");
  }
  const folder = `photos/${random()}`;
  const sizes: Record<string, StoredSize> = {};
  for (const version of versions) {
    const key = `${folder}/${version.name}.webp`;
    await putObject("PUBLIC", key, version.bytes, "image/webp");
    sizes[version.name] = { key, width: version.width, height: version.height };
  }
  await deleteObjects("PRIVATE", [file.key]);
  const large = sizes.large;
  return db.file.update({
    where: { id: file.id },
    data: { status: "READY", key: large.key, mime: "image/webp", width: large.width, height: large.height, sizes },
  });
}

/** Removes files with their stored objects. */
export async function removeFiles(workspaceId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = workspaceDb(workspaceId);
  const files = await db.file.findMany({ where: { id: { in: ids } } });
  await db.file.deleteMany({ where: { id: { in: files.map((file) => file.id) } } });
  await deleteStored(files);
}

/** Photos that all demo workspaces show together. They are stored once and stay when one workspace goes. */
export const SHARED_PHOTOS = "demo/";

export async function deleteStored(files: Pick<File, "key" | "visibility" | "sizes" | "status">[]): Promise<void> {
  const publicKeys: string[] = [];
  const privateKeys: string[] = [];
  for (const file of files) {
    if (file.key.startsWith(SHARED_PHOTOS)) continue;
    if (file.visibility === "PUBLIC" && file.status === "READY") {
      publicKeys.push(...Object.values(file.sizes as Record<string, StoredSize>).map((size) => size.key));
    } else {
      privateKeys.push(file.key);
    }
  }
  if (publicKeys.length > 0) await deleteObjects("PUBLIC", publicKeys);
  if (privateKeys.length > 0) await deleteObjects("PRIVATE", privateKeys);
}

/** Daily: uploads that were started and never finished. */
export async function cleanAbandonedUploads(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - 24 * 3_600_000);
  const files = await systemDb().file.findMany({ where: { status: "UPLOADING", createdAt: { lt: before } }, take: 1_000 });
  if (files.length === 0) return 0;
  await deleteStored(files);
  await systemDb().file.deleteMany({ where: { id: { in: files.map((file) => file.id) } } });
  return files.length;
}

export type PhotoUrls = Record<keyof typeof PHOTO_SIZES, { url: string; width: number; height: number }>;

/** Public addresses of a finished photo, or null while it is being checked. */
export function photoUrls(file: Pick<File, "status" | "visibility" | "sizes">): PhotoUrls | null {
  if (file.status !== "READY" || file.visibility !== "PUBLIC") return null;
  const sizes = file.sizes as Record<string, StoredSize>;
  return Object.fromEntries(
    Object.entries(sizes).map(([name, size]) => [name, { url: publicUrl(size.key), width: size.width, height: size.height }]),
  ) as PhotoUrls;
}
