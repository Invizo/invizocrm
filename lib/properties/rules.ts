import { randomBytes } from "node:crypto";
import type { Property } from "@prisma/client";
import type { Tx } from "@/lib/db";
import { photoUrls } from "@/lib/files/upload";
import type { Actor } from "@/lib/history/record";
import { conflict } from "@/lib/http/errors";
import { portalsLater } from "@/lib/portals/queue";
import { enqueue } from "@/lib/queue/jobs";

/** What the chatbot and the voice agent may offer, and what has a public page. */
export const LIVE = ["ACTIVE", "UNDER_OFFER"] as const;
export const isLive = (status: unknown): boolean => (LIVE as readonly unknown[]).includes(status);

export const PUBLISH_ITEMS = ["address", "type", "purpose", "price", "agent", "description", "photo"] as const;
export type PublishItem = (typeof PUBLISH_ITEMS)[number];

type Facts = Pick<Property, "name" | "type" | "purpose" | "price" | "assignedToId" | "description">;

export function missingFor(property: Facts, photos: number): PublishItem[] {
  const there: Record<PublishItem, unknown> = {
    address: property.name,
    type: property.type,
    purpose: property.purpose,
    price: property.price,
    agent: property.assignedToId,
    description: property.description,
    photo: photos,
  };
  return PUBLISH_ITEMS.filter((item) => !there[item]);
}

/** Photos that passed the check. Floor plans alone do not show a home. */
export const countPhotos = (db: Tx, propertyId: string) =>
  db.propertyPhoto.count({ where: { propertyId, floorPlan: false, file: { status: "READY" } } });

/** Refuses a status that shows the property to visitors while something they need is missing. */
export async function checkPublish(db: Tx, before: Property, next: Property): Promise<Partial<Property>> {
  if (!isLive(next.status)) return {};
  // An example is there to look at. It never gets a public page, and so the chatbot never offers it.
  if (await db.exampleRecord.count({ where: { recordType: "property", recordId: next.id } })) return {};
  const photos = await countPhotos(db, next.id);
  const missing = missingFor(next, photos);
  // Something that was missing before does not block other corrections.
  const already = isLive(before.status) ? missingFor(before, photos) : [];
  const added = missing.filter((item) => !already.includes(item));
  if (added.length) throw conflict("not_ready", `Add this first: ${added.join(", ")}.`, { missing: added });
  if (before.publicSlug) return before.publishedAt ? {} : { publishedAt: new Date() };
  // The street is left out: it may be hidden now or later, and the address of the page stays.
  const words = [next.type, next.city]
    .filter(Boolean)
    .join(" ")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return {
    publicSlug: [words || "home", randomBytes(5).toString("hex")].join("-"),
    publishedAt: before.publishedAt ?? new Date(),
  };
}

const text = (value: unknown) => (value === null || value === undefined ? null : String(value));

/** Keeps status and price over time. */
export async function keepLog(
  db: Tx,
  workspaceId: string,
  by: Actor,
  before: Pick<Property, "status" | "price"> | null,
  after: Pick<Property, "id" | "status" | "price">,
): Promise<void> {
  const rows = (["status", "price"] as const)
    .map((kind) => ({ kind, from: text(before?.[kind]), to: text(after[kind]) }))
    .filter((row) => row.from !== row.to);
  if (rows.length)
    await db.propertyChange.createMany({
      data: rows.map((row) => ({ ...row, workspaceId, propertyId: after.id, byName: by.name })),
    });
}

/** Compares in the background, after what changed is saved. */
export async function matchLater(workspaceId: string, subject: { propertyId: string } | { requestId: string }): Promise<void> {
  await enqueue("match.run", { workspaceId, ...subject });
  if ("propertyId" in subject) await portalsLater(workspaceId);
}

/** Small cover photo of each property that has one. */
export async function coversOf(db: Tx, propertyIds: readonly string[]): Promise<Map<string, string>> {
  if (!propertyIds.length) return new Map();
  const photos = await db.propertyPhoto.findMany({
    where: { propertyId: { in: [...propertyIds] }, file: { status: "READY" } },
    orderBy: [{ floorPlan: "asc" }, { position: "asc" }],
    include: { file: true },
  });
  const covers = new Map<string, string>();
  for (const { propertyId, file } of photos) {
    const url = photoUrls(file)?.medium.url;
    if (url && !covers.has(propertyId)) covers.set(propertyId, url);
  }
  return covers;
}
