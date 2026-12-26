import type { File } from "@prisma/client";
import { z } from "zod";
import { may, type RecordType } from "@/lib/access/permissions";
import { workspaceDb } from "@/lib/db";
import { offersWhere } from "@/lib/deals/offers";
import { finishUpload, removeFiles, startUpload, UploadRefused } from "@/lib/files/upload";
import { signDownload } from "@/lib/files/storage";
import { forbidden, invalid, notFound } from "@/lib/http/errors";
import { definitionFor, type RecordDefinition } from "@/lib/records/definitions";
import { factsOf, findReadable, type By, type Row } from "@/lib/records/engine";

export const fileInput = z.object({ name: z.string().min(1).max(300), size: z.number().int().positive() });

/** The size limit as an answer the form can show. */
export async function sendable<T>(start: Promise<T>): Promise<T> {
  try {
    return await start;
  } catch (error) {
    if (error instanceof UploadRefused) throw invalid("This file is larger than 50 MB.");
    throw error;
  }
}

export async function startRecordFile(by: By, definition: RecordDefinition, id: string, input: { name: string; size: number }) {
  const row = await findReadable(workspaceDb(by.workspaceId), by.access, definition, id);
  if (!may(by.access, definition.type, "edit", factsOf(row))) throw forbidden();
  const { file, uploadUrl } = await startUpload({
    workspaceId: by.workspaceId,
    userId: by.access.userId,
    visibility: "PRIVATE",
    recordType: definition.type,
    recordId: id,
    ...input,
  });
  return { id: file.id, uploadUrl };
}

/** A file is as visible as the record it belongs to. */
async function fileFor(by: By, id: string, action: "read" | "edit"): Promise<File> {
  const db = workspaceDb(by.workspaceId);
  const file = await db.file.findFirst({ where: { id } });
  if (file?.recordType === "offer") {
    // An offer has no page of its own: its deal says who sees it.
    const offer = await db.offer.findFirst({
      where: { AND: [{ id: file.recordId ?? "" }, offersWhere(by.access)] },
      include: { deal: true },
    });
    if (!offer) throw notFound("This file");
    if (action === "edit" && !may(by.access, "offer", "edit", factsOf(offer.deal as unknown as Row))) throw forbidden();
    return file;
  }
  const definition = file?.recordType ? definitionFor(file.recordType) : undefined;
  if (!file?.recordId || !definition) throw notFound("This file");
  let row = await findReadable(db, by.access, definition, file.recordId).catch(() => null);
  let type: RecordType = definition.type;
  if (!row && type === "lead") {
    // A converted lead's files belong to the contact it became.
    const lead = await db.lead.findFirst({ where: { id: file.recordId }, select: { contactId: true } });
    const contacts = definitionFor("contact")!;
    if (lead?.contactId) row = await findReadable(db, by.access, contacts, lead.contactId).catch(() => null);
    type = "contact";
  }
  if (!row) throw notFound("This file");
  if (!may(by.access, type, action === "read" ? "stream" : "edit", factsOf(row))) throw forbidden();
  return file;
}

export async function finishRecordFile(by: By, id: string): Promise<void> {
  const file = await fileFor(by, id, "edit");
  await finishUpload(by.workspaceId, file.id);
}

export async function openRecordFile(by: By, id: string): Promise<string> {
  const file = await fileFor(by, id, "read");
  if (file.status !== "READY" || !file.mime) throw notFound("This file");
  return signDownload(file.key, file.name, file.mime, file.mime.startsWith("image/") || file.mime === "application/pdf");
}

export async function removeRecordFile(by: By, id: string): Promise<void> {
  const file = await fileFor(by, id, "edit");
  await removeFiles(by.workspaceId, [file.id]);
}
