import { createHash } from "node:crypto";
import { Prisma, type ListingItem, type ListingSource, type Property } from "@prisma/client";
import { mergeRoles } from "@/lib/access/permissions";
import type { Tx } from "@/lib/db";
import type { Actor } from "@/lib/history/record";
import { extraOf, json, type ItemExtra } from "@/lib/listings/own";
import type { Home, Problem, Raw } from "@/lib/listings/shape";
import { countPhotos, isLive, missingFor } from "@/lib/properties/rules";
import { DEFINITIONS } from "@/lib/records/definitions";
import { change, create, type By, type Row } from "@/lib/records/engine";
import { checkRecord } from "@/lib/records/values";

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("base64url");

const definition = DEFINITIONS.properties;
/** A public home keeps these when its source suddenly leaves them out. */
const NEEDED = ["name", "type", "purpose", "price", "description"];

export type Work = {
  source: ListingSource;
  by: By;
  /** Who gets new homes, checked at the start of the run. */
  assignedToId: string | null;
  teamIds: string[];
};
export type Outcome = "added" | "changed" | "same" | "held" | "withdrawn";

export const feedActor = (source: Pick<ListingSource, "id" | "name">): Actor => ({
  ...{ kind: "SYSTEM", id: null, name: source.name, feed: source.id },
});

/** Sources are set up by admins and reach every property of the workspace. */
export async function workFor(db: Tx, source: ListingSource): Promise<Work> {
  const [workspace, member, teams] = await Promise.all([
    db.workspace.findFirstOrThrow({ select: { country: true, currency: true } }),
    source.assignedToId ? db.membership.findFirst({ where: { userId: source.assignedToId, deactivatedAt: null } }) : null,
    db.team.findMany({ where: { id: { in: source.teamIds } }, select: { id: true } }),
  ]);
  return {
    source,
    by: {
      ...{ workspaceId: source.workspaceId, actor: feedActor(source), defaultTeamId: null, workspace },
      access: { userId: "", admin: true, rights: mergeRoles([]), teamIds: [], teamUserIds: [], removeCreated: false },
    },
    assignedToId: member?.userId ?? null,
    teamIds: teams.map((team) => team.id),
  };
}

const load = (db: Tx, id: string) => db.property.findFirstOrThrow({ where: { id } });
const write = (db: Tx, by: By, property: Property, values: Record<string, unknown>) =>
  change(db, by, definition, property as unknown as Row, values, {});

/** Puts a home on the market once everything a public page needs is there. Says what is missing otherwise. */
export async function settle(db: Tx, { source, by }: Work, item: ListingItem): Promise<Problem[]> {
  const wanted = (item.values as Record<string, unknown>).status;
  if (!item.propertyId || item.status === "HELD" || item.overrides.includes("status") || !isLive(wanted)) return [];
  const property = await load(db, item.propertyId);
  if (property.status === wanted) return [];
  // A home nobody has published yet stays a draft, unless the source may publish by itself.
  if (!isLive(property.status) && !property.publishedAt && !source.publish) return [];
  const missing = isLive(property.status) ? [] : missingFor(property, await countPhotos(db, property.id));
  if (missing.length) return missing.map((field) => ({ field, code: "not_ready" }));
  await write(db, by, property, { status: wanted });
  return [];
}

/** The source no longer has the home. It leaves the market here and keeps its page, photos and history. */
export async function withdraw(db: Tx, { by }: Pick<Work, "by">, item: ListingItem): Promise<Outcome> {
  await db.listingItem.update({ where: { id: item.id }, data: { status: "GONE" } });
  if (!item.propertyId) return "same";
  const property = await load(db, item.propertyId);
  if (!isLive(property.status) && property.status !== "DRAFT") return "same";
  await write(db, by, property, { status: "WITHDRAWN" });
  return "withdrawn";
}

/** One home of the source. Called in a transaction of its own, so a bad one does not take others with it. */
export async function applyHome(
  db: Tx,
  work: Work,
  before: ListingItem | null,
  home: Home,
  raw: Raw,
  hash: string,
  runId: string,
): Promise<{ outcome: Outcome; propertyId: string | null }> {
  const { source, by } = work;
  const { values, errors } = checkRecord(definition, home.values, by.workspace.country, true);
  const problems = [...home.problems];
  // Without these there is no home to speak of; anything else that does not fit is left out and named.
  const notes: Problem[] = [];
  for (const field of Object.keys(errors))
    (["name", "type", "purpose", "status"].includes(field) ? problems : notes).push({
      ...{ field, code: "invalid", value: String(home.values[field as keyof Home["values"]] ?? "").slice(0, 80) },
    });
  const old = extraOf(before?.extra);
  const extra: ItemExtra = {
    ...{ ...old, office: home.office, updatedAt: home.updatedAt, photos: home.photos, rawAt: new Date().toISOString() },
    knownId: undefined,
  };
  let propertyId = before?.propertyId ?? null;
  const property = propertyId ? await load(db, propertyId) : null;

  if (!property && old.made) problems.push({ field: "", code: "removed" });
  const known =
    !property && !old.made && values.listingNumber
      ? await db.property.findFirst({
          where: { listingNumber: String(values.listingNumber), listing: null },
          select: { id: true },
        })
      : null;
  if (known) {
    problems.push({ field: "listingNumber", code: "known_number", value: String(values.listingNumber) });
    extra.knownId = known.id;
  }

  const draft = source.status === "DRAFT";
  const held = problems.length > 0;
  let outcome: Outcome = held ? "held" : "same";
  if (!held && !draft) {
    if (!property) {
      const { status, ...rest } = values;
      const first = isLive(status) || !status ? "DRAFT" : status;
      const input = { ...rest, status: first, assignedToId: work.assignedToId, teamIds: work.teamIds };
      propertyId = (await create(db, by, definition, input)).id;
      extra.made = true;
      outcome = "added";
    } else {
      const was = before!.values as Record<string, unknown>;
      const next: Record<string, unknown> = {};
      for (const field of new Set([...Object.keys(was), ...Object.keys(values)])) {
        if (field === "status" || before!.overrides.includes(field)) continue;
        const value = values[field] ?? null;
        if (value === null && isLive(property.status) && NEEDED.includes(field)) continue;
        // These columns always hold something.
        if (value === null && ["purpose", "currency", "hideAddress", "features"].includes(field)) continue;
        next[field] = value;
      }
      if (values.status && !isLive(values.status) && !before!.overrides.includes("status")) next.status = values.status;
      if (await write(db, by, property, next)) outcome = "changed";
    }
  }
  const photosHash = digest(home.photos);
  const data = {
    ...{ hash, seenRunId: runId, seenAt: new Date(), propertyId, raw: json(raw), values: json(values) },
    status: held ? ("HELD" as const) : ("APPLIED" as const),
    problems: json(held ? problems : notes),
    // Null means that the photos still have to be fetched.
    photosHash: before?.photosHash === photosHash ? photosHash : null,
  };
  if (data.photosHash === null) extra.tries = 0;
  const item = before
    ? await db.listingItem.update({ where: { id: before.id }, data: { ...data, extra: json(extra) } })
    : await db.listingItem.create({
        data: { ...data, extra: json(extra), workspaceId: source.workspaceId, sourceId: source.id, externalId: home.id },
      });
  if (!held && !draft) {
    const missing = await settle(db, work, item);
    if (missing.length) await db.listingItem.update({ where: { id: item.id }, data: { problems: json([...notes, ...missing]) } });
  }
  return { outcome, propertyId };
}

export const NO_RAW = Prisma.DbNull;
