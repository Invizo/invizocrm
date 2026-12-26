import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { systemDb, type Tx } from "@/lib/db";
import { deleteObjects, putObject } from "@/lib/files/storage";
import { EXPORT_FORMAT, tableOf } from "@/lib/operations/export";
import { columnsOf, exportTables, modelOf, selfColumns } from "@/lib/operations/tables";
import { readTar } from "@/lib/operations/tar";

type Row = Record<string, unknown>;
type Person = { id: string; name: string; email: string; locale: string | null };
export type Loaded = { workspaceId: string; name: string; counts: Record<string, number>; newPeople: string[] };

/** A null inside a JSON column has to be named, or the database client refuses the row. */
function forDatabase(model: string, row: Row): Row {
  const out: Row = {};
  for (const field of columnsOf(modelOf(model))) {
    if (!(field.name in row)) continue;
    const value = row[field.name];
    out[field.name] = field.type === "Json" && value === null ? (field.isRequired ? Prisma.JsonNull : Prisma.DbNull) : value;
  }
  return out;
}

/**
 * Writes the export of one workspace into this installation: all of it or, after any error, nothing. People who have
 * an account here under the same email keep it; the others are created and choose a password from the sign-in page.
 * Sending starts paused, because the other installation may still be running.
 */
export async function loadWorkspace(source: AsyncIterable<Uint8Array>): Promise<Loaded> {
  const stored: { PUBLIC: string[]; PRIVATE: string[] } = { PUBLIC: [], PRIVATE: [] };
  const order = exportTables().map((model) => model.name);
  try {
    return await systemDb().$transaction(
      async (db) => {
        const counts: Record<string, number> = {};
        const newPeople: string[] = [];
        /** Ids of people who already have an account here. They appear in many places, also inside texts. */
        const swaps: [string, string][] = [];
        const websites = new Map<number, number>();
        const later: { model: string; id: unknown; data: Row }[] = [];
        let workspace: Row | null = null;
        let last = 0;
        const parse = (text: string) => JSON.parse(swaps.reduce((all, [from, to]) => all.replaceAll(from, to), text)) as Row;

        for await (const { name, body } of readTar(source)) {
          if (name === "export.json") {
            const about = JSON.parse(body.toString()) as { format: number; version: string };
            if (about.format > EXPORT_FORMAT)
              throw new Error(`This export was made by a newer InvizoCRM (${about.version}). Update this installation first.`);
          } else if (name === "workspace.json") {
            workspace = JSON.parse(body.toString()) as Row;
            if (await db.workspace.findUnique({ where: { id: String(workspace.id) } }))
              throw new Error("This workspace is already here. Nothing was changed.");
          } else if (name === "people.json") {
            if (!workspace) throw new Error("This is not an export of InvizoCRM.");
            for (const { id, name: called, email, locale } of JSON.parse(body.toString()) as Person[]) {
              const known = await db.user.findUnique({ where: { email }, select: { id: true } });
              if (known && known.id !== id) swaps.push([id, known.id]);
              if (known) continue;
              await db.user.create({ data: { id, name: called, email, locale, emailVerified: true } });
              newPeople.push(email);
            }
            const taken = await db.workspace.findUnique({ where: { slug: String(workspace.slug) } });
            await db.workspace.create({
              data: forDatabase("Workspace", {
                ...parse(JSON.stringify(workspace)),
                ...{ sendingPausedAt: new Date(), aiConsentAt: null, aiConsentById: null },
                ...(taken && { slug: `${workspace.slug}-${randomBytes(3).toString("hex")}` }),
              }) as Prisma.WorkspaceUncheckedCreateInput,
            });
          } else if (name.startsWith("records/")) {
            const model = name.split("/")[1];
            const place = order.indexOf(model);
            if (!workspace || place < 0 || place < last) throw new Error(`The part ${name} does not belong here.`);
            last = place;
            const rows = body.toString().split("\n").filter(Boolean).map(parse);
            counts[model] =
              (counts[model] ?? 0) + (await write(db, model, rows, { workspaceId: String(workspace.id), websites, later }));
          } else if (name.startsWith("files/")) {
            const [, area, ...rest] = name.split("/");
            const key = rest.join("/");
            const visibility = area === "public" ? "PUBLIC" : "PRIVATE";
            if (!/^[\w./-]+$/.test(key) || key.includes(".."))
              throw new Error(`The file ${name} has a name that is not allowed.`);
            const file = await db.file.findUnique({ where: { key }, select: { mime: true } });
            await putObject(
              visibility,
              key,
              body,
              visibility === "PUBLIC" ? "image/webp" : (file?.mime ?? "application/octet-stream"),
            );
            stored[visibility].push(key);
            counts.files = (counts.files ?? 0) + 1;
          } else if (name === "counts.json") {
            for (const { model, id, data } of later)
              await (db as unknown as Record<string, { update(args: object): Promise<unknown> }>)[
                model[0].toLowerCase() + model.slice(1)
              ].update({ where: { id }, data });
            const told = JSON.parse(body.toString()) as Record<string, number>;
            const wrong = Object.keys(told).filter((key) => told[key] !== (counts[key] ?? 0));
            if (wrong.length)
              throw new Error(
                `The numbers do not match: ${wrong.map((key) => `${key} ${counts[key] ?? 0} of ${told[key]}`).join(", ")}.`,
              );
            return { workspaceId: String(workspace?.id), name: String(workspace?.name), counts: told, newPeople };
          }
        }
        throw new Error("This is not a complete export of InvizoCRM.");
      },
      { timeout: 6 * 3_600_000, maxWait: 30_000 },
    );
  } catch (error) {
    await Promise.all([deleteObjects("PUBLIC", stored.PUBLIC), deleteObjects("PRIVATE", stored.PRIVATE)]).catch(() => {});
    throw error;
  }
}

type Known = {
  workspaceId: string;
  websites: Map<number, number>;
  later: { model: string; id: unknown; data: Row }[];
};

async function write(db: Tx, model: string, rows: Row[], { workspaceId, websites, later }: Known): Promise<number> {
  if (rows.some((row) => row.workspaceId !== workspaceId)) throw new Error("The export holds rows of another workspace.");
  if (model === "Website") {
    // Websites are numbered per installation, so they get the next free numbers here.
    for (const { id, ...row } of rows) {
      const made = await db.website.create({ data: forDatabase(model, row) as Prisma.WebsiteUncheckedCreateInput });
      websites.set(Number(id), made.id);
    }
    return rows.length;
  }
  const self = selfColumns(modelOf(model));
  const data = rows.map((row) => {
    const next = { ...row };
    if (typeof row.websiteId === "number") {
      const known = websites.get(row.websiteId);
      if (known === undefined) throw new Error(`A row of ${model} belongs to a website that is not in the export.`);
      next.websiteId = known;
    }
    for (const column of self)
      if (row[column] != null) {
        later.push({ model, id: row.id, data: { [column]: row[column] } });
        delete next[column];
      }
    return forDatabase(model, next);
  });
  await (tableOf(db, model) as unknown as { createMany(args: object): Promise<unknown> }).createMany({ data });
  return rows.length;
}
