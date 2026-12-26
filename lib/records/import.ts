import { randomUUID } from "node:crypto";
import readExcel from "read-excel-file/node";
import { mayCreate, permission } from "@/lib/access/permissions";
import { workspaceDb, workspaceTx } from "@/lib/db";
import { recordChange } from "@/lib/history/record";
import { conflict, forbidden, invalid, notFound } from "@/lib/http/errors";
import { csvLine } from "@/lib/records/csv";
import { DEFINITIONS, type RecordDefinition } from "@/lib/records/definitions";
import { findDuplicates } from "@/lib/records/duplicates";
import { mayWrite, type By, type Row } from "@/lib/records/engine";
import { checkRecord } from "@/lib/records/values";

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5_000;

type RefusedRow = { row: number; reason: string; cells: string[] };

/** CSV with commas, semicolons or tabs, quoted cells and line breaks inside quotes. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const first = clean.slice(0, clean.search(/\r?\n|$/));
  const mark = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i += 1) {
    const char = clean[i];
    if (quoted) {
      if (char === '"' && clean[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === mark) {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      rows.push([...row, cell.replace(/\r$/, "")]);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((entry) => entry.some((value) => value.trim()));
}

export async function readTable(
  name: string,
  bytes: Uint8Array,
  most = MAX_IMPORT_ROWS,
): Promise<{ headers: string[]; rows: string[][] }> {
  if (bytes.length > MAX_IMPORT_BYTES) throw invalid("This file is larger than 10 MB. Split it and import the parts.");
  let table: string[][];
  try {
    if (/\.xlsx$/i.test(name)) {
      const sheet = (await readExcel(Buffer.from(bytes))) as unknown[];
      const cells = (Array.isArray(sheet[0]) ? sheet : (sheet[0] as { data: unknown[][] }).data) as unknown[][];
      table = cells.map((row) =>
        row.map((cell) => (cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell ?? "").trim())),
      );
    } else table = parseCsv(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw invalid("This file could not be read. Save it as CSV (UTF-8) or as an Excel file (.xlsx).");
  }
  const [headers, ...rows] = table.filter((row) => row.some(Boolean));
  if (!headers || !rows.length) throw invalid("This file has no rows under its first line.");
  if (rows.length > most) throw invalid(`Import up to ${most} rows at once.`);
  return { headers: headers.map((header) => header.trim()), rows };
}

const ALSO: Record<string, string[]> = {
  name: ["full name", "contact", "client", "company name", "deal name", "property name"],
  phone: ["phone number", "mobile", "telephone", "tel"],
  phones: ["phone", "phone number", "mobile", "telephone", "tel"],
  email: ["e-mail", "email address", "mail"],
  emails: ["email", "e-mail", "email address", "mail"],
  message: ["notes", "comment"],
  wants: ["interest", "looking to"],
  types: ["type"],
  type: ["property type", "kind"],
  bedrooms: ["beds", "bed", "br"],
  bathrooms: ["baths", "bath", "ba"],
  interiorSize: ["size", "living area", "sq ft", "sqft", "square feet", "square meters", "m2"],
  lotSize: ["lot", "plot size", "land size"],
  postalCode: ["zip", "zip code", "postcode"],
  listingNumber: ["mls", "mls number", "reference", "ref"],
  yearBuilt: ["year", "built"],
};
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
/** Without spaces, so that "Year built" is the field yearBuilt. */
const joined = (text: string) => plain(text).replace(/ /g, "");

export const importFields = (by: Pick<By, "access">, definition: RecordDefinition) =>
  definition.fields.filter(
    (field) => !field.readOnly && !field.later && !field.target && mayWrite(by.access, definition, field.name),
  );

/** Guesses which column holds which field from its heading. Null leaves the column out. */
export function guessMapping(by: Pick<By, "access">, definition: RecordDefinition, headers: string[]): (string | null)[] {
  const free = importFields(by, definition).map((field) => field.name);
  return headers.map((header) => {
    const found = free.find(
      (name) => joined(name) === joined(header) || ALSO[name]?.some((other) => joined(other) === joined(header)),
    );
    if (found) free.splice(free.indexOf(found), 1);
    return found ?? null;
  });
}

type Plan = { ready: Record<string, unknown>[]; refused: RefusedRow[]; duplicates: number };

const choice = (options: readonly string[], typed: string) => options.find((option) => plain(option) === plain(typed)) ?? typed;

async function plan(
  by: By,
  definition: RecordDefinition,
  rows: string[][],
  mapping: (string | null)[],
  skipDuplicates: boolean,
): Promise<Plan> {
  const fields = importFields(by, definition);
  const used = mapping.filter((name): name is string => Boolean(name));
  if (new Set(used).size !== used.length) throw invalid("Two columns point to the same field.");
  if (!used.every((name) => fields.some((field) => field.name === name))) throw forbidden("You cannot fill one of these fields.");
  if (!used.includes("name")) throw invalid("Choose the column that holds the name.");
  const result: Plan = { ready: [], refused: [], duplicates: 0 };
  const seen = new Set<string>();
  const db = workspaceDb(by.workspaceId);
  for (const [index, cells] of rows.entries()) {
    const input: Record<string, unknown> = {};
    mapping.forEach((name, column) => {
      const field = fields.find((entry) => entry.name === name);
      const cell = (cells[column] ?? "").trim();
      if (!field || !cell) return;
      if (field.options)
        input[field.name] =
          field.kind === "multi" ? cell.split(/[,;]/).map((part) => choice(field.options!, part)) : choice(field.options, cell);
      else input[field.name] = cell;
    });
    const { values, errors } = checkRecord(definition, input, by.workspace.country);
    // The heading and the first row make row 2 of the sheet.
    const row = index + 2;
    const problems = Object.values(errors);
    if (!("name" in input)) problems.unshift("The name is missing.");
    if (problems.length) {
      result.refused.push({ row, reason: [...new Set(problems)].join(" "), cells });
      continue;
    }
    const keys = [
      values.email,
      values.phone,
      ...((values.emails as string[]) ?? []),
      ...((values.phones as string[]) ?? []),
    ].filter((value): value is string => Boolean(value));
    const again =
      keys.some((key) => seen.has(key)) ||
      (keys.length > 0 &&
        definition.type !== "company" &&
        (await findDuplicates(by, { emails: keys, phones: keys }, db)).length > 0);
    if (again) {
      result.duplicates += 1;
      if (skipDuplicates) {
        result.refused.push({ row, reason: "This email or phone number is already known.", cells });
        continue;
      }
    }
    keys.forEach((key) => seen.add(key));
    for (const [field, value] of Object.entries(values)) if (value === null) delete values[field];
    result.ready.push(values);
  }
  return result;
}

function assertMayImport(by: By, definition: RecordDefinition): void {
  if (definition.noImport) throw notFound("This page");
  if (!permission(by.access, "import") || !mayCreate(by.access, definition.type)) throw forbidden();
}

export async function previewImport(
  by: By,
  definition: RecordDefinition,
  file: { name: string; bytes: Uint8Array },
  mapping?: (string | null)[],
) {
  assertMayImport(by, definition);
  const { headers, rows } = await readTable(file.name, file.bytes);
  const columns = mapping?.length === headers.length ? mapping : guessMapping(by, definition, headers);
  const base = { headers, mapping: columns, sample: rows.slice(0, 5), total: rows.length };
  // Without a name column there is nothing to check yet.
  if (!columns.includes("name")) return { ...base, ready: 0, duplicates: 0, refused: [] as RefusedRow[], refusedTotal: 0 };
  const { ready, refused, duplicates } = await plan(by, definition, rows, columns, false);
  return { ...base, ready: ready.length, duplicates, refused: refused.slice(0, 20), refusedTotal: refused.length };
}

export async function runImport(
  by: By,
  definition: RecordDefinition,
  file: { name: string; bytes: Uint8Array },
  mapping: (string | null)[],
  skipDuplicates: boolean,
): Promise<{ id: string; created: number; refused: number }> {
  assertMayImport(by, definition);
  const { headers, rows } = await readTable(file.name, file.bytes);
  const { ready, refused } = await plan(by, definition, rows, mapping, skipDuplicates);
  const { workspaceId } = by;
  return workspaceTx(
    workspaceId,
    async (db) => {
      const run = await db.import.create({
        data: {
          workspaceId,
          recordType: definition.type,
          fileName: file.name.slice(0, 200),
          createdById: by.access.userId,
          created: ready.length,
          headers,
          refused,
        },
      });
      // Both times equal, so a later change to the record is recognised when the import is undone.
      const now = new Date();
      const records = ready.map((values) => ({
        ...(definition.type === "property" && { currency: by.workspace.currency }),
        ...values,
        id: `i${randomUUID().replace(/-/g, "")}`,
        workspaceId,
        importId: run.id,
        assignedToId: by.access.userId,
        createdById: by.access.userId,
        teamIds: by.defaultTeamId ? [by.defaultTeamId] : [],
        createdAt: now,
        updatedAt: now,
      }));
      await (db[definition.model] as unknown as { createMany: (args: object) => Promise<unknown> }).createMany({ data: records });
      await db.changeEntry.createMany({
        data: records.map((record) => ({
          workspaceId,
          actorKind: by.actor.kind,
          actorId: by.actor.id,
          actorName: by.actor.name,
          action: "imported",
          recordType: definition.type,
          recordId: record.id,
          recordLabel: String((record as unknown as Row).name).slice(0, 200),
        })),
      });
      return { id: run.id, created: ready.length, refused: refused.length };
    },
    { timeout: 120_000 },
  );
}

export type ImportRow = {
  id: string;
  recordType: string;
  fileName: string;
  created: number;
  refused: number;
  at: string;
  undoneAt: string | null;
};

const mine = (by: By) => (by.access.admin ? {} : { createdById: by.access.userId });

export async function listImports(by: By): Promise<ImportRow[]> {
  if (!permission(by.access, "import")) throw forbidden();
  const found = await workspaceDb(by.workspaceId).import.findMany({ where: mine(by), orderBy: { createdAt: "desc" }, take: 50 });
  return found.map((entry) => ({
    id: entry.id,
    recordType: entry.recordType,
    fileName: entry.fileName,
    created: entry.created,
    refused: (entry.refused as RefusedRow[]).length,
    at: entry.createdAt.toISOString(),
    undoneAt: entry.undoneAt?.toISOString() ?? null,
  }));
}

async function findImport(by: By, id: string) {
  if (!permission(by.access, "import")) throw forbidden();
  const found = await workspaceDb(by.workspaceId).import.findFirst({ where: { id, ...mine(by) } });
  if (!found) throw notFound("This import");
  return found;
}

/** The refused rows as a CSV that can be corrected and imported again, with the reason in front. */
export async function refusedCsv(by: By, id: string): Promise<string> {
  const { headers, refused } = await findImport(by, id);
  return [
    csvLine(["row", "reason", ...headers]),
    ...(refused as RefusedRow[]).map((entry) => csvLine([entry.row, entry.reason, ...entry.cells])),
  ].join("\r\n");
}

/** Removes what the import created. Records changed since stay, and are listed. */
export async function undoImport(by: By, id: string): Promise<{ removed: number; kept: { id: string; name: string }[] }> {
  const run = await findImport(by, id);
  if (run.undoneAt) throw conflict("already_undone", "This import was already undone.");
  const definition = Object.values(DEFINITIONS).find((entry) => entry.type === run.recordType)!;
  return workspaceTx(
    by.workspaceId,
    async (db) => {
      const table = db[definition.model] as unknown as {
        findMany: (args: object) => Promise<Row[]>;
        deleteMany: (args: object) => Promise<{ count: number }>;
      };
      const rows = await table.findMany({ where: { importId: id } });
      const noted = new Set(
        (
          await db.note.findMany({
            where: { recordType: definition.type, recordId: { in: rows.map((row) => row.id) } },
            select: { recordId: true },
          })
        ).map((note) => note.recordId),
      );
      const kept = rows.filter((row) => row.updatedAt.getTime() !== row.createdAt.getTime() || noted.has(row.id));
      const gone = rows.filter((row) => !kept.includes(row)).map((row) => row.id);
      const { count } = await table.deleteMany({ where: { id: { in: gone } } });
      await db.import.update({ where: { id }, data: { undoneAt: new Date() } });
      await recordChange(
        db,
        by.workspaceId,
        by.actor,
        "import_undone",
        { type: definition.type, id, label: run.fileName },
        { removed: { from: null, to: count }, kept: { from: null, to: kept.length } },
      );
      return { removed: count, kept: kept.map(({ id: recordId, name }) => ({ id: recordId, name })) };
    },
    { timeout: 60_000 },
  );
}
