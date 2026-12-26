import type { File } from "@prisma/client";
import type { CrmContext } from "@/lib/access/context";
import { workspaceDb, workspaceTx, type Tx } from "@/lib/db";
import { getObject } from "@/lib/files/storage";
import { recordChange } from "@/lib/history/record";
import { forbidden } from "@/lib/http/errors";
import { columnsOf, delegateOf, exportTables, leftBehind, secretsOf } from "@/lib/operations/tables";
import { tarEnd, tarFile } from "@/lib/operations/tar";
import { filesOf } from "@/lib/support/attachments";
import { APP_VERSION } from "@/lib/version";

/** The number of this format. A reader refuses a higher one. */
export const EXPORT_FORMAT = 1;
const ROWS = 500;
/** What still waits to leave belongs to this installation only: another one would send it a second time. */
const ONLY: Record<string, object> = {
  OutboxMessage: { status: { in: ["SENT", "DELIVERED", "FAILED", "UNKNOWN", "SKIPPED", "CANCELLED"] } },
};

type Rows = { findMany(args: object): Promise<Record<string, unknown>[]>; count(args: object): Promise<number> };
export const tableOf = (db: unknown, model: string) => (db as Record<string, Rows>)[delegateOf(model)];

const README = (name: string, left: string[]) => `${name}

This is a complete copy of one InvizoCRM workspace.

records/   One folder per kind of record. Each file is JSON Lines: one record per line, readable with any text
           editor or spreadsheet import. Dates are UTC.
files/     Photos, documents and pictures from conversations, named by the "key" that the records use.
counts.json  How many of each there are, to compare after loading.

Load it into another installation:

  pnpm workspace:load this-file.tar.gz

Not included, because they hold keys or belong to one installation: passwords, sessions, keys of outside
services, connections and logs of technical calls. Set those up again after loading.
Left out: ${left.join(", ")}.
`;

/** Written part by part while it is read, so a large workspace needs no room on the server. */
export async function* exportWorkspace(workspaceId: string): AsyncGenerator<Uint8Array> {
  const db = workspaceDb(workspaceId);
  const { sendingPausedAt: _paused, ...workspace } = await db.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  const people = await db.user.findMany({
    where: { memberships: { some: { workspaceId } } },
    select: { id: true, name: true, email: true, locale: true, createdAt: true },
  });
  const counts: Record<string, number> = {};
  const about = { format: EXPORT_FORMAT, version: APP_VERSION, name: workspace.name, exportedAt: new Date() };
  yield* tarFile("export.json", JSON.stringify(about, null, 2));
  yield* tarFile("README.txt", README(workspace.name, leftBehind()));
  yield* tarFile("workspace.json", JSON.stringify(workspace));
  yield* tarFile("people.json", JSON.stringify(people));

  const pictures: string[] = [];
  for (const model of exportTables()) {
    const secrets = secretsOf(model);
    const keys =
      model.primaryKey?.fields ??
      columnsOf(model)
        .filter((field) => field.isId)
        .map((field) => field.name);
    const orderBy = keys.map((key) => ({ [key]: "asc" }));
    counts[model.name] = 0;
    for (let part = 1; ; part++) {
      const rows = await tableOf(db, model.name).findMany({
        ...{ where: { workspaceId, ...ONLY[model.name] }, orderBy, take: ROWS, skip: (part - 1) * ROWS },
        ...(secrets.length && { omit: Object.fromEntries(secrets.map((name) => [name, true])) }),
      });
      if (!rows.length) break;
      if (model.name === "SupportMessage")
        for (const row of rows) pictures.push(...filesOf(row.attachments).map((file) => file.key));
      const lines = rows.map((row) => JSON.stringify(row)).join("\n");
      yield* tarFile(`records/${model.name}/${String(part).padStart(5, "0")}.jsonl`, `${lines}\n`);
      counts[model.name] += rows.length;
      if (rows.length < ROWS) break;
    }
  }

  counts.files = 0;
  for (const [visibility, key] of await storedKeys(db, workspaceId, pictures)) {
    const bytes = await getObject(visibility, key);
    if (!bytes) continue;
    yield* tarFile(`files/${visibility.toLowerCase()}/${key}`, bytes);
    counts.files += 1;
  }
  yield* tarFile("counts.json", JSON.stringify(counts, null, 2));
  yield tarEnd();
}

async function storedKeys(db: Tx, workspaceId: string, pictures: string[]): Promise<[File["visibility"], string][]> {
  const files = await db.file.findMany({ where: { workspaceId, status: "READY" }, orderBy: { id: "asc" } });
  return [
    ...files.flatMap((file): [File["visibility"], string][] =>
      file.visibility === "PUBLIC"
        ? Object.values(file.sizes as Record<string, { key: string }>).map((size) => ["PUBLIC", size.key])
        : [["PRIVATE", file.key]],
    ),
    ...pictures.map((key): [File["visibility"], string] => ["PRIVATE", key]),
  ];
}

/** Everything, whatever single roles allow: only an admin, and the history names who took it. */
export async function startExport(by: CrmContext): Promise<{ name: string; body: AsyncGenerator<Uint8Array> }> {
  if (!by.access.admin) throw forbidden();
  await workspaceTx(by.workspaceId, (db) =>
    recordChange(db, by.workspaceId, by.actor, "exported", { type: "workspace", id: by.workspaceId, label: "Everything" }, {}),
  );
  const day = new Date().toISOString().slice(0, 10);
  const name =
    by.workspace.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "workspace";
  return { name: `${name}-${day}.tar.gz`, body: exportWorkspace(by.workspaceId) };
}
