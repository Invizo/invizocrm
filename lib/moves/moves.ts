import { randomUUID } from "node:crypto";
import type { Move, MoveFile, Prisma } from "@prisma/client";
import { requireSettings } from "@/lib/access/require";
import type { CrmContext } from "@/lib/access/context";
import { systemDb, workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { readPipelines } from "@/lib/deals/pipelines";
import { recordChange } from "@/lib/history/record";
import { conflict, invalid, notFound } from "@/lib/http/errors";
import {
  ALSO_CALLED,
  definitionOfKind,
  EXTRA,
  fieldsOf,
  firstOnly,
  knownMatching,
  MANY,
  MOVE_KINDS,
  plainHeading,
  recognise,
  type MoveKind,
  type Product,
} from "@/lib/moves/fields";
import { planMove, type MoveReport, type Permission, type Plan } from "@/lib/moves/plan";
import { csvLine } from "@/lib/records/csv";
import { guessMapping, readTable } from "@/lib/records/import";

export const MOST_ROWS = 20_000;
export const MOST_FILES = 10;
/** So long a move can be undone, and so long its files are kept. */
export const UNDO_DAYS = 30;
const DAY = 86_400_000;

type RefusedRow = { row: number; reason: string; cells: string[] };
export type UndoReport = { removed: number; kept: { type: string; id: string; name: string }[] };
export type MoveFileView = {
  id: string;
  kind: MoveKind;
  product: Product;
  fileName: string;
  total: number;
  columns: { heading: string; example: string; field: string | null }[];
  fields: string[];
};
export type MoveView = {
  id: string;
  state: "draft" | "done" | "undone";
  createdAt: string;
  doneAt: string | null;
  undoUntil: string | null;
  skipKnown: boolean;
  withoutLinks: boolean;
  stages: Record<string, string>;
  files: MoveFileView[];
  report: MoveReport | null;
  undoReport: UndoReport | null;
  /** Files with refused rows that can be downloaded. */
  refusedFiles: { id: string; fileName: string; count: number }[];
};
export type MovesView = {
  draft: MoveView | null;
  past: MoveView[];
  matchings: { id: string; name: string; kind: MoveKind }[];
  stages: { id: string; label: string }[];
};

const newId = () => `m${randomUUID().replace(/-/g, "")}`;

function view(move: Move & { files: MoveFile[] }): MoveView {
  const draft = move.state === "draft";
  const order = (file: MoveFile) => MOVE_KINDS.indexOf(file.kind as MoveKind);
  const files = [...move.files].sort((a, b) => order(a) - order(b) || +a.createdAt - +b.createdAt);
  return {
    id: move.id,
    state: move.state as MoveView["state"],
    createdAt: move.createdAt.toISOString(),
    doneAt: move.doneAt?.toISOString() ?? null,
    undoUntil: move.doneAt ? new Date(+move.doneAt + UNDO_DAYS * DAY).toISOString() : null,
    ...{ skipKnown: move.skipKnown, withoutLinks: move.withoutLinks, stages: move.stages as Record<string, string> },
    files: files.map((file) => {
      const rows = file.rows as string[][];
      const matching = file.matching as (string | null)[];
      return {
        ...{ id: file.id, kind: file.kind as MoveKind, product: file.product as Product, fileName: file.fileName },
        total: file.total,
        columns: draft
          ? file.headers.map((heading, index) => ({
              heading,
              example: (rows.find((row) => row[index]?.trim())?.[index] ?? "").slice(0, 80),
              field: matching[index] ?? null,
            }))
          : [],
        fields: draft ? fieldsOf(file.kind as MoveKind) : [],
      };
    }),
    report: move.report as MoveReport | null,
    undoReport: (move.report as { undo?: UndoReport } | null)?.undo ?? null,
    refusedFiles: draft
      ? []
      : files
          .map((file) => ({ id: file.id, fileName: file.fileName, count: (file.rows as RefusedRow[]).length }))
          .filter((file) => file.count),
  };
}

async function addNames(db: Tx, views: MoveView[]): Promise<void> {
  const kept = views.flatMap((move) => move.undoReport?.kept ?? []);
  if (!kept.length) return;
  const query = { where: { id: { in: kept.map((entry) => entry.id) } }, select: { id: true, name: true } };
  const found = [
    await db.contact.findMany(query),
    await db.lead.findMany(query),
    await db.company.findMany(query),
    await db.property.findMany(query),
    await db.deal.findMany(query),
  ].flat();
  const names = new Map(found.map((row) => [row.id, row.name]));
  for (const move of views)
    if (move.undoReport)
      move.undoReport.kept = move.undoReport.kept
        .filter((entry) => names.has(entry.id))
        .map((entry) => ({ ...entry, name: names.get(entry.id)! }));
}

export async function readMoves(by: CrmContext): Promise<MovesView> {
  requireSettings(by, "workspace");
  const db = workspaceDb(by.workspaceId);
  const moves = await db.move.findMany({ include: { files: true }, orderBy: { createdAt: "desc" }, take: 20 });
  const matchings = await db.savedMatching.findMany({ orderBy: { name: "asc" } });
  const pipelines = (await readPipelines(db as unknown as Tx)).filter((pipeline) => !pipeline.archived);
  const views = moves.map(view);
  await addNames(db as unknown as Tx, views);
  return {
    draft: views.find((move) => move.state === "draft") ?? null,
    past: views.filter((move) => move.state !== "draft"),
    matchings: matchings.map(({ id, name, kind }) => ({ id, name, kind: kind as MoveKind })),
    stages: pipelines.flatMap((pipeline) =>
      pipeline.stages.map((stage) => ({ id: stage.id, label: `${pipeline.name}: ${stage.name}` })),
    ),
  };
}

/** Holds the move for the rest of the transaction, so nobody changes files while it runs. */
async function holdDraft(db: Tx, id: string): Promise<Move> {
  await db.$queryRaw`SELECT "id" FROM "Move" WHERE "id" = ${id} FOR UPDATE`;
  const move = await db.move.findFirst({ where: { id } });
  if (!move) throw notFound("This move");
  if (move.state !== "draft") throw conflict("already_done", "This move is already finished.");
  return move;
}

export async function startMove(by: CrmContext): Promise<{ id: string }> {
  requireSettings(by, "workspace");
  const { workspaceId } = by;
  return workspaceTx(workspaceId, async (db) => {
    await db.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId} FOR UPDATE`;
    const open = await db.move.findFirst({ where: { state: "draft" }, select: { id: true } });
    return open ?? db.move.create({ data: { workspaceId, createdById: by.access.userId }, select: { id: true } });
  });
}

export async function changeMove(
  by: CrmContext,
  id: string,
  input: { skipKnown?: boolean; withoutLinks?: boolean; stages?: Record<string, string> },
): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    await holdDraft(db, id);
    await db.move.update({ where: { id }, data: input });
  });
}

export async function dropMove(by: CrmContext, id: string): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    await holdDraft(db, id);
    await db.move.delete({ where: { id } });
  });
}

// ------------------------------------------------------------------------------------------------ Files

/** Plain tables are guessed from their headings; exports of known products only from their description. */
function guess(by: CrmContext, product: Product, kind: MoveKind, headers: string[], rows: string[][]): (string | null)[] {
  if (product !== "table") return knownMatching(product, kind, headers);
  const definition = definitionOfKind(kind);
  const allowed = new Set(fieldsOf(kind));
  const basic = definition ? guessMapping(by, definition, headers) : headers.map(() => null);
  return firstOnly(
    headers.map((heading, index) => {
      if (basic[index] && allowed.has(basic[index])) return basic[index];
      const plain = plainHeading(heading);
      // What nobody fills by hand when adding a record, like the status of a home. Words of another product stay out.
      const later = definition?.fields.find((field) => allowed.has(field.name) && plainHeading(field.name) === plain);
      const fits = ({ options }: { options?: readonly string[] }) =>
        !options ||
        rows.every((row) => !row[index]?.trim() || options.some((one) => plainHeading(one) === plainHeading(row[index])));
      if (later && fits(later)) return later.name;
      return EXTRA[kind].find((field) => plainHeading(field) === plain || ALSO_CALLED[field]?.includes(plain)) ?? null;
    }),
  );
}

function kindOfPlain(headers: string[]): MoveKind {
  const has = (...words: string[]) => headers.some((heading) => words.includes(plainHeading(heading)));
  if (has("dealname", "dealstage", "stage")) return "deals";
  if (has("note", "body", "text")) return "notes";
  if (has("bedrooms", "beds", "propertytype", "listingnumber", "price")) return "properties";
  if (has("companyname", "industry")) return "companies";
  if (has("wants", "budget")) return "leads";
  return "contacts";
}

export async function addFile(by: CrmContext, id: string, file: { name: string; bytes: Uint8Array }): Promise<{ id: string }> {
  requireSettings(by, "workspace");
  const { headers, rows } = await readTable(file.name, file.bytes, MOST_ROWS);
  if (headers.length > 300) throw invalid("This file has more than 300 columns.");
  const known = recognise(headers);
  const product: Product = known?.product ?? "table";
  const kind = known?.kind ?? kindOfPlain(headers);
  const { workspaceId } = by;
  return workspaceTx(
    workspaceId,
    async (db) => {
      await holdDraft(db, id);
      const files = await db.moveFile.findMany({ where: { moveId: id }, select: { total: true } });
      if (files.length >= MOST_FILES) throw invalid(`Add up to ${MOST_FILES} files at once.`);
      if (files.reduce((sum, entry) => sum + entry.total, rows.length) > MOST_ROWS)
        throw invalid(`All files together may have up to ${MOST_ROWS} rows. Move the rest in afterwards.`);
      const data = {
        workspaceId,
        moveId: id,
        kind,
        product,
        fileName: file.name.slice(0, 200),
        headers,
        rows,
        total: rows.length,
      };
      return db.moveFile.create({ data: { ...data, matching: guess(by, product, kind, headers, rows) }, select: { id: true } });
    },
    { timeout: 60_000 },
  );
}

const fileOf = async (db: Tx, moveId: string, id: string): Promise<MoveFile> => {
  const file = await db.moveFile.findFirst({ where: { id, moveId } });
  if (!file) throw notFound("This file");
  return file;
};

function checkMatching(kind: MoveKind, matching: (string | null)[]): void {
  const allowed = new Set(fieldsOf(kind));
  const seen = new Set<string>();
  for (const field of matching) {
    if (!field) continue;
    if (!allowed.has(field)) throw invalid("One of these fields does not exist for this kind of record.");
    if (seen.has(field) && !MANY.has(field)) throw invalid("Two columns point to the same field.");
    seen.add(field);
  }
}

export async function changeFile(
  by: CrmContext,
  moveId: string,
  id: string,
  input: { kind?: MoveKind; matching?: (string | null)[]; matchingId?: string },
): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    await holdDraft(db, moveId);
    const file = await fileOf(db, moveId, id);
    const kind = input.kind ?? (file.kind as MoveKind);
    let matching =
      input.matching ?? (input.kind ? guess(by, file.product as Product, kind, file.headers, file.rows as string[][]) : null);
    if (input.matchingId) {
      const saved = await db.savedMatching.findFirst({ where: { id: input.matchingId, kind } });
      if (!saved) throw notFound("This matching");
      const columns = new Map(
        Object.entries(saved.columns as Record<string, string | null>).map(([heading, field]) => [plainHeading(heading), field]),
      );
      matching = firstOnly(file.headers.map((heading) => columns.get(plainHeading(heading)) ?? null));
    }
    if (!matching) return;
    if (matching.length !== file.headers.length) throw invalid("The columns do not fit this file.");
    checkMatching(kind, matching);
    await db.moveFile.update({ where: { id }, data: { kind, matching } });
  });
}

export async function removeFile(by: CrmContext, moveId: string, id: string): Promise<void> {
  requireSettings(by, "workspace");
  await workspaceTx(by.workspaceId, async (db) => {
    await holdDraft(db, moveId);
    await db.moveFile.deleteMany({ where: { id, moveId } });
  });
}

/** The rows that were not brought in, to correct and add to another move. */
export async function refusedRows(by: CrmContext, moveId: string, id: string): Promise<string> {
  requireSettings(by, "workspace");
  const file = await workspaceDb(by.workspaceId).moveFile.findFirst({
    where: { id, moveId, move: { state: { not: "draft" } } },
  });
  if (!file) throw notFound("This file");
  return [
    csvLine(["row", "reason", ...file.headers]),
    ...(file.rows as RefusedRow[]).map((entry) => csvLine([entry.row, entry.reason, ...entry.cells])),
  ].join("\r\n");
}

// ------------------------------------------------------------------------------------------------ Saved matchings

export type MatchingFile = {
  format: "invizocrm-matching";
  version: 1;
  name: string;
  kind: MoveKind;
  columns: Record<string, string | null>;
};

export async function saveMatching(by: CrmContext, input: Pick<MatchingFile, "name" | "kind" | "columns">): Promise<void> {
  requireSettings(by, "workspace");
  const { workspaceId } = by;
  const { name, kind, columns } = input;
  checkMatching(kind, Object.values(columns));
  await workspaceDb(workspaceId).savedMatching.upsert({
    where: { workspaceId_kind_name: { workspaceId, kind, name } },
    create: { workspaceId, name, kind, columns },
    update: { columns },
  });
}

export async function readMatching(by: CrmContext, id: string): Promise<MatchingFile> {
  requireSettings(by, "workspace");
  const found = await workspaceDb(by.workspaceId).savedMatching.findFirst({ where: { id } });
  if (!found) throw notFound("This matching");
  const columns = found.columns as Record<string, string | null>;
  return { format: "invizocrm-matching", version: 1, name: found.name, kind: found.kind as MoveKind, columns };
}

export async function removeMatching(by: CrmContext, id: string): Promise<void> {
  requireSettings(by, "workspace");
  const { count } = await workspaceDb(by.workspaceId).savedMatching.deleteMany({ where: { id } });
  if (!count) throw notFound();
}

// ------------------------------------------------------------------------------------------------ Trial and move

const settingsOf = (move: Move) => ({
  ...{ skipKnown: move.skipKnown, withoutLinks: move.withoutLinks, stages: move.stages as Record<string, string> },
});

export async function tryMove(by: CrmContext, id: string): Promise<MoveReport> {
  requireSettings(by, "workspace");
  return workspaceTx(
    by.workspaceId,
    async (db) => {
      const move = await holdDraft(db, id);
      const files = await db.moveFile.findMany({ where: { moveId: id }, orderBy: { createdAt: "asc" } });
      if (!files.length) throw invalid("Add a file first.");
      return (await planMove(db, by, files, settingsOf(move))).report;
    },
    { timeout: 120_000 },
  );
}

/** Writes everything or nothing. No rule, webhook, message or notification is started by it. */
export async function runMove(by: CrmContext, id: string): Promise<MoveReport> {
  requireSettings(by, "workspace");
  return workspaceTx(
    by.workspaceId,
    async (db) => {
      const move = await holdDraft(db, id);
      const files = await db.moveFile.findMany({ where: { moveId: id }, orderBy: { createdAt: "asc" } });
      if (!files.length) throw invalid("Add a file first.");
      const now = new Date();
      const plan = await planMove(db, by, files, settingsOf(move), now);
      const { report } = plan;
      if (report.missingTotal && !move.withoutLinks)
        throw conflict("links_missing", "Some records point to something that is not in the files. Decide about them first.");
      if (!plan.records.length && !plan.notes.length && !plan.people.length) throw invalid("There is nothing to bring in.");
      await write(db, by, id, plan, now);
      for (const file of files) {
        const rows = file.rows as string[][];
        const left = plan.refused
          .filter((entry) => entry.fileId === file.id)
          .map(({ row, reason }) => ({ row, reason, cells: rows[row - 2] }));
        await db.moveFile.update({ where: { id: file.id }, data: { rows: left } });
      }
      // The report stays for good, so it keeps numbers and no names.
      const kept: MoveReport = { ...report, refused: [], missing: [] };
      await db.move.update({
        where: { id },
        data: { state: "done", doneAt: now, report: kept as unknown as Prisma.InputJsonValue },
      });
      await recordChange(
        db,
        by.workspaceId,
        by.actor,
        "moved_in",
        {
          type: "move",
          id,
          label: files
            .map((file) => file.fileName)
            .join(", ")
            .slice(0, 200),
        },
        Object.fromEntries(report.kinds.map(({ kind, create }) => [kind, { from: null, to: create }])),
      );
      return report;
    },
    { timeout: 300_000 },
  );
}

const PART: Record<string, string> = { buyer: "buyer", seller: "seller", landlord: "landlord", tenant: "tenant" };

async function write(db: Tx, by: CrmContext, moveId: string, plan: Plan, now: Date): Promise<void> {
  const { workspaceId, actor } = by;
  const made: Prisma.MoveRecordCreateManyInput[] = [];
  const notes: Prisma.NoteCreateManyInput[] = [];
  const history: Prisma.ChangeEntryCreateManyInput[] = [];
  for (const kind of MOVE_KINDS) {
    const definition = definitionOfKind(kind);
    const records = plan.records.filter((record) => record.kind === kind);
    if (!definition || !records.length) continue;
    const table = db[definition.model] as unknown as { createMany: (args: object) => Promise<unknown> };
    await table.createMany({ data: records.map((record) => record.values) });
    for (const { values, oldId, product, kept } of records) {
      const subject = { recordType: definition.type, recordId: values.id };
      made.push({ workspaceId, moveId, product, oldId, ...subject });
      if (kept)
        notes.push({
          id: newId(),
          workspaceId,
          ...subject,
          authorId: actor.id,
          authorName: actor.name,
          text: kept,
          createdAt: now,
        });
      history.push({
        ...{ workspaceId, actorKind: actor.kind, actorId: actor.id, actorName: actor.name, action: "imported" },
        ...{ ...subject, recordLabel: String(values.name).slice(0, 200) },
      });
    }
  }
  const deals = plan.records.filter((record) => record.contactIds.length);
  if (deals.length) {
    const people = await db.contact.findMany({
      where: { id: { in: [...new Set(deals.flatMap((deal) => deal.contactIds))] } },
      select: { id: true, types: true },
    });
    const parts = new Map(people.map((person) => [person.id, person.types.map((type) => PART[type]).find(Boolean) ?? "buyer"]));
    await db.dealContact.createMany({
      data: deals.flatMap((deal) =>
        [...new Set(deal.contactIds)].map((contactId) => ({
          ...{ workspaceId, dealId: deal.values.id, contactId, part: parts.get(contactId) ?? "buyer" },
        })),
      ),
    });
  }
  for (const note of plan.notes) notes.push({ id: newId(), workspaceId, authorId: null, ...note });
  await db.note.createMany({ data: notes });
  for (const note of notes) made.push({ workspaceId, moveId, product: "table", recordType: "note", recordId: note.id! });
  await db.changeEntry.createMany({ data: history });
  made.push(...(await writePermissions(db, by, moveId, plan.people, now)));
  await db.moveRecord.createMany({ data: made });
}

/** A "no" is taken over at once and also holds for people who were here before. A "yes" only with its wording and day. */
async function writePermissions(db: Tx, by: CrmContext, moveId: string, people: Permission[], now: Date) {
  const { workspaceId } = by;
  const consents: Prisma.ConsentCreateManyInput[] = [];
  const blocks: Prisma.BlockedAddressCreateManyInput[] = [];
  const made: Prisma.MoveRecordCreateManyInput[] = [];
  const known = await db.blockedAddress.findMany({ where: { channel: "EMAIL" }, select: { value: true } });
  const blocked = new Set([
    ...known.map((entry) => entry.value),
    ...people.filter((person) => person.optOutEmail).flatMap((person) => person.addresses.email),
  ]);
  for (const person of people) {
    const base = { workspaceId, recordType: definitionOfKind(person.kind)!.type, recordId: person.id, source: "import" };
    const refuse = (channel: "EMAIL" | "CALL" | "AI_CALL" | "TEXT" | "WHATSAPP", addresses: string[]) => {
      consents.push({ ...base, channel, allowed: false, byName: by.actor.name, createdAt: now });
      blocks.push(...addresses.map((value) => ({ workspaceId, channel, value })));
    };
    if (person.optOutEmail) refuse("EMAIL", person.addresses.email);
    if (person.optOutCalls)
      for (const channel of ["CALL", "AI_CALL", "TEXT", "WHATSAPP"] as const) refuse(channel, person.addresses.phone);
    const { email } = person.addresses;
    if (!person.agreed || !email.length || email.some((address) => blocked.has(address))) continue;
    const id = newId();
    const { wording, on } = person.agreed;
    consents.push({ ...base, id, channel: "EMAIL", allowed: true, wording, byName: by.actor.name, createdAt: on });
    made.push({ workspaceId, moveId, product: "table", recordType: "consent", recordId: id });
  }
  await db.consent.createMany({ data: consents });
  await db.blockedAddress.createMany({ data: blocks, skipDuplicates: true });
  return made;
}

// ------------------------------------------------------------------------------------------------ Undo

const RECORDS = ["deal", "property", "lead", "contact", "company"] as const;
type RecordType = (typeof RECORDS)[number];

/** Takes back what the move created. A record somebody worked with since stays, with what it needs. */
export async function undoMove(by: CrmContext, id: string): Promise<UndoReport> {
  requireSettings(by, "workspace");
  return workspaceTx(
    by.workspaceId,
    async (db) => {
      await db.$queryRaw`SELECT "id" FROM "Move" WHERE "id" = ${id} FOR UPDATE`;
      const move = await db.move.findFirst({ where: { id } });
      if (!move) throw notFound("This move");
      if (move.state !== "done") throw conflict("not_done", "There is nothing to undo.");
      if (Date.now() - +move.doneAt! > UNDO_DAYS * DAY)
        throw conflict("too_late", `A move can be undone for ${UNDO_DAYS} days. This one is older.`);
      const made = await db.moveRecord.findMany({ where: { moveId: id } });
      const idsOf = (type: string) => made.filter((entry) => entry.recordType === type).map((entry) => entry.recordId);
      const ours = { notes: idsOf("note"), consents: idsOf("consent") };
      const ids = Object.fromEntries(RECORDS.map((type) => [type, idsOf(type)])) as Record<RecordType, string[]>;
      const rows = {
        deal: await db.deal.findMany({ where: { id: { in: ids.deal } }, include: { contacts: true } }),
        property: await db.property.findMany({ where: { id: { in: ids.property } } }),
        lead: await db.lead.findMany({ where: { id: { in: ids.lead } } }),
        contact: await db.contact.findMany({ where: { id: { in: ids.contact } } }),
        company: await db.company.findMany({ where: { id: { in: ids.company } } }),
      };
      const keep = await attached(db, ids, ours.notes, move.doneAt!);
      for (const type of RECORDS) for (const row of rows[type]) if (+row.updatedAt !== +row.createdAt) keep.add(row.id);
      // In this order one pass is enough: deals point to homes and people, homes to people, people to companies.
      for (const deal of rows.deal.filter((row) => keep.has(row.id)))
        for (const other of [deal.propertyId, ...deal.contacts.map((entry) => entry.contactId)]) if (other) keep.add(other);
      for (const home of rows.property) if (keep.has(home.id)) home.ownerIds.forEach((other) => keep.add(other));
      for (const person of rows.contact) if (keep.has(person.id)) person.companyIds.forEach((other) => keep.add(other));

      const report: UndoReport = { removed: 0, kept: [] };
      const gone: string[] = [];
      for (const type of RECORDS)
        for (const row of rows[type]) {
          if (keep.has(row.id)) report.kept.push({ type, id: row.id, name: row.name });
          else gone.push(row.id);
        }
      const keptIds = report.kept.map((entry) => entry.id);
      await db.note.deleteMany({
        where: { OR: [{ recordId: { in: gone } }, { id: { in: ours.notes }, recordId: { notIn: keptIds } }] },
      });
      await db.consent.deleteMany({
        where: { OR: [{ recordId: { in: gone } }, { id: { in: ours.consents }, recordId: { notIn: keptIds } }] },
      });
      const where = { id: { in: gone } };
      for (const table of [db.deal, db.property, db.lead, db.contact, db.company] as unknown as {
        deleteMany: (args: object) => Promise<{ count: number }>;
      }[])
        report.removed += (await table.deleteMany({ where })).count;
      // Names in the list of kept records are read again when it is shown, so that none is stored twice.
      const stored = { ...report, kept: report.kept.map((entry) => ({ ...entry, name: "" })) };
      await db.move.update({
        where: { id },
        data: { state: "undone", undoneAt: new Date(), report: { ...(move.report as object), undo: stored } },
      });
      const files = await db.moveFile.findMany({ where: { moveId: id }, select: { fileName: true } });
      await recordChange(
        db,
        by.workspaceId,
        by.actor,
        "move_undone",
        {
          type: "move",
          id,
          label:
            files
              .map((file) => file.fileName)
              .join(", ")
              .slice(0, 200) || "files",
        },
        { removed: { from: null, to: report.removed }, kept: { from: null, to: report.kept.length } },
      );
      return report;
    },
    { timeout: 300_000 },
  );
}

/** Records of the move that something hangs on which the move did not bring. */
async function attached(db: Tx, ids: Record<RecordType, string[]>, notes: string[], doneAt: Date): Promise<Set<string>> {
  const keep = new Set<string>();
  const add = (found: (string | null | undefined)[]) => found.forEach((id) => id && keep.add(id));
  const all = RECORDS.flatMap((type) => ids[type]);
  const on = { recordId: { in: all } };
  const select = { recordId: true };
  add((await db.note.findMany({ where: { ...on, id: { notIn: notes } }, select })).map((row) => row.recordId));
  add((await db.consent.findMany({ where: { ...on, createdAt: { gt: doneAt } }, select })).map((row) => row.recordId));
  add((await db.task.findMany({ where: on, select })).map((row) => row.recordId));
  add((await db.callLog.findMany({ where: on, select })).map((row) => row.recordId));
  add((await db.file.findMany({ where: on, select })).map((row) => row.recordId));
  add((await db.outboxMessage.findMany({ where: on, select })).map((row) => row.recordId));

  const contact = { in: ids.contact };
  const lead = { in: ids.lead };
  const property = { in: ids.property };
  const deal = { in: ids.deal };
  const linked = { OR: [{ contactId: contact }, { leadId: lead }, { propertyId: property }] };
  const events = await db.event.findMany({
    where: { OR: [{ contactIds: { hasSome: ids.contact } }, { leadId: lead }, { propertyId: property }, { dealId: deal }] },
    select: { contactIds: true, leadId: true, propertyId: true, dealId: true },
  });
  for (const row of events) add([...row.contactIds, row.leadId, row.propertyId, row.dealId]);
  const both = { contactId: true, leadId: true, propertyId: true };
  for (const row of await db.supportTicket.findMany({ where: linked, select: both })) add(Object.values(row));
  for (const row of await db.callbackRequest.findMany({ where: linked, select: both })) add(Object.values(row));
  add((await db.request.findMany({ where: { contactId: contact }, select: { contactId: true } })).map((row) => row.contactId));
  add((await db.enquiry.findMany({ where: { leadId: lead }, select: { leadId: true } })).map((row) => row.leadId));
  const links = { where: { OR: [{ leadId: lead }, { propertyId: property }] }, select: { leadId: true, propertyId: true } };
  for (const row of await db.bookingLink.findMany(links)) add(Object.values(row));
  add(
    (await db.propertyPhoto.findMany({ where: { propertyId: property }, select: { propertyId: true } })).map(
      (row) => row.propertyId,
    ),
  );
  add(
    (await db.listingItem.findMany({ where: { propertyId: property }, select: { propertyId: true } })).map(
      (row) => row.propertyId,
    ),
  );
  add((await db.commission.findMany({ where: { dealId: deal }, select: { dealId: true } })).map((row) => row.dealId));
  const offers = { where: { OR: [{ dealId: deal }, { contactId: contact }] }, select: { dealId: true, contactId: true } };
  for (const row of await db.offer.findMany(offers)) add(Object.values(row));

  // Records of somebody else that point to one of these.
  const others = { id: { notIn: all } };
  const parts = { where: { contactId: contact, dealId: { notIn: ids.deal } }, select: { contactId: true } };
  add((await db.dealContact.findMany(parts)).map((row) => row.contactId));
  add(
    (await db.deal.findMany({ where: { ...others, propertyId: property }, select: { propertyId: true } })).map(
      (row) => row.propertyId,
    ),
  );
  const leads = await db.lead.findMany({
    where: { ...others, OR: [{ contactId: contact }, { propertyId: property }] },
    select: { contactId: true, propertyId: true },
  });
  for (const row of leads) add(Object.values(row));
  const homes = await db.property.findMany({
    where: { ...others, ownerIds: { hasSome: ids.contact } },
    select: { ownerIds: true },
  });
  add(homes.flatMap((row) => row.ownerIds));
  const people = await db.contact.findMany({
    where: { ...others, companyIds: { hasSome: ids.company } },
    select: { companyIds: true },
  });
  add(people.flatMap((row) => row.companyIds));
  return keep;
}

/** Every day: files of finished moves and drafts nobody finished do not stay. */
export async function clearMoves(now = new Date()): Promise<void> {
  const before = new Date(+now - UNDO_DAYS * DAY);
  await systemDb().move.deleteMany({ where: { state: "draft", createdAt: { lt: before } } });
  await systemDb().moveFile.deleteMany({ where: { move: { doneAt: { lt: before } } } });
}
