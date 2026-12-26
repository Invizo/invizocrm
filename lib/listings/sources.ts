import type { ListingSource } from "@prisma/client";
import { z } from "zod";
import type { CrmContext } from "@/lib/access/context";
import { may } from "@/lib/access/permissions";
import { requireSettings } from "@/lib/access/require";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { deleteObjects, putObject } from "@/lib/files/storage";
import { recordChange } from "@/lib/history/record";
import { conflict, forbidden, invalid, notFound } from "@/lib/http/errors";
import { feedActor, NO_RAW, withdraw, workFor } from "@/lib/listings/apply";
import { fetchFile, fetchReso, openSftp } from "@/lib/listings/fetch";
import { extraOf, json, originOf, sameValue, type FieldOrigin } from "@/lib/listings/own";
import { guessFields, layoutOf, MOST_FEED_BYTES, type Layout } from "@/lib/listings/read";
import { accessOf, secretPurpose, storedUpload, uploadKey, type RunCounts } from "@/lib/listings/run";
import {
  CHOICE_FIELDS,
  FEED_FIELDS,
  FeedError,
  FORMATS,
  KINDS,
  mappingOf,
  rulesInput,
  rulesOf,
  type Mapping,
  type Problem,
  type SourceRules,
} from "@/lib/listings/shape";
import { enqueue } from "@/lib/queue/jobs";
import { DEFINITIONS } from "@/lib/records/definitions";
import { change, checked, factsOf, findReadable, type By, type Row } from "@/lib/records/engine";
import { encrypt, readSecret, secretHint } from "@/lib/security/encrypt";

type Who = Pick<CrmContext, "workspaceId" | "access" | "actor">;

const address = z.string().trim().max(1000);
export const sourceInput = z
  .object({
    name: z.string().trim().min(1, "Give the source a name.").max(80),
    kind: z.enum(KINDS),
    format: z.enum(FORMATS),
    address: address.default(""),
    userName: z.string().trim().max(200).default(""),
    /** Empty keeps the stored one. */
    secret: z.string().max(10_000).default(""),
    everyHours: z.number().int().min(1).max(168).default(24),
    assignedToId: z.string().max(40).nullable().default(null),
    teamIds: z.array(z.string().max(40)).max(50).default([]),
    publish: z.boolean().default(false),
    rules: rulesInput,
  })
  .superRefine((value, check) => {
    const fail = (path: string, message: string) => check.addIssue({ code: "custom", path: [path], message });
    if ((value.kind === "reso") !== (value.format === "reso")) fail("format", "Choose the format of the file.");
    if (value.kind === "upload") return;
    let url: URL;
    try {
      url = new URL(value.address);
    } catch {
      return fail("address", "Enter the whole address.");
    }
    const wanted = value.kind === "sftp" ? ["sftp:"] : ["https:", "http:"];
    if (!wanted.includes(url.protocol))
      fail("address", value.kind === "sftp" ? "The address starts with sftp://." : "The address starts with https://.");
    if (url.username || url.password) fail("address", "Enter the user name and password in their own fields.");
    if (value.kind === "sftp" && !value.userName) fail("userName", "Enter the user name.");
  });

export type ItemView = {
  id: string;
  externalId: string;
  label: string;
  propertyId: string | null;
  problems: Problem[];
  /** A property that is here already and has the same listing number. */
  knownId: string | null;
};
export type RunView = {
  id: string;
  byName: string;
  status: string;
  counts: Partial<RunCounts>;
  error: string | null;
  at: string;
};
export type SourceRow = {
  id: string;
  name: string;
  kind: (typeof KINDS)[number];
  format: (typeof FORMATS)[number];
  status: ListingSource["status"];
  homes: number;
  held: number;
  lastGoodAt: string | null;
  nextRunAt: string | null;
  error: string | null;
};
export type SourceView = SourceRow & {
  address: string;
  userName: string;
  secretHint: string | null;
  hostKey: string | null;
  everyHours: number;
  assignedToId: string | null;
  teamIds: string[];
  publish: boolean;
  rules: SourceRules;
  mapping: Mapping;
  running: boolean;
  runs: RunView[];
  /** Homes that wait, and at most ten that are ready, to look at before the first import. */
  waiting: ItemView[];
  ready: (ItemView & { facts: Record<string, string> })[];
  /** Words nobody has matched yet, with the number of homes that use them. */
  unknown: { field: string; value: string; homes: number }[];
};

const rowOf = (source: ListingSource, homes: number, held: number): SourceRow => ({
  ...{ id: source.id, name: source.name, kind: source.kind as "url", format: source.format as "custom", status: source.status },
  ...{ homes, held, error: source.error },
  lastGoodAt: source.lastGoodAt?.toISOString() ?? null,
  nextRunAt: source.status === "ACTIVE" && source.kind !== "upload" ? (source.nextRunAt?.toISOString() ?? null) : null,
});

export async function listSources(by: Who): Promise<SourceRow[]> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const [sources, counts] = await Promise.all([
    db.listingSource.findMany({ orderBy: [{ endedAt: { sort: "asc", nulls: "first" } }, { name: "asc" }] }),
    db.listingItem.groupBy({ by: ["sourceId", "status"], _count: true }),
  ]);
  const count = (id: string, status: string) =>
    counts.find((entry) => entry.sourceId === id && entry.status === status)?._count ?? 0;
  return sources.map((source) => rowOf(source, count(source.id, "APPLIED"), count(source.id, "HELD")));
}

async function sourceFor(by: Who, id: string): Promise<ListingSource> {
  requireSettings(by, "workspace");
  const source = await workspaceDb(by.workspaceId).listingSource.findFirst({ where: { id } });
  if (!source) throw notFound("This source");
  return source;
}
const openSource = async (by: Who, id: string) => {
  const source = await sourceFor(by, id);
  if (source.status === "ENDED") throw conflict("ended", "This source has ended.");
  return source;
};

export async function readSource(by: Who, id: string): Promise<SourceView> {
  const source = await sourceFor(by, id);
  const db = workspaceDb(by.workspaceId);
  const [homes, held, runs, waiting, ready] = await Promise.all([
    db.listingItem.count({ where: { sourceId: id, status: "APPLIED" } }),
    db.listingItem.findMany({ where: { sourceId: id, status: "HELD" }, select: { problems: true } }),
    db.listingRun.findMany({ where: { sourceId: id }, orderBy: { startedAt: "desc" }, take: 10 }),
    db.listingItem.findMany({
      where: { sourceId: id, OR: [{ status: "HELD" }, { status: "APPLIED", problems: { not: [] } }] },
      orderBy: [{ status: "desc" }, { externalId: "asc" }],
      take: 100,
    }),
    db.listingItem.findMany({ where: { sourceId: id, status: "APPLIED" }, orderBy: { externalId: "asc" }, take: 10 }),
  ]);
  const unknown = new Map<string, { field: string; value: string; homes: number }>();
  for (const { problems } of held)
    for (const problem of problems as Problem[]) {
      if (problem.code !== "unknown_value" || !problem.value) continue;
      const key = `${problem.field}:${problem.value}`;
      const entry = unknown.get(key) ?? { field: problem.field, value: problem.value, homes: 0 };
      unknown.set(key, { ...entry, homes: entry.homes + 1 });
    }
  const secret = readSecret(source.secret, secretPurpose(id));
  const viewOf = (item: (typeof waiting)[number]): ItemView => {
    const values = item.values as Record<string, unknown>;
    return {
      ...{ id: item.id, externalId: item.externalId, propertyId: item.propertyId },
      label: [values.name, values.city].filter(Boolean).join(", ") || item.externalId,
      problems: item.problems as Problem[],
      knownId: extraOf(item.extra).knownId ?? null,
    };
  };
  return {
    ...rowOf(source, homes, held.length),
    ...{ address: source.address ?? "", userName: source.userName ?? "", hostKey: source.hostKey },
    secretHint: secret && secretHint(secret),
    ...{ everyHours: source.everyHours, assignedToId: source.assignedToId, teamIds: source.teamIds, publish: source.publish },
    ...{ rules: rulesOf(source.rules), mapping: mappingOf(source.mapping) },
    running: runs[0]?.status === "RUNNING",
    runs: runs.map((run) => ({
      ...{ id: run.id, byName: run.byName, status: run.status, counts: run.counts as Partial<RunCounts>, error: run.error },
      at: run.startedAt.toISOString(),
    })),
    waiting: waiting.map(viewOf),
    ready: ready.map((item) => {
      const { photos } = extraOf(item.extra);
      const facts: Record<string, unknown> = { ...(item.values as Record<string, unknown>), photos: photos?.length ?? 0 };
      const said = Object.entries(facts).filter(([, value]) => value !== null && value !== "" && value !== false);
      return {
        ...viewOf(item),
        facts: Object.fromEntries(said.map(([field, value]) => [field, [value].flat().join(", ").slice(0, 300)])),
      };
    }),
    unknown: [...unknown.values()].sort((a, b) => b.homes - a.homes).slice(0, 100),
  };
}

const note = (by: Who, source: { id: string; name: string }, action: "created" | "settings" | "removed", changes = {}) =>
  workspaceTx(by.workspaceId, (db) =>
    recordChange(db, by.workspaceId, by.actor, action, { type: "feed", id: source.id, label: source.name }, changes),
  );

const run = (by: Who, sourceId: string, more: { force?: boolean; stored?: boolean } = {}) =>
  enqueue("listings.run", { workspaceId: by.workspaceId, sourceId, byName: by.actor.name, ...more }, { attempts: 1 });

export async function saveSource(by: Who, id: string | null, input: z.infer<typeof sourceInput>): Promise<{ id: string }> {
  const before = id ? await openSource(by, id) : null;
  if (!id) requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  if (input.assignedToId && !(await db.membership.count({ where: { userId: input.assignedToId, deactivatedAt: null } })))
    throw notFound("This person");
  if ((await db.team.count({ where: { id: { in: input.teamIds } } })) !== new Set(input.teamIds).size)
    throw notFound("One of these teams");
  const { secret, rules, address, userName, ...rest } = input;
  const hostOf = (value: string | null | undefined) => (value ? new URL(value).host : "");
  // A password typed for one server must not go to another one because somebody changed the address.
  if (before?.secret && !secret && hostOf(before.address) !== hostOf(address || null))
    throw invalid("Check the marked fields.", { secret: "The server is new, so enter the password or key again." });
  const moved = before && before.address !== (address || null);
  const position = !moved && (before?.rules as { position?: string } | undefined)?.position;
  const data = {
    ...{
      ...rest,
      address: address || null,
      userName: userName || null,
      rules: json({ ...rules, ...(position && { position }) }),
    },
    ...(moved && { hostKey: null }),
  };
  const saved = before
    ? await db.listingSource.update({ where: { id: before.id }, data })
    : await db.listingSource.create({ data: { ...data, workspaceId: by.workspaceId, createdById: by.access.userId } });
  if (secret)
    await db.listingSource.update({ where: { id: saved.id }, data: { secret: encrypt(secret, secretPurpose(saved.id)) } });
  await note(by, saved, before ? "settings" : "created");
  return { id: saved.id };
}

const REASONS: Record<FeedError["code"], string> = {
  unreachable: "The server could not be reached.",
  access: "The server refused the user name, password or key.",
  not_found: "There is nothing at this address.",
  too_large: "The file is too large.",
  incomplete: "The file breaks off or is damaged.",
  unknown_format: "The file is not in the chosen format.",
  empty: "The file holds no homes.",
  many_gone: "Most homes are missing from the file.",
  host_changed: "The file server has another key than before.",
  no_list: "The list of homes or what tells them apart was not found.",
  no_file: "There is no file yet.",
  address: "This address cannot be used.",
  failed: "Something went wrong.",
};

/** What a file of an own layout holds, with a first matching by name. */
export async function readLayout(by: Who, id: string, list?: string): Promise<{ layout: Layout; guess: Mapping }> {
  const source = await openSource(by, id);
  try {
    const access = accessOf(source);
    let layout: Layout;
    if (source.kind === "reso") {
      const homes = await fetchReso(access);
      layout = layoutOf({ name: "homes.json", bytes: new TextEncoder().encode(JSON.stringify(homes.slice(0, 40))) });
    } else if (source.kind === "sftp") {
      const folder = await openSftp(access, false);
      await folder.close();
      layout = layoutOf(folder.files[0], list);
    } else layout = layoutOf(source.kind === "upload" ? await storedUpload(source) : await fetchFile(access), list);
    return { layout, guess: guessFields(layout) };
  } catch (error) {
    if (error instanceof FeedError) throw conflict(error.code, REASONS[error.code]);
    throw error;
  }
}

export async function saveMapping(by: Who, id: string, mapping: Mapping): Promise<void> {
  const source = await openSource(by, id);
  for (const field of CHOICE_FIELDS) {
    const known = DEFINITIONS.properties.fields.find((entry) => entry.name === field)!.options!;
    const values = [...Object.values(mapping.values[field] ?? {}), mapping.always[field]].filter(Boolean) as string[];
    // "gone" takes homes with this word off the market.
    if (values.some((value) => !known.includes(value) && !(field === "status" && value === "gone")))
      throw invalid("Choose one of the values offered.");
  }
  await workspaceDb(by.workspaceId).listingSource.update({ where: { id }, data: { mapping: json(mapping) } });
  await note(by, source, "settings", { matching: { from: null, to: "changed" } });
  await run(by, id, {
    stored: Boolean(await workspaceDb(by.workspaceId).listingItem.count({ where: { sourceId: id, raw: { not: NO_RAW } } })),
  });
}

export async function takeUpload(by: Who, id: string, bytes: Uint8Array): Promise<void> {
  const source = await openSource(by, id);
  if (source.kind !== "upload") throw conflict("kind", "This source reads its file by itself.");
  if (!bytes.length) throw invalid("The file is empty.");
  await putObject("PRIVATE", uploadKey(id), bytes, "application/octet-stream");
  await run(by, id);
}
export const MOST_UPLOAD = MOST_FEED_BYTES * 2;

export const actInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("run") }),
  /** After a look at a file that lacks most homes. */
  z.object({ action: z.literal("force") }),
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("pause") }),
  z.object({ action: z.literal("trust_server") }),
  z.object({ action: z.literal("join"), itemId: z.string().max(40) }),
  z.object({ action: z.literal("end"), homes: z.enum(["keep", "withdraw"]) }),
]);

export async function actOnSource(by: Who, id: string, input: z.infer<typeof actInput>): Promise<void> {
  const source = await openSource(by, id);
  const db = workspaceDb(by.workspaceId);
  switch (input.action) {
    case "run":
      return run(by, id);
    case "force":
      return run(by, id, { force: true });
    case "start":
      await db.listingSource.update({ where: { id }, data: { status: "ACTIVE", nextRunAt: new Date() } });
      await note(by, source, "settings", { status: { from: source.status, to: "ACTIVE" } });
      return run(by, id);
    case "pause":
      if (source.status !== "ACTIVE") return;
      await db.listingSource.update({ where: { id }, data: { status: "PAUSED" } });
      return note(by, source, "settings", { status: { from: "ACTIVE", to: "PAUSED" } });
    case "trust_server":
      await db.listingSource.update({ where: { id }, data: { hostKey: null } });
      await note(by, source, "settings", { serverKey: { from: "stored", to: "renewed" } });
      return run(by, id);
    case "join":
      return join(by, source, input.itemId);
    case "end":
      return endSource(by, source, input.homes);
  }
}

/** The home of the source and the property that was here before become one. The property's own values stay. */
async function join(by: Who, source: ListingSource, itemId: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const item = await db.listingItem.findFirst({ where: { id: itemId, sourceId: source.id, status: "HELD" } });
    const { knownId, ...extra } = extraOf(item?.extra);
    if (!item || !knownId) throw notFound("This home");
    const property = await db.property.findFirst({ where: { id: knownId, listing: null } });
    if (!property) throw notFound("This property");
    const values = item.values as Record<string, unknown>;
    const own = FEED_FIELDS.filter((field) => {
      const here = property[field];
      return here !== null && here !== false && !(Array.isArray(here) && !here.length) && !sameValue(values[field], here);
    });
    const photos = await db.propertyPhoto.count({ where: { propertyId: property.id } });
    await db.listingItem.update({
      where: { id: item.id },
      // An empty hash makes the next run look at this home again.
      data: {
        propertyId: property.id,
        hash: "",
        overrides: [...own, ...(photos ? ["photos"] : [])],
        extra: json({ ...extra, made: true }),
      },
    });
    const about = { type: "property", id: property.id, label: property.name };
    await recordChange(db, by.workspaceId, by.actor, "linked", about, { listingSource: { from: null, to: source.name } });
  });
  await run(by, source.id);
}

/**
 * Ends a source. Kept homes become ordinary properties: addresses of public pages, viewings and offers hang on the
 * property and stay as they are.
 */
async function endSource(by: Who, source: ListingSource, homes: "keep" | "withdraw"): Promise<void> {
  const { workspaceId } = by;
  const db = workspaceDb(workspaceId);
  if (
    await db.listingRun.count({
      where: { sourceId: source.id, status: "RUNNING", startedAt: { gt: new Date(Date.now() - 2 * 3_600_000) } },
    })
  )
    throw conflict("running", "An import is running. Try again when it is finished.");
  await db.listingSource.update({
    where: { id: source.id },
    data: { status: "ENDED", endedAt: new Date(), nextRunAt: null, error: null, failingSince: null },
  });
  if (homes === "withdraw") {
    const items = await db.listingItem.findMany({
      where: { sourceId: source.id, status: { not: "GONE" }, propertyId: { not: null } },
    });
    for (const item of items)
      await workspaceTx(workspaceId, async (tx) => withdraw(tx, await workFor(tx, source), item)).catch((error: unknown) =>
        console.warn("[listings] could not withdraw", item.id, error instanceof Error ? error.message : ""),
      );
  }
  await db.listingItem.deleteMany({ where: { sourceId: source.id } });
  await db.listingSource.update({ where: { id: source.id }, data: { secret: null, hostKey: null } });
  await deleteObjects("PRIVATE", [uploadKey(source.id)]);
  await note(by, source, "removed", { homes: { from: null, to: homes } });
}

export async function readOrigin(by: By, propertyId: string): Promise<{ origin: FieldOrigin | null }> {
  const db = workspaceDb(by.workspaceId);
  const property = await findReadable(db, by.access, DEFINITIONS.properties, propertyId);
  return { origin: await originOf(db, property) };
}

/** Gives a field that was changed here back to the source. */
export async function giveBack(by: By, propertyId: string, field: string): Promise<void> {
  await workspaceTx(by.workspaceId, async (db) => {
    const definition = DEFINITIONS.properties;
    const property = await findReadable(db, by.access, definition, propertyId);
    if (!may(by.access, "property", "edit", factsOf(property))) throw forbidden();
    const item = await db.listingItem.findFirst({ where: { propertyId }, include: { source: true } });
    if (!item?.overrides.includes(field)) throw notFound("This field");
    const overrides = item.overrides.filter((one) => one !== field);
    if (field === "photos") {
      await db.listingItem.update({ where: { id: item.id }, data: { overrides, photosHash: null } });
      return;
    }
    const theirs = (item.values as Record<string, unknown>)[field] ?? null;
    await change(
      db,
      { ...by, actor: { ...by.actor, feed: feedActor(item.source).feed } },
      definition,
      property as Row,
      checked(by, definition, { [field]: theirs }, true),
      {},
    );
    await db.listingItem.update({ where: { id: item.id }, data: { overrides } });
  });
  const item = await workspaceDb(by.workspaceId).listingItem.findFirst({ where: { propertyId }, select: { sourceId: true } });
  if (field === "photos" && item)
    await enqueue("listings.photos", { workspaceId: by.workspaceId, sourceId: item.sourceId }, { attempts: 1 });
}
