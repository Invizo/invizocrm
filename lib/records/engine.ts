/**
 * Every path to a record goes through here, so levels, teams, collaborators and field rights are applied once and the
 * same everywhere. A record someone may not read gives the same answer as one that does not exist.
 */
import { branchFilter } from "@/lib/workspace/branches";
import type { CrmContext } from "@/lib/access/context";
import {
  may,
  mayCreate,
  mayField,
  mayUseTeam,
  permission,
  reaches,
  readableWhere,
  type Access,
  type RecordFacts,
} from "@/lib/access/permissions";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { diff, recordChange, type Changes } from "@/lib/history/record";
import type { File, Property, Stage, StageOutcome } from "@prisma/client";
import { ApiError, forbidden, invalid, notFound } from "@/lib/http/errors";
import { keepOwnFields } from "@/lib/listings/own";
import { readHistory, type HistoryRow } from "@/lib/history/read";
import { deleteStored } from "@/lib/files/upload";
import { csvLine } from "@/lib/records/csv";
import { checkPublish, coversOf, keepLog, matchLater } from "@/lib/properties/rules";
import { applies, DEFINITIONS, type FieldDef, type RecordDefinition } from "@/lib/records/definitions";
import { notify } from "@/lib/records/notifications";
import { checkRecord } from "@/lib/records/values";

export type By = Pick<CrmContext, "workspaceId" | "access" | "actor" | "defaultTeamId"> & {
  workspace: { country: string; currency: string };
};

export type Row = {
  id: string;
  name: string;
  assignedToId: string | null;
  createdById: string | null;
  teamIds: string[];
  collaboratorIds: string[];
  createdAt: Date;
  updatedAt: Date;
  [field: string]: unknown;
};

/** What leaves the server: readable fields only, with what this person may do with the record. */
export type RecordView = {
  id: string;
  name: string;
  assignedToId: string | null;
  teamIds: string[];
  collaboratorIds: string[];
  createdAt: string;
  updatedAt: string;
  values: Record<string, unknown>;
  can: { edit: boolean; delete: boolean; history: boolean };
  /** Names of linked records the person may read, by field. Only on a single record. */
  links?: Record<string, { id: string; name: string }[]>;
  /** The contact a lead became, when the person may open it. */
  contactId?: string | null;
  /** What else a converted lead became, as far as the person may read it. */
  became?: { slug: RecordDefinition["slug"]; id: string; name: string }[];
  /** A property's own currency and cover photo. A deal has its own currency and shows its property's photo. */
  currency?: string;
  photo?: string | null;
  /** Deals: agents next to the one who leads it, where it stands and the first contact the person may read. */
  agentIds?: string[];
  stage?: StageView;
  contactName?: string | null;
};

export type StageView = {
  id: string;
  name: string;
  outcome: StageOutcome;
  pipelineId: string;
  since: string;
  /** Whole days in the stage. */
  days: number;
  /** Longer than the stage's limit. */
  stuck: boolean;
};

type Delegate = {
  findMany: (args: object) => Promise<Row[]>;
  findFirst: (args: object) => Promise<Row | null>;
  count: (args: object) => Promise<number>;
  create: (args: object) => Promise<Row>;
  update: (args: object) => Promise<Row>;
  delete: (args: object) => Promise<Row>;
};
const table = (db: Tx, definition: RecordDefinition) => db[definition.model] as unknown as Delegate;

export const PAGE_SIZE = 50;
const EXPORT_LIMIT = 50_000;
const BULK_LIMIT = 500;
const NULLABLE = new Set([
  ...["email", "phone", "wants", "budget", "website", "address"],
  ...["type", "price", "area", "bedrooms", "interiorSize", "priceMax", "moveDate"],
  ...["value", "closeOn", "finalPrice", "closedOn"],
]);

export const mayRead = (access: Access, definition: RecordDefinition, field: string): boolean =>
  field === "name" || mayField(access, definition.type, field, "read");
export const mayWrite = (access: Access, definition: RecordDefinition, field: string): boolean =>
  mayRead(access, definition, field) && (field === "name" || mayField(access, definition.type, field, "edit"));

export const readableFields = (access: Access, definition: RecordDefinition): FieldDef[] =>
  definition.fields.filter((field) => mayRead(access, definition, field.name));

export const factsOf = (row: Row): RecordFacts => ({
  assignedIds: [row.assignedToId, ...((row.agentIds as string[] | undefined) ?? [])],
  teamIds: row.teamIds,
  collaboratorIds: row.collaboratorIds,
  createdById: row.createdById,
  createdAt: row.createdAt,
});

const shown = (value: unknown): unknown => {
  if (value instanceof Date) return value.toISOString();
  // Prisma decimals.
  if (value && typeof value === "object" && "toFixed" in value) return String(value);
  return value;
};

export function viewOf(access: Access, definition: RecordDefinition, row: Row): RecordView {
  const facts = factsOf(row);
  return {
    id: row.id,
    name: row.name,
    assignedToId: row.assignedToId,
    teamIds: row.teamIds,
    collaboratorIds: row.collaboratorIds,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    values: Object.fromEntries(readableFields(access, definition).map((field) => [field.name, shown(row[field.name])])),
    can: {
      edit: may(access, definition.type, "edit", facts),
      delete: may(access, definition.type, "delete", facts),
      history: may(access, definition.type, "stream", facts),
    },
    ...((definition.type === "property" || definition.type === "deal") && { currency: String(row.currency) }),
    ...(definition.type === "deal" && { agentIds: row.agentIds as string[] }),
  };
}

const DAY = 86_400_000;
/** The moment since when a deal must have been in a stage to be past its limit: more than that many whole days. */
const limitOf = (days: number, now: number) => new Date(now - (days + 1) * DAY);

export function stageView(stage: Stage, since: Date, now = Date.now()): StageView {
  const { id, name, outcome, pipelineId, stuckAfterDays } = stage;
  const days = Math.max(0, Math.floor((now - since.getTime()) / DAY));
  return {
    ...{ id, name, outcome, pipelineId, days },
    since: since.toISOString(),
    stuck: outcome === "OPEN" && stuckAfterDays !== null && days > stuckAfterDays,
  };
}

/** What a list or card of deals shows besides the deal's own fields. */
export async function dealExtras(db: Tx, access: Access, rows: Row[]) {
  const ids = rows.map((row) => row.id);
  const stages = new Map((await db.stage.findMany({ where: { deals: { some: { id: { in: ids } } } } })).map((s) => [s.id, s]));
  const people = await db.dealContact.findMany({
    where: { dealId: { in: ids }, contact: { is: readableWhere(access, "contact") } },
    include: { contact: { select: { name: true } } },
    orderBy: { id: "asc" },
  });
  const covers = mayRead(access, DEFINITIONS.deals, "propertyId")
    ? await coversOf(
        db,
        await readableIds(
          db,
          access,
          "properties",
          rows.flatMap((row) => (row.propertyId as string) ?? []),
        ),
      )
    : new Map<string, string>();
  return (row: Row): Partial<RecordView> => ({
    stage: stageView(stages.get(String(row.stageId))!, row.stageSince as Date),
    photo: covers.get(String(row.propertyId)) ?? null,
    contactName: people.find((entry) => entry.dealId === row.id)?.contact.name ?? null,
  });
}

const readableIds = async (db: Tx, access: Access, slug: RecordDefinition["slug"], ids: string[]) =>
  (await linked(db, access, slug, [...new Set(ids)])).map((entry) => entry.id);

// ------------------------------------------------------------------------------------------------ Lists and search

export type ListQuery = {
  q?: string;
  filters?: Record<string, string>;
  sort?: string;
  dir?: "asc" | "desc";
  page?: number;
};

const like = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/** Words searched only in fields the person may read. */
async function textWhere(db: Tx, access: Access, definition: RecordDefinition, query: string): Promise<object> {
  const digits = /^[\d\s()+.-]+$/.test(query) ? query.replace(/\D/g, "") : "";
  const any: object[] = [];
  for (const field of readableFields(access, definition).filter((entry) => entry.search)) {
    if (field.kind === "phone") {
      if (digits.length >= 3) any.push({ [field.name]: { contains: digits } });
    } else if (field.kind === "emails" || field.kind === "phones") {
      const wanted = field.kind === "phones" ? digits : query;
      if (field.kind === "phones" && digits.length < 3) continue;
      // Prisma cannot match part of a list entry. The names come from the definition, never from the request.
      const table = definition.model === "contact" ? '"Contact"' : '"Company"';
      const column = field.name === "emails" ? '"emails"' : '"phones"';
      const found = await db.$queryRawUnsafe<{ id: string }[]>(
        `SELECT "id" FROM ${table} WHERE array_to_string(${column}, ' ') ILIKE $1 LIMIT 500`,
        like(wanted),
      );
      any.push({ id: { in: found.map((row) => row.id) } });
    } else any.push({ [field.name]: { contains: query, mode: "insensitive" } });
  }
  return { OR: any.length ? any : [{ id: { in: [] } }] };
}

function filterWhere(access: Access, definition: RecordDefinition, filters: Record<string, string>): object[] {
  return Object.entries(filters).flatMap<object>(([name, value]) => {
    if (!value) return [];
    if (name === "assignedToId") {
      const person = value === "me" ? access.userId : value === "none" ? null : value;
      if (definition.type === "deal" && person) return [{ OR: [{ assignedToId: person }, { agentIds: { has: person } }] }];
      return [{ assignedToId: person }];
    }
    if (definition.type === "deal" && name === "pipelineId") return [{ stage: { is: { pipelineId: value } } }];
    if (definition.type === "deal" && name === "outcome" && ["OPEN", "WON", "LOST"].includes(value))
      return [{ stage: { is: { outcome: value } } }];
    const bound = /^(.+)(Min|Max)$/.exec(name);
    const ranged = bound && definition.fields.find((entry) => entry.name === bound[1] && entry.range);
    if (ranged) {
      if (!mayRead(access, definition, ranged.name)) throw forbidden();
      if (!Number.isFinite(Number(value))) throw invalid("Enter a number.");
      return [{ [ranged.name]: { [bound[2] === "Min" ? "gte" : "lte"]: Number(value) } }];
    }
    const field = definition.fields.find((entry) => entry.name === name && entry.filter);
    if (!field) throw invalid("This list cannot be filtered that way.");
    // Refused without saying anything about the values.
    if (!mayRead(access, definition, name)) throw forbidden();
    if (field.kind === "multi") return [{ [name]: { has: value } }];
    if (field.kind === "stage") return [{ [name]: value }];
    if (field.kind === "words") {
      // Lists of words are compared letter by letter, so the usual ways to write one are tried.
      const low = value.toLowerCase();
      return [{ [name]: { hasSome: [...new Set([value, low, low.charAt(0).toUpperCase() + low.slice(1)])] } }];
    }
    if (field.kind === "select") {
      if (!field.options?.includes(value)) throw invalid("This list cannot be filtered that way.");
      return [{ [name]: value }];
    }
    return [{ [name]: { equals: value, mode: "insensitive" } }];
  });
}

function orderOf(access: Access, definition: RecordDefinition, sort = "createdAt", dir: "asc" | "desc" = "desc") {
  if (!definition.fields.some((field) => field.name === sort && field.sort))
    throw invalid("This list cannot be sorted that way.");
  if (!mayRead(access, definition, sort)) throw forbidden();
  return [{ [sort]: NULLABLE.has(sort) ? { sort: dir, nulls: "last" } : dir }, { id: dir }];
}

/** The database filter for a list: what the person may read, the search words and the filters. */
export async function whereOf(db: Tx, access: Access, definition: RecordDefinition, query: ListQuery): Promise<object> {
  const words = query.q?.trim().slice(0, 100);
  const { stuck, branch, ...filters } = query.filters ?? {};
  return {
    AND: [
      readableWhere(access, definition.type),
      ...(words ? [await textWhere(db, access, definition, words)] : []),
      ...filterWhere(access, definition, filters),
      ...(stuck && definition.type === "deal" ? [await stuckWhere(db)] : []),
      ...(branch ? [(await branchFilter(db, branch, { shared: true })).records] : []),
    ],
  };
}

/** Every stage has its own limit. */
async function stuckWhere(db: Tx): Promise<object> {
  const stages = await db.stage.findMany({ where: { outcome: "OPEN", stuckAfterDays: { not: null } } });
  const now = Date.now();
  return { OR: stages.map((stage) => ({ stageId: stage.id, stageSince: { lte: limitOf(stage.stuckAfterDays!, now) } })) };
}

export async function listRecords(
  by: By,
  definition: RecordDefinition,
  query: ListQuery,
): Promise<{ rows: RecordView[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, Math.floor(query.page ?? 1) || 1);
  const orderBy = orderOf(by.access, definition, query.sort, query.dir);
  return workspaceTx(by.workspaceId, async (db) => {
    const where = await whereOf(db, by.access, definition, query);
    const rows = await table(db, definition).findMany({ where, orderBy, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE });
    const total = await table(db, definition).count({ where });
    const links = await linksOf(db, by.access, definition, rows);
    const covers =
      definition.type === "property"
        ? await coversOf(
            db,
            rows.map((row) => row.id),
          )
        : null;
    const deal = definition.type === "deal" ? await dealExtras(db, by.access, rows) : null;
    const view = (row: Row): RecordView => ({
      ...viewOf(by.access, definition, row),
      links: links(row),
      ...(covers && { photo: covers.get(row.id) ?? null }),
      ...deal?.(row),
    });
    return { rows: rows.map(view), total, page, pageSize: PAGE_SIZE };
  });
}

/** The record, or "not found" when it does not exist or the person may not read it. */
export async function findReadable(db: Tx, access: Access, definition: RecordDefinition, id: string): Promise<Row> {
  const row = await table(db, definition).findFirst({ where: { AND: [{ id }, readableWhere(access, definition.type)] } });
  if (!row) throw notFound("This record");
  return row;
}

export async function getRecord(by: By, definition: RecordDefinition, id: string): Promise<RecordView> {
  const db = workspaceDb(by.workspaceId);
  const row = await findReadable(db, by.access, definition, id);
  const became =
    definition.type === "lead" && row.contactId ? await linked(db, by.access, "contacts", [String(row.contactId)]) : [];
  return {
    ...viewOf(by.access, definition, row),
    links: (await linksOf(db, by.access, definition, [row]))(row),
    contactId: became[0]?.id ?? null,
    ...(definition.type === "lead" && { became: await othersOf(db, by.access, row) }),
    ...(definition.type === "deal" && (await dealExtras(db, by.access, [row]))(row)),
  };
}

export type Became = { slug: RecordDefinition["slug"]; id: string }[];

async function othersOf(db: Tx, access: Access, row: Row): Promise<NonNullable<RecordView["became"]>> {
  const found: NonNullable<RecordView["became"]> = [];
  for (const { slug, id } of (row.became ?? []) as Became)
    found.push(...(await linked(db, access, slug, [id])).map((entry) => ({ ...entry, slug })));
  return found;
}

const idsIn = (row: Partial<Row>, field: FieldDef): string[] => {
  const value = row[field.name];
  return Array.isArray(value) ? value : value ? [String(value)] : [];
};

/** Names of the records these rows link to, as far as the person may read both the field and the record. */
async function linksOf(db: Tx, access: Access, definition: RecordDefinition, rows: Row[]) {
  const found = new Map<string, { id: string; name: string }[]>();
  const fields = readableFields(access, definition).filter((field) => field.target);
  for (const field of fields)
    found.set(field.name, await linked(db, access, field.target!, [...new Set(rows.flatMap((row) => idsIn(row, field)))]));
  return (row: Row): NonNullable<RecordView["links"]> =>
    Object.fromEntries(
      fields.map((field) => [field.name, found.get(field.name)!.filter((entry) => idsIn(row, field).includes(entry.id))]),
    );
}

/** Linked records the person may read. The others are left out without a word. */
export async function linked(db: Tx, access: Access, target: RecordDefinition["slug"], ids: string[]) {
  if (!ids.length) return [];
  const definition = DEFINITIONS[target];
  const rows = await table(db, definition).findMany({
    where: { AND: [{ id: { in: ids } }, readableWhere(access, definition.type)] },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  return rows.map(({ id, name }) => ({ id, name }));
}

export type RelatedGroup = {
  label: "relatedContacts" | "relatedLeads" | "relatedRequests" | "relatedProperties" | "relatedDeals";
  slug: RecordDefinition["slug"];
  records: { id: string; name: string }[];
};

/** Records that point at this one, by kind. */
export async function relatedRecords(by: By, definition: RecordDefinition, id: string): Promise<RelatedGroup[]> {
  const db = workspaceDb(by.workspaceId);
  await findReadable(db, by.access, definition, id);
  const find = async (slug: RecordDefinition["slug"], where: object) =>
    (
      await table(db, DEFINITIONS[slug]).findMany({
        where: { AND: [where, readableWhere(by.access, DEFINITIONS[slug].type)] },
        orderBy: { createdAt: "desc" },
        take: 100,
      })
    ).map((row) => ({ id: row.id, name: row.name }));
  if (definition.type === "company" && mayRead(by.access, DEFINITIONS.contacts, "companyIds"))
    return [{ label: "relatedContacts", slug: "contacts", records: await find("contacts", { companyIds: { has: id } }) }];
  if (definition.type === "contact")
    return [
      {
        label: "relatedDeals",
        slug: "deals",
        records: await find("deals", { contacts: { some: { contactId: id } } }),
      },
      { label: "relatedRequests", slug: "requests", records: await find("requests", { contactId: id }) },
      ...(mayRead(by.access, DEFINITIONS.properties, "ownerIds")
        ? [
            {
              label: "relatedProperties",
              slug: "properties",
              records: await find("properties", { ownerIds: { has: id } }),
            } as const,
          ]
        : []),
      { label: "relatedLeads", slug: "leads", records: await find("leads", { contactId: id }) },
    ];
  if (definition.type === "property")
    return [
      ...(mayRead(by.access, DEFINITIONS.deals, "propertyId")
        ? [{ label: "relatedDeals", slug: "deals", records: await find("deals", { propertyId: id }) } as const]
        : []),
      { label: "relatedLeads", slug: "leads", records: await find("leads", { propertyId: id }) },
    ];
  return [];
}

/** The record's own history, for people whose role lets them see its timeline. */
export async function recordHistory(
  by: By,
  definition: RecordDefinition,
  id: string,
  before?: string,
): Promise<{ entries: HistoryRow[]; more: boolean }> {
  const db = workspaceDb(by.workspaceId);
  const row = await findReadable(db, by.access, definition, id);
  if (!may(by.access, definition.type, "stream", factsOf(row))) throw forbidden();
  return readHistory(db, by.access, { recordType: definition.type, recordId: id, before });
}

// ------------------------------------------------------------------------------------------------ Changes

export type Links = {
  assignedToId?: string | null;
  teamIds?: string[];
  collaboratorIds?: string[];
  /** Deals only. */
  agentIds?: string[];
};

async function assertMembers(db: Tx, ids: string[]): Promise<void> {
  if ((await db.membership.count({ where: { userId: { in: ids }, deactivatedAt: null } })) !== ids.length)
    throw notFound("One of these people");
}

/** Who may be put on a record, checked for what changes only. */
async function checkLinks(db: Tx, access: Access, links: Links, before?: Row): Promise<Links> {
  const out: Links = {};
  if (links.assignedToId !== undefined && links.assignedToId !== (before?.assignedToId ?? undefined)) {
    const to = links.assignedToId;
    // Taking a record away from someone needs the right to assign to them as well as to the new person.
    const touched = [to, before?.assignedToId].filter((id): id is string => Boolean(id));
    if (!touched.every((id) => reaches(access, "assign", id)) || (to === null && permission(access, "assign") === "no"))
      throw forbidden("You cannot assign records to this person.");
    if (to) await assertMembers(db, [to]);
    out.assignedToId = to;
  }
  if (links.teamIds) {
    const wanted = [...new Set(links.teamIds)];
    const old = before?.teamIds ?? [];
    const changed = [...wanted.filter((id) => !old.includes(id)), ...old.filter((id) => !wanted.includes(id))];
    if (!changed.every((id) => mayUseTeam(access, id))) throw forbidden("You cannot add or remove this team.");
    if ((await db.team.count({ where: { id: { in: wanted } } })) !== wanted.length) throw notFound("One of these teams");
    out.teamIds = wanted;
  }
  if (links.collaboratorIds) {
    const wanted = [...new Set(links.collaboratorIds)];
    await assertMembers(db, wanted);
    out.collaboratorIds = wanted;
  }
  if (links.agentIds) {
    const wanted = [...new Set(links.agentIds)];
    const old = (before?.agentIds as string[] | undefined) ?? [];
    const changed = [...wanted.filter((id) => !old.includes(id)), ...old.filter((id) => !wanted.includes(id))];
    if (!changed.every((id) => reaches(access, "assign", id))) throw forbidden("You cannot assign records to this person.");
    await assertMembers(
      db,
      wanted.filter((id) => !old.includes(id)),
    );
    out.agentIds = wanted;
  }
  return out;
}

/** What was typed, checked against field rights and the definition. */
export function checked(by: By, definition: RecordDefinition, input: Record<string, unknown>, partial: boolean) {
  const refused = definition.fields.find((field) => field.name in input && !mayWrite(by.access, definition, field.name));
  if (refused) throw forbidden("You cannot change one of these fields.");
  const { values, errors } = checkRecord(definition, input, by.workspace.country, partial);
  if (Object.keys(errors).length) throw invalid("Check the marked fields.", errors);
  // Left empty, these take their usual value: the column always holds something.
  if (values.source === null) values.source = "manual";
  return values;
}

/** Newly linked records must exist and be readable. Links the person cannot see stay as they are. */
async function checkRecordLinks(
  db: Tx,
  access: Access,
  definition: RecordDefinition,
  values: Record<string, unknown>,
  before?: Row,
): Promise<void> {
  for (const field of definition.fields) {
    const target = field.target;
    if (!target || !(field.name in values)) continue;
    if (field.kind === "link") {
      const id = values[field.name];
      if (id && id !== before?.[field.name] && !(await linked(db, access, target, [String(id)])).length)
        throw notFound("This record");
      continue;
    }
    const old = (before?.[field.name] as string[] | undefined) ?? [];
    const wanted = values[field.name] as string[];
    const added = wanted.filter((id) => !old.includes(id));
    if ((await linked(db, access, target, added)).length !== added.length) throw notFound("One of these records");
    const visible = new Set((await linked(db, access, target, old)).map((entry) => entry.id));
    values[field.name] = [...wanted, ...old.filter((id) => !visible.has(id) && !wanted.includes(id))];
  }
}

/** Names instead of ids, so history reads well. */
async function named(db: Tx, definition: RecordDefinition, row: Row): Promise<Record<string, unknown>> {
  const links: Record<string, unknown> = {};
  for (const field of definition.fields.filter((entry) => entry.target)) {
    const wanted = idsIn(row, field);
    const target = table(db, DEFINITIONS[field.target!]);
    const names = wanted.length ? await target.findMany({ where: { id: { in: wanted } }, select: { name: true } }) : [];
    links[field.name] = field.kind === "link" ? (names[0]?.name ?? null) : names.map((entry) => entry.name).sort();
  }
  const agents = row.agentIds as string[] | undefined;
  const ids = [row.assignedToId, ...(row.collaboratorIds ?? []), ...(agents ?? [])].filter((id): id is string => Boolean(id));
  const members = ids.length
    ? await db.membership.findMany({ where: { userId: { in: ids } }, select: { userId: true, user: { select: { name: true } } } })
    : [];
  const teams = row.teamIds?.length ? await db.team.findMany({ where: { id: { in: row.teamIds } }, select: { name: true } }) : [];
  const nameOf = (id: string) => members.find((member) => member.userId === id)?.user.name ?? id;
  return {
    assignedTo: row.assignedToId ? nameOf(row.assignedToId) : null,
    teams: teams.map((team) => team.name).sort(),
    collaborators: (row.collaboratorIds ?? []).map(nameOf).sort(),
    ...(agents && { agents: agents.map(nameOf).sort() }),
    ...links,
  };
}

const subject = (definition: RecordDefinition, row: Row) => ({ type: definition.type, id: row.id, label: row.name });
const empty = (value: unknown) => value === null || (Array.isArray(value) && value.length === 0);

/** What a kind of record adds to the general way: values nobody types, and rows of its own in the same transaction. */
export type Extra = {
  before?: (db: Tx, values: Record<string, unknown>) => Promise<Record<string, unknown>>;
  after?: (db: Tx, row: Row) => Promise<Changes>;
};

export async function createRecord(
  by: By,
  definition: RecordDefinition,
  input: Record<string, unknown> & Links,
  extra: Extra = {},
): Promise<string> {
  const { id } = await workspaceTx(by.workspaceId, (db) => create(db, by, definition, input, extra));
  await rematch(by, definition, [id]);
  return id;
}

/** One new record inside a transaction. `rematch` follows after it. */
export async function create(
  db: Tx,
  by: By,
  definition: RecordDefinition,
  input: Record<string, unknown> & Links,
  extra: Extra = {},
): Promise<Row> {
  if (!mayCreate(by.access, definition.type)) throw forbidden();
  const { assignedToId = by.access.userId || null, teamIds, collaboratorIds, agentIds, ...fields } = input;
  const values = checked(by, definition, fields, false);
  if (definition.type === "property" || definition.type === "deal") values.currency ??= by.workspace.currency;
  if (definition.type === "request" && !values.name) values.name = requestName(values);
  dropUnfit(definition, values);
  const links = await checkLinks(db, by.access, { assignedToId, collaboratorIds, agentIds });
  const teams = teamIds ? (await checkLinks(db, by.access, { teamIds })).teamIds : by.defaultTeamId ? [by.defaultTeamId] : [];
  await checkRecordLinks(db, by.access, definition, values);
  const row = await table(db, definition).create({
    data: {
      ...{ ...values, ...links, teamIds: teams, workspaceId: by.workspaceId, createdById: by.access.userId || null },
      ...(await extra.before?.(db, values)),
    },
  });
  const all: Record<string, unknown> = { ...values, name: row.name, ...(await named(db, definition, row)) };
  const changes: Changes = {
    ...Object.fromEntries(
      Object.entries(all)
        .filter(([, value]) => !empty(value))
        .map(([field, value]) => [field, { from: null, to: value }]),
    ),
    ...(await extra.after?.(db, row)),
  };
  await recordChange(db, by.workspaceId, by.actor, "created", subject(definition, row), changes);
  await tellAssigned(db, by, definition, row);
  if (definition.type === "property") await keepLog(db, by.workspaceId, by.actor, null, row as unknown as Property);
  return row;
}

/** Bedrooms of a plot of land are taken out rather than kept unseen. */
function dropUnfit(definition: RecordDefinition, values: Record<string, unknown>, before?: Row): void {
  const next = { ...before, ...values };
  for (const field of definition.fields)
    if (!applies(field, next) && (values[field.name] ?? before?.[field.name] ?? null) !== null) values[field.name] = null;
}

/** "Rent: apartment, house in Old Town" */
function requestName(values: Record<string, unknown>): string {
  const list = (value: unknown) => ((value as string[] | undefined) ?? []).join(", ");
  const what = list(values.types) || "home";
  return `${values.purpose === "RENT" ? "Rent" : "Buy"}: ${what}${list(values.areas) ? ` in ${list(values.areas)}` : ""}`.slice(
    0,
    200,
  );
}

/** After the transaction: new matches follow within seconds. */
export async function rematch(by: Pick<By, "workspaceId">, definition: RecordDefinition, ids: string[]): Promise<void> {
  if (definition.type === "property") for (const propertyId of ids) await matchLater(by.workspaceId, { propertyId });
  if (definition.type === "request") for (const requestId of ids) await matchLater(by.workspaceId, { requestId });
}

async function tellAssigned(db: Tx, by: By, definition: RecordDefinition, row: Row): Promise<void> {
  if (by.actor.feed) return;
  const people = [row.assignedToId, ...((row.agentIds as string[]) ?? [])];
  const about = { recordType: definition.type, recordId: row.id, label: row.name };
  await notify(db, by.workspaceId, by.actor, people, "assigned", about);
}

/** One change inside a transaction. The caller has checked that the person may edit the record. */
export async function change(
  db: Tx,
  by: By,
  definition: RecordDefinition,
  before: Row,
  values: Record<string, unknown>,
  wanted: Links,
  after?: Extra["after"],
): Promise<boolean> {
  const links = await checkLinks(db, by.access, wanted, before);
  await checkRecordLinks(db, by.access, definition, values, before);
  dropUnfit(definition, values, before);
  if (definition.type === "request" && values.name === null) values.name = requestName({ ...before, ...values });
  const set: Record<string, unknown> = {};
  if (definition.type === "property")
    Object.assign(
      set,
      await checkPublish(db, before as unknown as Property, { ...before, ...values, ...links } as unknown as Property),
    );
  const next = await table(db, definition).update({ where: { id: before.id }, data: { ...values, ...links, ...set } });
  const fieldChanges = diff(before, next, Object.keys(values));
  const linkChanges = diff(await named(db, definition, before), await named(db, definition, next));
  const changes = { ...fieldChanges, ...linkChanges, ...(await after?.(db, next)) };
  if (!Object.keys(changes).length) return false;
  const action = linkChanges.assignedTo && Object.keys(changes).length === 1 ? "assigned" : "updated";
  await recordChange(db, by.workspaceId, by.actor, action, subject(definition, next), changes);
  // Only the people who are new on the record.
  const already = factsOf(before).assignedIds;
  if (linkChanges.assignedTo || linkChanges.agents)
    await tellAssigned(db, by, definition, {
      ...next,
      assignedToId: already.includes(next.assignedToId) ? null : next.assignedToId,
      agentIds: ((next.agentIds as string[] | undefined) ?? []).filter((id) => !already.includes(id)),
    });
  if (definition.type === "property") {
    await keepLog(db, by.workspaceId, by.actor, before as unknown as Property, next as unknown as Property);
    if (!by.actor.feed) await keepOwnFields(db, next, Object.keys(fieldChanges));
  }
  return true;
}

export async function updateRecord(
  by: By,
  definition: RecordDefinition,
  id: string,
  input: Record<string, unknown> & Links,
  after?: Extra["after"],
): Promise<void> {
  const { assignedToId, teamIds, collaboratorIds, agentIds, ...fields } = input;
  await workspaceTx(by.workspaceId, async (db) => {
    const before = await findReadable(db, by.access, definition, id);
    if (!may(by.access, definition.type, "edit", factsOf(before))) throw forbidden();
    const values = checked(by, definition, fields, true);
    await change(db, by, definition, before, values, { assignedToId, teamIds, collaboratorIds, agentIds }, after);
  });
  await rematch(by, definition, [id]);
}

/** Deletes the record with its notes, consent and files. Returns the files, whose bytes go after the transaction. */
/** Takes one record out inside a transaction. The caller has checked the right, and deletes the returned files after it. */
export async function remove(db: Tx, by: By, definition: RecordDefinition, row: Row): Promise<File[]> {
  const where = { recordType: definition.type, recordId: row.id };
  await db.exampleRecord.deleteMany({ where });
  await db.note.deleteMany({ where });
  await db.consent.deleteMany({ where });
  await db.notification.deleteMany({ where });
  await db.task.deleteMany({ where });
  await db.callLog.deleteMany({ where });
  // What still waits must not go out about a record that is gone.
  await db.outboxMessage.deleteMany({ where });
  await db.ruleRun.deleteMany({ where });
  await db.ruleSignal.deleteMany({ where });
  if (definition.type === "contact") {
    for (const event of await db.event.findMany({ where: { contactIds: { has: row.id } } }))
      await db.event.update({
        where: { id: event.id },
        data: { contactIds: event.contactIds.filter((id) => id !== row.id) },
      });
    await db.eventLink.deleteMany({ where: { contactId: row.id } });
    for (const property of await db.property.findMany({ where: { ownerIds: { has: row.id } } }))
      await db.property.update({
        where: { id: property.id },
        data: { ownerIds: property.ownerIds.filter((id) => id !== row.id) },
      });
  }
  if (definition.type === "lead") {
    await db.event.updateMany({ where: { leadId: row.id }, data: { leadId: null } });
    await db.eventLink.deleteMany({ where: { leadId: row.id } });
  }
  if (definition.type === "lead" || definition.type === "contact")
    await db.callbackRequest.deleteMany({ where: definition.type === "lead" ? { leadId: row.id } : { contactId: row.id } });
  if (definition.type === "property") {
    await db.event.updateMany({ where: { propertyId: row.id }, data: { propertyId: null } });
    await db.lead.updateMany({ where: { propertyId: row.id }, data: { propertyId: null } });
  }
  const offers = definition.type === "deal" ? await db.offer.findMany({ where: { dealId: row.id }, select: { id: true } }) : [];
  if (definition.type === "deal") await db.event.updateMany({ where: { dealId: row.id }, data: { dealId: null } });
  const theirs = { OR: [where, { recordType: "offer", recordId: { in: offers.map((offer) => offer.id) } }] };
  const files = await db.file.findMany({ where: theirs });
  await db.file.deleteMany({ where: theirs });
  await table(db, definition).delete({ where: { id: row.id } });
  await recordChange(db, by.workspaceId, by.actor, "deleted", subject(definition, row));
  return files;
}

export async function deleteRecord(by: By, definition: RecordDefinition, id: string): Promise<void> {
  const files = await workspaceTx(by.workspaceId, async (db) => {
    const row = await findReadable(db, by.access, definition, id);
    if (!may(by.access, definition.type, "delete", factsOf(row))) throw forbidden();
    return remove(db, by, definition, row);
  });
  await deleteStored(files);
}

export type BulkAction = "assign" | "status" | "tag" | "delete";

/** Applies one action to many records. Those the person may not change are counted and left alone. */
export async function bulkChange(
  by: By,
  definition: RecordDefinition,
  input: { ids: string[]; action: BulkAction; value?: string },
): Promise<{ done: number; refused: number }> {
  if (!permission(by.access, "massUpdate")) throw forbidden();
  const ids = [...new Set(input.ids)];
  if (!ids.length || ids.length > BULK_LIMIT) throw invalid(`Choose between 1 and ${BULK_LIMIT} records.`);
  const { action, value = "" } = input;
  let values: Record<string, unknown> = {};
  if (action === "status") values = checked(by, definition, { status: value }, true);
  if (action === "tag") {
    if (!mayWrite(by.access, definition, "tags")) throw forbidden();
    if (!value.trim()) throw invalid("Enter a tag.");
  }
  // The person chosen is refused as a whole; a record that cannot leave its current person only skips that record.
  if (action === "assign" && (value ? !reaches(by.access, "assign", value) : permission(by.access, "assign") === "no"))
    throw forbidden("You cannot assign records to this person.");
  const files: File[] = [];
  const result = await workspaceTx(
    by.workspaceId,
    async (db) => {
      let done = 0;
      for (const id of ids) {
        const row = await table(db, definition).findFirst({
          where: { AND: [{ id }, readableWhere(by.access, definition.type)] },
        });
        if (!row || !may(by.access, definition.type, action === "delete" ? "delete" : "edit", factsOf(row))) continue;
        if (action === "delete") files.push(...(await remove(db, by, definition, row)));
        else if (action === "assign") {
          try {
            await change(db, by, definition, row, {}, { assignedToId: value || null });
          } catch (error) {
            // Refused before anything was written.
            if (error instanceof ApiError && [403, 409].includes(error.status)) continue;
            throw error;
          }
        } else if (action === "tag")
          await change(
            db,
            by,
            definition,
            row,
            { tags: [...new Set([...(row.tags as string[]), value.trim().slice(0, 60)])] },
            {},
          );
        else {
          try {
            await change(db, by, definition, row, { ...values }, {});
          } catch (error) {
            // A property that is not ready to be shown stays as it is.
            if (error instanceof ApiError && error.status === 409) continue;
            throw error;
          }
        }
        done += 1;
      }
      return { done, refused: ids.length - done };
    },
    { timeout: 60_000 },
  );
  await deleteStored(files);
  if (action === "status") await rematch(by, definition, ids);
  return result;
}

/** CSV of what the person may read, narrowed like the list or to chosen records. The export itself is recorded. */
export async function exportRecords(
  by: By,
  definition: RecordDefinition,
  query: ListQuery & { ids?: string[] },
): Promise<string> {
  if (!permission(by.access, "export")) throw forbidden();
  const orderBy = orderOf(by.access, definition, query.sort, query.dir);
  const fields = readableFields(by.access, definition);
  return workspaceTx(
    by.workspaceId,
    async (db) => {
      const where = await whereOf(db, by.access, definition, query);
      const rows = await table(db, definition).findMany({
        where: query.ids ? { AND: [where, { id: { in: query.ids } }] } : where,
        orderBy,
        take: EXPORT_LIMIT,
      });
      const members = await db.membership.findMany({ select: { userId: true, user: { select: { name: true } } } });
      const names = new Map(members.map((member) => [member.userId, member.user.name]));
      const links = await linksOf(db, by.access, definition, rows);
      const stages = new Map(
        definition.type === "deal" ? (await db.stage.findMany()).map((stage) => [stage.id, stage.name]) : [],
      );
      await recordChange(db, by.workspaceId, by.actor, "exported", {
        type: definition.type,
        id: "many",
        label: `${rows.length} ${definition.slug}`,
      });
      return [
        csvLine([...fields.map((field) => field.name), "assignedTo"]),
        ...rows.map((row) =>
          csvLine([
            ...fields.map((field) =>
              field.target
                ? links(row)
                    [field.name].map((entry) => entry.name)
                    .join(", ")
                : field.kind === "stage"
                  ? stages.get(String(row[field.name]))
                  : shown(row[field.name]),
            ),
            names.get(row.assignedToId ?? "") ?? "",
          ]),
        ),
      ].join("\r\n");
    },
    { timeout: 60_000 },
  );
}
